use crate::{accounts::Accounts,action_assets,action_preferences::LocalPreferences,bubble,public_catalog::asset_id,role_cache,roles::Roles};
use crate::context_reminders::{self as context, Cue};
use chrono::{DateTime,Datelike,Local,TimeZone,Timelike,Utc};
use serde::{Deserialize,Serialize};
use serde_json::{json,Value};
use sha2::{Digest,Sha256};
use std::{collections::{BTreeMap,BTreeSet},fs,io::Write,path::PathBuf,sync::Mutex,time::Duration};
use tauri::{AppHandle,Emitter,Manager,WebviewUrl,WebviewWindow,WebviewWindowBuilder};
const MIN:i64=60_000;
const POPUP_TTL:i64=15*MIN;
const POLL_MS:i64=5_000;
const WEEK:i64=7*24*60*MIN;
const AGENDA_RETENTION:i64=2*24*60*MIN;
const MAX:usize=27;
const SIZE:usize=2*1024*1024;
const MOTIONS:&[&str]=&["wave","water","stretch","look-away","lunch","end-of-day","missYou","loveYou","hug","cheer","shy","think","jump","lookAround","typing"];

#[derive(Clone,Debug,PartialEq,Serialize,Deserialize)]
#[serde(tag="kind",rename_all="lowercase")]
enum Schedule{
    Default,
    Preset{name:String},
    Once{at:String},
    Fixed{days:Vec<u8>,times:Vec<String>},
    Interval{days:Vec<u8>,start:String,end:String,every:i64},
}
#[derive(Clone,Debug,PartialEq,Serialize,Deserialize)]
#[serde(rename_all="camelCase")]
pub struct LocalAction{pub role_id:String,pub id:String}
#[derive(Clone,Debug,PartialEq,Serialize,Deserialize)]
struct Rule{
    id:String, enabled:bool,title:String,body:String,motion:Option<String>,
    #[serde(default,skip_serializing_if="Option::is_none",rename="localAction")]
    action:Option<LocalAction>,
    schedule:Schedule,
    #[serde(default="default_snooze",rename="snoozeMinutes")] snooze_minutes:i64,
    #[serde(default,rename="remindDuringFocus")] remind_during_focus:bool,
}
const fn default_snooze()->i64{10}
fn time(input:&str)->Option<i64>{
    let bytes=input.as_bytes();
    if bytes.len()!=5||bytes[2]!=b':'||[0,1,3,4].iter().any(|&i|!bytes[i].is_ascii_digit()){return None;}
    let hour=input[..2].parse::<i64>().ok()?;
    let min=input[3..].parse::<i64>().ok()?;
    (hour<24&&min<60).then_some(hour*60+min)
}
fn when(input:&str)->Option<i64>{
    let at=DateTime::parse_from_rfc3339(input).ok()?.to_utc();
    (at.to_rfc3339_opts(chrono::SecondsFormat::Millis,true)==input&&at.second()==0&&at.nanosecond()==0)
        .then(||at.timestamp_millis())
}
fn normalized_days(days:&mut Vec<u8>)->bool{
    if !(1..=7).contains(&days.len())||days.iter().any(|day|*day>6){return false;}
    days.sort_unstable();days.dedup();true
}
fn valid_rules(rules:&mut [Rule])->bool{
    let mut used=BTreeSet::new();
    rules.len()<=MAX&&rules.iter_mut().all(|rule|{
        if !(1..=64).contains(&rule.id.len())||!rule.id.bytes().all(|b|b.is_ascii_lowercase()||b.is_ascii_digit()||b==b'-')
            ||!(1..=1440).contains(&rule.snooze_minutes)||!used.insert(rule.id.clone())||rule.motion.as_deref().is_some_and(|motion|!MOTIONS.contains(&motion))
            ||rule.action.as_ref().is_some_and(|a|rule.motion.is_some()||!action_assets::role_ok(&a.role_id)||!action_assets::id_ok(&a.id)){return false;}
        rule.title=rule.title.trim().to_owned();rule.body=rule.body.trim().to_owned();
        if !(1..=24).contains(&rule.title.encode_utf16().count())||!(1..=100).contains(&rule.body.encode_utf16().count()){return false;}
        match &mut rule.schedule{
            Schedule::Default=>is_preset(&rule.id),
            Schedule::Preset{name}=>is_preset(name),
            Schedule::Once{at}=>when(at).is_some(),
            Schedule::Fixed{days,times}=>{
                if !normalized_days(days)||!(1..=12).contains(&times.len())||times.iter().any(|t|time(t).is_none()){return false;}
                times.sort();times.dedup();true
            },
            Schedule::Interval{days,start,end,every}=>normalized_days(days)&&time(start).is_some()&&time(end).is_some()
                &&start<end&&(15..=720).contains(every),
        }
    })
}
fn starter()->Vec<Rule>{
    [
        ("good-morning","wave","09:30","早上好","新的一天开始啦，祝你今天顺顺利利。"),
        ("lunch","lunch","11:30","该吃饭了","放下手头的工作，去吃个午饭吧。"),
        ("end-of-day","end-of-day","17:00","准备下班了","保存工作，把今天的事情收个尾。"),
        ("water","water","","该喝水了","喝几口水，顺便让手歇一会儿。"),
        ("stretch","stretch","","起来动一动","起身走几步，活动一下肩膀。"),
        ("look-away","look-away","","让眼睛休息一下","看看远处，歇一会儿再继续。"),
    ].into_iter().map(|(id,motion,time,title,body)|Rule{id:id.into(),enabled:true,title:title.into(),body:body.into(),
        motion:Some(motion.into()),action:None,snooze_minutes:default_snooze(),remind_during_focus:false,schedule:if time.is_empty(){Schedule::Default}
        else{Schedule::Fixed{days:(0..7).collect(),times:vec![time.into()]}}}).collect()
}
fn is_preset(id:&str)->bool{matches!(id,"water"|"stretch"|"look-away")}
fn activity_time(id:&str,day:&str,weekday:u8,minute:i64)->bool{
    if weekday==0||weekday==6{return false;}
    if id=="water"{return [540,600,660,780,840,900,960].contains(&minute);}
    let hash=Sha256::digest(day);
    let mut choices=vec!["water","stretch","look-away"];
    for (index,(begin,end)) in [(600,650),(840,890),(930,980)].into_iter().enumerate(){
        let time=begin+i64::from(hash[index*2])%(end-begin+1);
        let removed=choices.remove(hash[index*2+1] as usize%choices.len());
        if removed==id&&time==minute{return true;}
    }
    false
}

#[derive(Clone,Serialize,Deserialize)]
struct Occurrence{at:i64,status:String}
#[derive(Clone,Serialize,Deserialize)]
struct SkipMark{day:String,since:i64}
#[derive(Clone,Serialize,Deserialize)]
struct State{
    rules:Vec<Rule>,shown:BTreeMap<String,i64>,effective:i64,
    #[serde(default)] snoozed:BTreeMap<String,i64>,
    #[serde(default)] outcomes:BTreeMap<String,Occurrence>,
    #[serde(default)] skipped:BTreeMap<String,SkipMark>,
    #[serde(default)] added_rules:BTreeMap<String,i64>,
    #[serde(default)] context:context::Settings,
    #[serde(default)] context_history:context::History,
}
impl Default for State{
    fn default()->Self{Self{rules:starter(),shown:BTreeMap::new(),snoozed:BTreeMap::new(),outcomes:BTreeMap::new(),skipped:BTreeMap::new(),effective:0,added_rules:BTreeMap::new(),context:context::Settings::default(),context_history:context::History::default()}}
}
#[derive(Clone)]
struct Due{rule:Rule,key:String,at:i64,expires:i64}
// Sleep can suspend the scheduler before the platform reports the lock event.
fn interrupted(last:i64,now:i64)->bool{!(0..=2*POLL_MS).contains(&(now-last))}
fn floor(t:i64)->i64{t.div_euclid(MIN)*MIN}
fn ceil(t:i64)->i64{floor(t+MIN-1)}
fn date_key<T:TimeZone>(tz:&T,t:i64)->Option<String>{
    let local=tz.timestamp_millis_opt(t).single()?;
    Some(format!("{}-{}-{}",local.year(),local.month(),local.day()))
}
fn rule_id(key:&str)->Option<&str>{key.split('/').nth(1)}
fn skipped<T:TimeZone>(state:&State,tz:&T,r:&str,at:i64)->bool{
    date_key(tz,at).as_ref().zip(state.skipped.get(r)).is_some_and(|(d,m)|d==&m.day&&at>=m.since)
}
fn scheduled<T:TimeZone>(state:&State,tz:&T,from:i64,now:i64)->Vec<Due>{
    let mut all=Vec::new();
    let mut seen=BTreeSet::new();
    for stamp in (from..=now).step_by(MIN as usize){
        let Some(date)=tz.timestamp_millis_opt(stamp).single()else{continue;};
        let day=format!("{}-{}-{}",date.year(),date.month(),date.day());
        let weekday=date.weekday().num_days_from_sunday() as u8;
        let min=i64::from(date.hour()*60+date.minute());
        let clock=format!("{:02}:{:02}",date.hour(),date.minute());
        for rule in state.rules.iter().filter(|r|r.enabled) {
            let matches=match &rule.schedule{
                Schedule::Default|Schedule::Preset{..}=>{
                    let name=if let Schedule::Preset{name}=&rule.schedule{name}else{&rule.id};
                    !(cfg!(any(target_os="macos",target_os="windows"))&&name=="stretch"&&state.context.daytime)
                        &&activity_time(name,&day,weekday,min)
                },
                Schedule::Fixed{days,times}=>days.contains(&weekday)&&times.contains(&clock),
                Schedule::Interval{days,start,end,every}=>days.contains(&weekday)&&clock>=*start&&clock<=*end&&
                    time(start).is_some_and(|from|(min-from)%every==0),
                Schedule::Once{..}=>false,
            };
            let key=format!("{day}/{}/{clock}",rule.id);
            if matches&&seen.insert(key.clone()){
                all.push(Due{rule:rule.clone(),key,at:stamp,expires:stamp+POPUP_TTL});
            }
        }
    }
    for rule in state.rules.iter().filter(|r|r.enabled) {
        if let Schedule::Once{at}=&rule.schedule{
            let Some(stamp)=when(at)else{continue;};
            let key=format!("once/{}/{at}",rule.id);
            if (from..=now).contains(&stamp)&&seen.insert(key.clone()){
                all.push(Due{rule:rule.clone(),key,at:stamp,expires:stamp+POPUP_TTL});
            }
        }
    }
    all.sort_by_key(|r|r.at);all
}
fn due<T:TimeZone>(state:&State,tz:&T,now:i64,last:i64)->Vec<Due>{
    let from=floor(last).max(ceil(state.effective));
    let mut all=scheduled(state,tz,from,now);
    all.retain(|row|row.at>=last&&!before_addition(state,row)&&!state.shown.contains_key(&row.key)&&!skipped(state,tz,&row.rule.id,row.at));
    for (key, &at) in &state.snoozed {
        if at>now || at<last || rule_id(key).is_some_and(|id|skipped(state,tz,id,at)){continue;}
        let Some(rule)=state.rules.iter().find(|r|r.enabled && Some(r.id.as_str())==key.split('/').nth(1))else{continue};
        all.push(Due{rule:rule.clone(),key:key.clone(),at,expires:at+POPUP_TTL});
    }
    all.sort_by_key(|r|r.at);all
}
fn before_addition(state:&State,row:&Due)->bool{
    state.added_rules.get(&row.rule.id).is_some_and(|at|row.at<*at)
}
fn preview<T:TimeZone>(state:&State,tz:&T,rule:Rule,now:i64)->Option<i64>{
    if !rule.enabled{return None;}
    let original=state.rules.iter().find(|r|r.id==rule.id);
    let changed=original.is_none_or(|current|current.schedule!=rule.schedule||current.enabled!=rule.enabled);
    let id=rule.id.clone();
    let mut config=state.clone();config.rules=vec![rule];
    let last=now.saturating_add(8*24*60*MIN);
    let one=schedule_once(&config.rules[0]);
    let scheduled=one.filter(|at|*at>now&&!skipped(&config,tz,&id,*at)&&
            (!config.shown.contains_key(&format!("once/{id}/{}",config.rules[0].schedule_stamp()))||changed))
        .or_else(||scheduled(&config,tz,ceil(now+1),last).into_iter()
            .find(|it|!skipped(&config,tz,&id,it.at)&&(changed||!config.shown.contains_key(&it.key))).map(|it|it.at));
    let delayed=(!changed).then(||state.snoozed.iter().filter(|(k,t)|rule_id(k)==Some(id.as_str())&&**t>now&&!skipped(state,tz,&id,**t)).map(|(_,t)|*t).min()).flatten();
    scheduled.into_iter().chain(delayed).min()
}
impl Rule{
    fn allows_popup(&self,focused:bool,other_quiet:bool,local_exempt:bool)->bool{
        (!focused||self.remind_during_focus)&&(!other_quiet||local_exempt)
    }
    fn schedule_stamp(&self)->&str{if let Schedule::Once{at}=&self.schedule{at}else{""}}
}
fn schedule_once(rule:&Rule)->Option<i64>{when(rule.schedule_stamp())}
fn agenda<T:TimeZone>(state:&State,tz:&T,t:i64)->Vec<Value>{
    let Some(local)=tz.timestamp_millis_opt(t).single()else{return vec![];};
    let day=local.date_naive();
    let bound=|day:chrono::NaiveDate|tz.from_local_datetime(&day.and_hms_opt(0,0,0)?).earliest().map(|dt|dt.timestamp_millis());
    let today=bound(day).unwrap_or_else(||floor(t)-i64::from(local.hour()*60+local.minute())*MIN);
    let tomorrow=day.succ_opt().and_then(bound).unwrap_or(today+24*60*MIN);
    let mut rows=BTreeMap::new();
    for row in scheduled(state,tz,today,tomorrow-1).into_iter().filter(|row|!before_addition(state,row)){
        let record=state.outcomes.get(&row.key);
        let delayed=state.snoozed.get(&row.key).copied();
        let (at,status)=if let Some(at)=delayed{(at,"snoozed")}
            else if let Some(r)=record{(r.at,r.status.as_str())}
            else if skipped(state,tz,&row.rule.id,row.at){(row.at,"skipped")}
            else if state.shown.contains_key(&row.key){(row.at,"shown")}
            else if row.at<t-POLL_MS{(row.at,"missed")}else{(row.at,"waiting")};
        rows.insert(row.key.clone(),json!({"key":row.key,"ruleId":row.rule.id,"title":row.rule.title,"at":at,"status":status,"original":row.at}));
    }
    for (key,record) in &state.outcomes{
        let at=state.snoozed.get(key).copied().unwrap_or(record.at);
        if !rows.contains_key(key)&&(today..tomorrow).contains(&at){
            if let Some(rule)=state.rules.iter().find(|r|Some(r.id.as_str())==rule_id(key)){
                rows.insert(key.clone(),json!({"key":key,"ruleId":rule.id,"title":rule.title,"at":at,"status":record.status,"original":state.shown.get(key).copied().unwrap_or(at)}));
            }
        }
    }
    let mut rows=rows.into_values().collect::<Vec<_>>();rows.sort_by_key(|v|v["at"].as_i64());rows
}
pub struct Timers{root:Option<PathBuf>,lock:Mutex<BTreeMap<String,State>>,
    panel_scope:Mutex<Option<(String,String,String)>>,
    context:Mutex<(String,context::Runtime)>,
}
impl Timers{
    fn panel_current(&self,scope:Option<&(String,String,String)>)->bool{
        scope.is_some()&&self.panel_scope.lock().unwrap().as_ref()==scope
    }
    pub fn new(root:Option<PathBuf>)->Self{Self{root,lock:Mutex::default(),panel_scope:Mutex::default(),context:Mutex::default()}}
    fn path(&self,owner:&str)->Option<PathBuf>{
        let hash=Sha256::digest(owner).iter().map(|byte|format!("{byte:02x}")).collect::<String>();
        self.root.as_ref().map(|dir|dir.join(format!("{hash}.json")))
    }
    fn load(&self,owner:&str,memory:&mut BTreeMap<String,State>)->Result<State,String>{
        if !asset_id(owner){return Err("无效的提醒账号。".into());}
        if let Some(state)=memory.get(owner){return Ok(state.clone());}
        let state=match self.path(owner){
            Some(path) if fs::symlink_metadata(&path).is_ok()=>{
                let mut state:State=serde_json::from_slice(&role_cache::read_regular(&path,SIZE)?).map_err(|_|"本机提醒文件无法读取。")?;
                if !valid_rules(&mut state.rules)||state.effective<0{return Err("本机提醒规则无效。".into());}
                state
            },
            _=>State::default()
        };
        memory.insert(owner.into(),state.clone());Ok(state)
    }
    fn persist(&self,owner:&str,state:State,memory:&mut BTreeMap<String,State>)->Result<(),String>{
        let failure=|_|"无法保存到本机，请检查磁盘后重试。".to_owned();
        if let Some(path)=self.path(owner){
            let dir=path.parent().ok_or("无法保存提醒。")?;
            fs::create_dir_all(dir).map_err(failure)?;
            if !fs::symlink_metadata(dir).is_ok_and(|m|m.is_dir()){return Err("本机提醒目录无效。".into());}
            let data=serde_json::to_vec(&state).map_err(|_|"无法保存提醒。")?;
            if data.len()>SIZE{return Err("本机提醒记录过大。".into());}
            let mut file=tempfile::Builder::new().prefix(".timers-").tempfile_in(dir).map_err(failure)?;
            file.write_all(&data).map_err(failure)?;file.as_file().sync_all().map_err(failure)?;
            file.persist(path).map_err(|e|failure(e.error))?;
        }
        memory.insert(owner.into(),state);Ok(())
    }
    fn save(&self,owner:&str,rules:Value,allowed:impl Fn(&LocalAction)->bool)->Result<(Vec<Rule>,BTreeSet<String>),String>{
        let mut rules:Vec<Rule>=serde_json::from_value(rules).map_err(|_|"提醒内容或时间不符合要求。")?;
        if !valid_rules(&mut rules){return Err("提醒内容或时间不符合要求。".into());}
        let mut lock=self.lock.lock().unwrap();
        let mut state=self.load(owner,&mut lock)?;
        if state.rules==rules{return Ok((rules,BTreeSet::new()));}
        if rules.iter().any(|r|r.action.as_ref().is_some_and(|act|
            !state.rules.iter().any(|old|old.id==r.id&&old.action.as_ref()==Some(act))&&!allowed(act))){
            return Err("该动作未装配到当前角色的定时提醒。".into());
        }
        let changed:BTreeSet<String>=state.rules.iter().filter(|old|!rules.iter().any(|r|
            r.id==old.id && r.enabled==old.enabled && r.schedule==old.schedule)).map(|r|r.id.clone()).collect();
        state.snoozed.retain(|key,_|key.split('/').nth(1).is_some_and(|id|!changed.contains(id)));
        state.skipped.retain(|id,_|!changed.contains(id));
        state.outcomes.retain(|key,row|row.status!="snoozed"||rule_id(key).is_some_and(|id|!changed.contains(id)));
        let now=Utc::now().timestamp_millis();
        if rules.iter().any(|rule|schedule_once(rule).is_some_and(|at|at<=now)&&
            !state.rules.iter().any(|old|old.id==rule.id&&old.schedule==rule.schedule)){
            return Err("请选择未来的本机日期和时间。".into());
        }
        state.added_rules.retain(|id,_|rules.iter().any(|rule|&rule.id==id));
        for rule in &rules{
            if !state.rules.iter().any(|old|old.id==rule.id){state.added_rules.insert(rule.id.clone(),now);}
        }
        state.rules=rules.clone();
        if !changed.is_empty(){state.effective=now;}
        self.persist(owner,state,&mut lock)?;Ok((rules,changed))
    }
    fn save_context(&self,owner:&str,value:Value)->Result<(),String>{
        let prefs:context::Settings=serde_json::from_value(value).map_err(|_|"提醒设置无效。")?;
        if prefs.wind_down_minutes().is_none(){return Err("收尾时间请选择 22:30 到次日 06:29。".into());}
        let mut store=self.lock.lock().unwrap();
        let mut state=self.load(owner,&mut store)?;
        if state.context!=prefs {
            state.context=prefs;
            self.persist(owner,state,&mut store)?;
        }
        Ok(())
    }
    pub(crate) fn active_desktop_occurrences(&self,owner:&str)->Option<std::collections::BTreeSet<String>>{
        let mut lock=self.lock.lock().ok()?;
        let state=self.load(owner,&mut lock).ok()?;
        Some(state.outcomes.iter().filter(|(key,v)|v.status=="shown" &&
            rule_id(key).is_some_and(|id|state.rules.iter().any(|r|r.id==id&&r.enabled))).map(|(key,_)|key.clone()).collect())
    }
    pub(crate) fn snooze(&self,owner:&str,key:&str,until:i64)->Result<(),String>{
        let mut lock=self.lock.lock().unwrap();
        let mut state=self.load(owner,&mut lock)?;
        if !state.shown.contains_key(key) || !state.rules.iter().any(|r|r.enabled&&Some(r.id.as_str())==key.split('/').nth(1)){
            return Err("这条提醒已失效。".into());
        }
        state.snoozed.insert(key.into(),until);
        state.outcomes.insert(key.into(),Occurrence{at:until,status:"snoozed".into()});
        self.persist(owner,state,&mut lock)
    }
    pub(crate) fn occurrence(&self,owner:&str,op:&str,key:&str,t:i64)->Result<(),String>{
        let Some(id)=rule_id(key)else{return Err("提醒标识无效。".into());};
        let mut lock=self.lock.lock().unwrap();
        let mut state=self.load(owner,&mut lock)?;
        if !state.rules.iter().any(|r|r.id==id&&r.enabled){return Err("该提醒已停用。".into());}
        match op{
            "undo"=>{
                if !state.snoozed.get(key).is_some_and(|at|*at>t){return Err("这次提醒不再可撤销，刷新后查看。".into());}
                state.snoozed.insert(key.into(),t);
                state.outcomes.insert(key.into(),Occurrence{at:t,status:"waiting".into()});
            },
            "skip"=>{
                let day=date_key(&Local,t).ok_or("无法识别当前日期。")?;
                state.skipped.insert(id.into(),SkipMark{day:day.clone(),since:t});
                let active=state.snoozed.iter().filter(|(k,at)|rule_id(k)==Some(id)&&date_key(&Local,**at).as_ref()==Some(&day))
                    .map(|(k,at)|(k.clone(),*at)).collect::<Vec<_>>();
                for (k,at) in active{state.snoozed.remove(&k);state.outcomes.insert(k,Occurrence{at,status:"skipped".into()});}
                if state.outcomes.get(key).is_some_and(|r|r.status=="shown"){
                    state.outcomes.insert(key.into(),Occurrence{at:t,status:"skipped".into()});
                }
            },
            "done"=>{
                if !state.shown.contains_key(key){return Err("该提醒尚未触发。".into());}
                let at=state.snoozed.remove(key).unwrap_or_else(||state.outcomes.get(key).map_or(t,|record|record.at));
                state.outcomes.insert(key.into(),Occurrence{at,status:"done".into()});
            },
            _=>return Err("无效操作。".into()),
        }
        self.persist(owner,state,&mut lock)
    }
    fn focus_until(&self,owner:&str)->Option<i64>{
        let state=self.context.lock().unwrap();
        (state.0==owner).then_some(state.1.focus_until).flatten()
    }
    fn focus(&self,owner:&str,until:Option<i64>){
        let mut state=self.context.lock().unwrap();
        if state.0!=owner { *state=(owner.into(),context::Runtime::default()); }
        state.1.focus_until=until;
    }
    fn smart(&self,owner:&str,input:context::Input)->Option<Cue>{
        let mut state=self.lock.lock().ok()?;
        let mut user=self.load(owner,&mut state).ok()?;
        let mut runtime=self.context.lock().ok()?;
        if runtime.0!=owner { *runtime=(owner.into(),context::Runtime::default()); }
        let cue=runtime.1.step(&user.context,&mut user.context_history,input)?;
        if cue.content().is_some() && cue != Cue::FocusEnd {
            self.persist(owner,user,&mut state).ok()?;
        }
        Some(cue)
    }
    // Regular missed occurrences are derived by agenda. Only snoozes have a stored deadline.
    fn resume(&self,owner:&str,t:i64)->Result<(),String>{
        let mut lock=self.lock.lock().unwrap();
        let mut state=self.load(owner,&mut lock)?;
        let expired=state.snoozed.iter().filter(|(_,at)|**at<=t).map(|(k,at)|(k.clone(),*at)).collect::<Vec<_>>();
        for (key,at) in expired{
            state.snoozed.remove(&key);
            state.outcomes.insert(key,Occurrence{at,status:"missed".into()});
        }
        let day=date_key(&Local,t);state.skipped.retain(|_,mark|Some(&mark.day)==day.as_ref());
        state.shown.retain(|_,at|*at>=t-WEEK);
        state.outcomes.retain(|_,row|row.at>=t-AGENDA_RETENTION);
        self.persist(owner,state,&mut lock)
    }
    #[cfg(test)]
    fn claim<T:TimeZone>(&self,owner:&str,tz:&T,now:i64,last:i64,still_current:impl Fn()->bool)->Result<Vec<Due>,String>{
        self.claim_for(owner,tz,now,last,still_current, |_|true).map(|rows|rows.into_iter().map(|(item,_)|item).collect())
    }
    fn claim_for<T:TimeZone>(&self,owner:&str,tz:&T,now:i64,last:i64,still_current:impl Fn()->bool,allow:impl Fn(&Rule)->bool)->Result<Vec<(Due,bool)>,String>{
        let mut lock=self.lock.lock().unwrap();
        let mut state=self.load(owner,&mut lock)?;
        let mut rows=due(&state,tz,now,last);
        if rows.is_empty()||!still_current(){return Ok(vec![]);}
        state.shown.retain(|_,stamp|*stamp>=now-WEEK);
        state.outcomes.retain(|_,entry|entry.at>=now-AGENDA_RETENTION);
        for item in &rows{
            state.snoozed.remove(&item.key);state.shown.entry(item.key.clone()).or_insert(item.at);
            state.outcomes.insert(item.key.clone(),Occurrence{at:item.at,status: if allow(&item.rule){"shown"}else{"quiet"}.into()});
        }
        // If a delayed occurrence coincides with the next regular one, claim both but display once.
        let mut display=BTreeSet::new(); rows.retain(|row|display.insert((row.rule.id.clone(),row.at.div_euclid(MIN))));
        self.persist(owner,state,&mut lock)?;Ok(rows.into_iter().map(|row|{let popup=allow(&row.rule);(row,popup)}).collect())
    }
}
fn session(app:&AppHandle)->Option<(String,String,String)>{
    let acct=app.state::<Accounts>();
    let (owner,hint)=acct.role_identity()?;
    let token=acct.role_token(&owner)?;
    let role=app.state::<Roles>().active(Some((&owner,hint.as_deref())));
    Some((owner,token,role))
}
pub(crate) fn context_present(app:&AppHandle)->Option<u64>{
    if crate::system_state::is_asleep(app) || !app.get_webview_window("pet").is_some_and(|p|p.is_visible().unwrap_or(false)) {
        return None;
    }
    context::idle_seconds()
}
fn contextual(app:&AppHandle,timers:&Timers,owner:&str,token:&str,now:i64,fixed_due:bool){
    let local=Local::now();
    let (night,minute)=context::night_clock(&local);
    let occupied=fixed_due || crate::music_audio::playing(app)
        || app.get_webview_window("bubble").is_some_and(|p|p.is_visible().unwrap_or(false))
        || app.get_webview_window("visitor").is_some()
        || app.get_webview_window("mcp-confirm").is_some()
        || app.get_webview_window("update-prompt").is_some_and(|w|w.is_visible().unwrap_or(false));
    let Some(cue)=timers.smart(owner,context::Input{at:now,night,minute,idle_seconds:context_present(app),occupied})else{return;};
    if !session(app).is_some_and(|v|v.0==owner&&v.1==token){return;}
    if let Some((title,body,motion))=cue.content(){
        bubble::local(app,token,format!("context/{now}"),title.into(),body.into(),local.format("%H:%M").to_string(),
            Some(motion.into()),None,Duration::from_secs(8),None);
    }else if let Some(pet)=app.get_webview_window("pet"){
        let _=pet.emit("prototype-context-greeting",());
    }
}
pub async fn run(app:AppHandle){
    let timers=app.state::<Timers>();
    let mut last=Utc::now().timestamp_millis();
    let mut former=None::<String>;
    loop{
        let now=Utc::now().timestamp_millis();
        if let Some((owner,token,_))=session(&app){
            let asleep=crate::system_state::is_asleep(&app);
            let reset=former.as_deref()!=Some(&token)||interrupted(last,now);
            let mut fixed_due=false;
            let (desk_focus,other_quiet,local_exempt)=crate::notifications::local_quiet(&app,&owner,now);
            let focused=desk_focus||timers.focus_until(&owner).is_some_and(|until|until>now);
            if asleep||reset{
                if !asleep||former.is_some(){
                    bubble::prune(&app,&token,|kind,_,_,_|matches!(kind,"scheduled"|"daily"));
                    crate::notifications::retire_local_reminders(&app,&owner,&token);
                }
                if !asleep{let _=timers.resume(&owner,now);}
                last=now;
            }else if let Ok(rows)=timers.claim_for(&owner,&Local,now,last+1,||session(&app).is_some_and(|v|v.0==owner&&v.1==token),
                |rule|rule.allows_popup(focused,other_quiet,local_exempt)){
                fixed_due=!rows.is_empty();
                for (item,popup) in rows {
                    if !session(&app).is_some_and(|v|v.0==owner&&v.1==token){break;}
                    let expires=Duration::from_millis(item.expires.saturating_sub(now).max(1) as u64);
                    let rule=item.rule;
                    let clock=DateTime::from_timestamp_millis(item.at).map(|t|t.with_timezone(&Local).format("%H:%M").to_string()).unwrap_or_default();
                    crate::notifications::reminder(&app,&owner,&item.key,&rule.title,popup);
                    if popup{bubble::local(&app,&token,item.key,rule.title,rule.body,clock,rule.motion,rule.action,expires,Some(rule.snooze_minutes));}
                }
                last=now;
            }
            contextual(&app,&timers,&owner,&token,now,fixed_due||reset||asleep);
            former=(!asleep).then_some(token);
        }else{former=None;last=now;*timers.context.lock().unwrap()=Default::default();}
        tokio::time::sleep(Duration::from_millis(POLL_MS as u64)).await;
    }
}
pub fn open(app:&AppHandle)->tauri::Result<()>{open_at(app,None)}
pub(crate) fn open_occurrence(app:&AppHandle,key:&str)->tauri::Result<()>{
    open_at(app,Some(key).filter(|k|k.len()<=120&&rule_id(k).is_some()))
}
fn open_at(app:&AppHandle,key:Option<&str>)->tauri::Result<()>{
    let Some(scope)=session(app)else{return crate::account_windows::open_account(app,None);};
    let timers=app.state::<Timers>();
    if let Some(win)=app.get_webview_window("timers"){
        if timers.panel_current(Some(&scope)){
            if let Some(key)=key{let mut url=win.url()?;url.set_fragment(Some(key));win.navigate(url)?;}
            return crate::placement::show(app,&win);
        }
        win.destroy()?;
    }
    *timers.panel_scope.lock().unwrap()=Some(scope);
    let uri=key.map_or_else(||"ui/personal-reminders.html".to_owned(),|k|format!("ui/personal-reminders.html#{k}"));
    let window=crate::placement::build_business_window(WebviewWindowBuilder::new(app,"timers",WebviewUrl::App(uri.into()))
        .title("醒酒器 · 定时提醒").inner_size(398.,500.).visible(false).focused(false).resizable(false).decorations(false).transparent(true)
        .shadow(false).skip_taskbar(true).on_navigation(|url|matches!((url.scheme(),url.host_str()),
            ("tauri",Some("localhost"))|("http"|"https",Some("tauri.localhost")))&&
            url.port().is_none()&&url.username().is_empty()&&url.password().is_none()&&url.path()=="/ui/personal-reminders.html"), "timers")?;
    crate::placement::show(app,&window)
}
#[tauri::command]
pub async fn timers_control(win:WebviewWindow,action:String,rules:Option<Value>)->Value{
    let failure=|msg:&str|json!({"ok":false,"message":msg});
    if win.label()!="timers"{return failure("请从定时提醒操作。");}
    if action=="close"{let _=win.close();return json!({"ok":true});}
    let timers=win.state::<Timers>();
    let scope=session(win.app_handle());
    if !timers.panel_current(scope.as_ref()){
        let _=win.destroy();
        return failure("当前账号或角色已切换，请重新打开定时提醒。");
    }
    let Some((owner,token,role))=scope else{return failure("请重新登录。");};
    let prefs=win.state::<LocalPreferences>();
    let assets=win.state::<action_assets::Actions>();
    let allowed=|act:&LocalAction| act.role_id==role&&prefs.for_timer(&owner,&role,&act.id)&&assets.owned_row(&owner,&role,&act.id).is_ok()&&
        session(win.app_handle())==Some((owner.clone(),token.clone(),role.clone()));
    match action.as_str(){
        "list"=>{
            let mut lock=timers.lock.lock().unwrap();
            match timers.load(&owner,&mut lock){
                Ok(data)=>json!({"ok":true,"rules":data.rules,"today":agenda(&data,&Local,Utc::now().timestamp_millis()),"limit":MAX,"motions":MOTIONS,
                    "context":data.context,"focusUntil":timers.focus_until(&owner),
                    "contextSupported":cfg!(any(target_os="macos",target_os="windows")),
                    "actions":assets.timer_choices(&owner,&role,|id|prefs.for_timer(&owner,&role,id))}),
                Err(err)=>failure(&err)
            }
        },
        "today"=>{
            let mut lock=timers.lock.lock().unwrap();
            match timers.load(&owner,&mut lock){
                Ok(state)=>json!({"ok":true,"today":agenda(&state,&Local,Utc::now().timestamp_millis())}),
                Err(err)=>failure(&err),
            }
        },
        "preview"=>{
            let Ok(mut draft)=serde_json::from_value::<Rule>(rules.unwrap_or(Value::Null))else{return failure("无法预览此规则。");};
            if !valid_rules(std::slice::from_mut(&mut draft)){return failure("时间设置不正确。");}
            let mut lock=timers.lock.lock().unwrap();
            match timers.load(&owner,&mut lock){
                Ok(state)=>json!({"ok":true,"next":preview(&state,&Local,draft,Utc::now().timestamp_millis())}),
                Err(err)=>failure(&err),
            }
        },
        "undo"|"skip"|"done"=>{
            let value=rules.unwrap_or(Value::Null);
            let Some(key)=value["key"].as_str().filter(|key|key.len()<=120)else{return failure("无效的提醒标识。");};
            match timers.occurrence(&owner,&action,key,Utc::now().timestamp_millis()){
                Ok(())=>{
                    if action=="skip"||action=="done"{bubble::clear_occurrence(win.app_handle(),&token,key,action=="skip");}
                    crate::notifications::reconcile_reminders(win.app_handle(),&owner,&token);
                    json!({"ok":true})
                },
                Err(err)=>failure(&err),
            }
        },
        "context-save"=>match timers.save_context(&owner,rules.unwrap_or(Value::Null)){
            Ok(())=>json!({"ok":true}),
            Err(err)=>failure(&err),
        },
        "focus-start"=>{
            if !cfg!(any(target_os="macos",target_os="windows")){return failure("当前系统不支持使用状态提醒。");}
            let until=Utc::now().timestamp_millis()+25*MIN;
            timers.focus(&owner,Some(until));json!({"ok":true,"focusUntil":until})
        },
        "focus-stop"=>{timers.focus(&owner,None);json!({"ok":true,"focusUntil":Value::Null})},
        "save"=>match timers.save(&owner,rules.unwrap_or(Value::Null),allowed){
            Ok((rules,changed))=>{
                bubble::clear_changed_local(win.app_handle(),&token,&changed);
                json!({"ok":true,"rules":rules})
            },
            Err(err)=>failure(&err)
        },
        _=>failure("无效的提醒操作。")
    }
}
#[cfg(test)]
mod tests{
    use super::*;
    fn local_1040()->i64{
        Local.with_ymd_and_hms(2026,2,4,10,40,0).earliest().unwrap().timestamp_millis()
    }
    fn seeded()->State{
        let mut state=State::default();state.rules.truncate(1);
        state.rules[0].schedule=Schedule::Fixed{days:(0..7).collect(),times:vec!["10:40".into(),"11:40".into()]};
        state
    }
    #[test]
    fn postpone_undo_completion_and_tomorrow_cadence_share_one_ledger(){
        let tmp=tempfile::tempdir().unwrap();let root=Some(tmp.path().into());let db=Timers::new(root.clone());
        let owner="aaaaaaaaaaaaaaaaaaaaaaaa";let at=local_1040();let state=seeded();
        db.persist(owner,state,&mut db.lock.lock().unwrap()).unwrap();
        let first=db.claim(owner,&Local,at,at,||true).unwrap().pop().unwrap();
        db.snooze(owner,&first.key,at+10*MIN).unwrap();
        let db=Timers::new(root);
        let state=db.load(owner,&mut db.lock.lock().unwrap()).unwrap();
        assert_eq!(preview(&state,&Local,state.rules[0].clone(),at),Some(at+10*MIN));
        assert_eq!(agenda(&state,&Local,at)[0]["status"],"snoozed");
        db.occurrence(owner,"undo",&first.key,at+2*MIN).unwrap();
        assert_eq!(db.claim(owner,&Local,at+2*MIN,at+2*MIN,||true).unwrap().len(),1);
        assert!(db.claim(owner,&Local,at+2*MIN,at+2*MIN,||true).unwrap().is_empty());
        db.occurrence(owner,"done",&first.key,at+3*MIN).unwrap();
        let state=db.load(owner,&mut db.lock.lock().unwrap()).unwrap();
        assert_eq!(agenda(&state,&Local,at+3*MIN)[0]["status"],"done");
        assert_eq!(preview(&state,&Local,state.rules[0].clone(),at+3*MIN),Some(at+60*MIN));
        db.occurrence(owner,"skip",&first.key,at+4*MIN).unwrap();
        assert!(db.claim(owner,&Local,at+60*MIN,at+60*MIN,||true).unwrap().is_empty());
        assert_eq!(db.claim(owner,&Local,at+24*60*MIN,at+24*60*MIN,||true).unwrap().len(),1);
    }
    #[test]
    fn resuming_in_the_same_minute_does_not_replay_fixed_or_snoozed_reminders(){
        let at=local_1040();
        let mut state=seeded();
        let key=format!("once/{}/old",state.rules[0].id);
        state.snoozed.insert(key,at+1_000);
        assert!(due(&state,&Local,at+8_000,at+3_000).is_empty());
        assert_eq!(due(&state,&Local,at+60*MIN+2_000,at+60*MIN-3_000).len(),1);
    }
    #[test]
    fn restart_skips_missed_reminders_and_preserves_future_snoozes(){
        let tmp=tempfile::tempdir().unwrap();let root=Some(tmp.path().into());let db=Timers::new(root.clone());
        let owner="aaaaaaaaaaaaaaaaaaaaaaaa";let at=local_1040();let mut state=seeded();
        let old=format!("once/{}/old",state.rules[0].id);
        let future=format!("once/{}/future",state.rules[0].id);
        state.snoozed.insert(old.clone(),at+MIN);
        state.snoozed.insert(future.clone(),at+90*MIN);
        db.persist(owner,state,&mut db.lock.lock().unwrap()).unwrap();
        assert!(interrupted(at,at+61*MIN));
        assert!(!interrupted(at,at+POLL_MS));
        db.resume(owner,at+61*MIN).unwrap();
        let restart=Timers::new(root);
        restart.resume(owner,at+61*MIN+1).unwrap();
        let saved=restart.load(owner,&mut restart.lock.lock().unwrap()).unwrap();
        assert_eq!(saved.outcomes[&old].status,"missed");
        assert_eq!(agenda(&saved,&Local,at+61*MIN).iter().filter(|r|r["status"]=="missed").count(),3);
        assert_eq!(restart.claim(owner,&Local,at+90*MIN,at+90*MIN-1,||true).unwrap()[0].key,future);
    }
    #[test]
    fn snooze_coincident_with_regular_occurrence_only_displays_once(){
        let db=Timers::new(None);let owner="aaaaaaaaaaaaaaaaaaaaaaaa";let at=local_1040();
        db.persist(owner,seeded(),&mut db.lock.lock().unwrap()).unwrap();
        let first=db.claim(owner,&Local,at,at,||true).unwrap().pop().unwrap();
        db.snooze(owner,&first.key,at+60*MIN).unwrap();
        assert_eq!(db.claim(owner,&Local,at+60*MIN,at+60*MIN,||true).unwrap().len(),1);
        assert!(db.claim(owner,&Local,at+60*MIN,at+60*MIN,||true).unwrap().is_empty());
    }
    #[test]
    fn snooze_is_scoped_to_occurrence_and_survives_an_unrelated_edit_and_restart(){
        let home=tempfile::tempdir().unwrap();
        let owner="aaaaaaaaaaaaaaaaaaaaaaaa";let other="bbbbbbbbbbbbbbbbbbbbbbbb";
        let db=Timers::new(Some(home.path().into()));
        let now=Utc::now().timestamp_millis().div_euclid(MIN)*MIN;
        let key="once/test/first";
        let mut state=State::default();
        state.rules[0].id="test".into();
        state.rules[0].schedule=Schedule::Once{at:DateTime::from_timestamp_millis(now).unwrap().to_rfc3339_opts(chrono::SecondsFormat::Millis,true)};
        state.shown.insert(key.into(),now);
        let mut rules=state.rules.clone(); rules[1].title="另一条规则".into();
        db.persist(owner,state,&mut db.lock.lock().unwrap()).unwrap();
        db.snooze(owner,key,now+10*MIN).unwrap();
        db.save(owner,json!(rules),|_|true).unwrap();
        let db=Timers::new(Some(home.path().into()));
        let check=|owner:&str,at|db.claim(owner,&Utc,at,at,||true).unwrap().into_iter().filter(|r|r.key==key).count();
        assert_eq!(check(other,now+10*MIN),0);assert_eq!(check(owner,now+9*MIN),0);
        assert_eq!(check(owner,now+10*MIN),1);assert_eq!(check(owner,now+10*MIN),0);
    }
    #[test]
    fn interval_and_once_are_ordered_and_restart_does_not_repeat(){
        let home=tempfile::tempdir().unwrap();
        let account="aaaaaaaaaaaaaaaaaaaaaaaa";
        let db=Timers::new(Some(home.path().into()));
        let now=when("2026-06-15T10:35:00.000Z").unwrap();
        let mut rules=starter();rules.truncate(2);
        rules[0].schedule=Schedule::Interval{days:vec![1],start:"10:00".into(),end:"11:00".into(),every:15};
        rules[1].schedule=Schedule::Once{at:"2026-06-15T10:32:00.000Z".into()};
        db.persist(account,State{rules,..State::default()},&mut db.lock.lock().unwrap()).unwrap();
        let rows=db.claim(account,&Utc,now,now-10*MIN,||true).unwrap();
        assert_eq!(rows.iter().map(|r|r.at).collect::<Vec<_>>(),[now-5*MIN,now-3*MIN]);
        let restarted=Timers::new(Some(home.path().into()));
        assert!(restarted.claim(account,&Utc,now,now-10*MIN,||true).unwrap().is_empty());
        assert_eq!(restarted.load("bbbbbbbbbbbbbbbbbbbbbbbb",&mut restarted.lock.lock().unwrap()).unwrap().rules.len(),6);
    }
    #[test]
    fn rule_preferences_migrate_isolate_and_preserve_pending_occurrences(){
        let dir=tempfile::tempdir().unwrap();let root=Some(dir.path().to_path_buf());
        let db=Timers::new(root.clone());let owner="aaaaaaaaaaaaaaaaaaaaaaaa";
        let other="bbbbbbbbbbbbbbbbbbbbbbbb";let at=local_1040();
        let mut legacy=serde_json::to_value(seeded()).unwrap();
        let fields=legacy["rules"][0].as_object_mut().unwrap();
        fields.remove("snoozeMinutes");fields.remove("remindDuringFocus");
        let mut state:State=serde_json::from_value(legacy).unwrap();
        assert_eq!(state.rules[0].snooze_minutes,10);assert!(!state.rules[0].remind_during_focus);
        state.rules[0].remind_during_focus=true;
        assert!(state.rules[0].allows_popup(true,false,false));
        assert!(!state.rules[0].allows_popup(true,true,false));
        assert!(state.rules[0].allows_popup(true,true,true));
        db.persist(owner,state,&mut db.lock.lock().unwrap()).unwrap();
        let shown=db.claim_for(owner,&Local,at,at,||true,|r|r.allows_popup(true,false,true)).unwrap();
        assert_eq!(shown.len(),1);assert!(shown[0].1);
        let key=&shown[0].0.key;
        db.snooze(owner,key,at+8*MIN).unwrap();
        let mut rules=db.load(owner,&mut db.lock.lock().unwrap()).unwrap().rules;
        rules[0].snooze_minutes=0;
        assert!(db.save(owner,serde_json::to_value(&rules).unwrap(),|_|true).is_err());
        rules[0].snooze_minutes=17;rules[0].remind_during_focus=false;
        let (_,changed)=db.save(owner,serde_json::to_value(&rules).unwrap(),|_|true).unwrap();
        assert!(changed.is_empty(),"preferences must not clear snooze or reset schedule");
        let db=Timers::new(root);
        let saved=db.load(owner,&mut db.lock.lock().unwrap()).unwrap();
        assert_eq!(saved.rules[0].snooze_minutes,17);
        assert_eq!(preview(&saved,&Local,saved.rules[0].clone(),at),Some(at+8*MIN));
        let next=at+8*MIN;
        let silent=db.claim_for(owner,&Local,next,next,||true,|r|r.allows_popup(true,false,true)).unwrap();
        assert_eq!(silent.len(),1);assert!(!silent[0].1);
        assert!(db.claim_for(owner,&Local,next,next,||true,|_|true).unwrap().is_empty());
        let saved=db.load(owner,&mut db.lock.lock().unwrap()).unwrap();
        assert_eq!(saved.outcomes[key].status,"quiet");
        let foreign=db.load(other,&mut db.lock.lock().unwrap()).unwrap();
        assert_eq!(foreign.rules[0].snooze_minutes,10);assert!(foreign.outcomes.is_empty());
    }
    #[test]
    fn marking_snoozed_reminder_done_cancels_only_that_occurrence(){
        let db=Timers::new(None);let owner="aaaaaaaaaaaaaaaaaaaaaaaa";let at=local_1040();
        db.persist(owner,seeded(),&mut db.lock.lock().unwrap()).unwrap();
        let first=db.claim(owner,&Local,at,at,||true).unwrap().remove(0);
        db.snooze(owner,&first.key,at+10*MIN).unwrap();
        db.occurrence(owner,"done",&first.key,at+MIN).unwrap();
        let saved=db.load(owner,&mut db.lock.lock().unwrap()).unwrap();
        assert_eq!(saved.outcomes[&first.key].status,"done");
        assert!(!saved.snoozed.contains_key(&first.key));
        assert_eq!(preview(&saved,&Local,saved.rules[0].clone(),at+MIN),Some(at+60*MIN));
    }
    #[test]
    fn copied_preset_has_the_same_cadence_but_independent_identity(){
        let db=Timers::new(None);let owner="aaaaaaaaaaaaaaaaaaaaaaaa";
        let mut original=starter().into_iter().find(|r|r.id=="water").unwrap();
        original.snooze_minutes=17;original.remind_during_focus=true;
        db.persist(owner,State{rules:vec![original.clone()],..State::default()},&mut db.lock.lock().unwrap()).unwrap();
        let mut duplicate=original.clone();duplicate.id="water-copy".into();
        duplicate.schedule=Schedule::Preset{name:"water".into()};
        let old=when("2026-06-15T10:00:00.000Z").unwrap();
        let key=scheduled(&State{rules:vec![original.clone()],..State::default()},&Utc,old,old)[0].key.clone();
        let mut lock=db.lock.lock().unwrap();let mut state=db.load(owner,&mut lock).unwrap();
        state.shown.insert(key.clone(),old);state.snoozed.insert(key.clone(),old+17*MIN);
        state.outcomes.insert(key.clone(),Occurrence{at:old+17*MIN,status:"snoozed".into()});
        db.persist(owner,state,&mut lock).unwrap();drop(lock);
        let (_,updated)=db.save(owner,serde_json::to_value(vec![original.clone(),duplicate.clone()]).unwrap(),|_|true).unwrap();
        assert!(updated.is_empty());
        let state=db.load(owner,&mut db.lock.lock().unwrap()).unwrap();
        assert_eq!(state.rules[0],original);
        assert_eq!(state.rules[1],duplicate);
        assert_eq!(state.snoozed.len(),1);assert_eq!(state.outcomes.len(),1);
        assert_eq!(state.snoozed[&key],old+17*MIN);assert_eq!(state.effective,0);
        let aligned=scheduled(&state,&Utc,old,old);
        assert_eq!(aligned.len(),2);assert_ne!(aligned[0].key,aligned[1].key);
        assert!(!before_addition(&state,&aligned[0]));assert!(before_addition(&state,&aligned[1]));
        let mut duplicate_id=duplicate.clone();duplicate_id.id="water".into();
        assert!(db.save(owner,serde_json::to_value(vec![original.clone(),duplicate_id]).unwrap(),|_|true).is_err());
        duplicate.schedule=Schedule::Once{at:"2020-01-01T09:00:00.000Z".into()};
        assert!(db.save(owner,serde_json::to_value(vec![original,duplicate]).unwrap(),|_|true).is_err());
    }
    #[test]
    fn open_panel_never_inherits_a_replaced_role_account_or_session(){
        let db=Timers::new(None);
        let scope=("a".into(),"issued".into(),"water".into());
        assert!(!db.panel_current(Some(&scope)));
        *db.panel_scope.lock().unwrap()=Some(scope.clone());
        assert!(db.panel_current(Some(&scope)));assert!(!db.panel_current(None));
        for mut case in [scope.clone(),scope.clone(),scope.clone()].into_iter().enumerate(){
            match case.0{0=>case.1.0="b".into(),1=>case.1.1="renewed".into(),_=>case.1.2="new-role".into()}
            assert!(!db.panel_current(Some(&case.1)));
        }
    }
    #[test]
    fn fixed_catchup_day_and_local_repeated_hour_use_a_stable_key(){
        let clock=chrono::FixedOffset::east_opt(3600).unwrap();
        let mut state=State::default();state.rules.truncate(1);
        state.rules[0].schedule=Schedule::Fixed{days:vec![1],times:vec!["10:30".into()]};
        let now=when("2026-06-15T09:31:00.000Z").unwrap();
        let first=due(&state,&clock,now,now-5*MIN);
        assert_eq!(first.len(),1);
        state.shown.insert(first[0].key.clone(),first[0].at);
        let fallback=chrono::FixedOffset::east_opt(0).unwrap();
        assert!(due(&state,&fallback,now+60*MIN,now+55*MIN).is_empty());
        assert!(due(&State{effective:now,rules:state.rules,..State::default()},&clock,now,now-5*MIN).is_empty());
    }
}
