use crate::{accounts::Accounts,action_assets,action_preferences::LocalPreferences,bubble,public_catalog::asset_id,role_cache,roles::Roles};
use crate::context_reminders::{self as context, Cue};
use chrono::{DateTime,Datelike,Local,TimeZone,Timelike,Utc};
use serde::{Deserialize,Serialize};
use serde_json::{json,Value};
use sha2::{Digest,Sha256};
use std::{collections::{BTreeMap,BTreeSet},fs,io::Write,path::PathBuf,sync::Mutex,time::Duration};
use tauri::{AppHandle,Emitter,Manager,WebviewUrl,WebviewWindow,WebviewWindowBuilder};
const MIN:i64=60_000;
const CATCH:i64=15*MIN;
const WEEK:i64=7*24*60*MIN;
const MAX:usize=27;
const SIZE:usize=2*1024*1024;
const MOTIONS:&[&str]=&["wave","water","stretch","look-away","lunch","end-of-day","missYou","loveYou","hug","cheer","shy","think","jump","lookAround","typing"];

#[derive(Clone,Debug,PartialEq,Serialize,Deserialize)]
#[serde(tag="kind",rename_all="lowercase")]
enum Schedule{
    Default,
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
}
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
            ||!used.insert(rule.id.clone())||rule.motion.as_deref().is_some_and(|motion|!MOTIONS.contains(&motion))
            ||rule.action.as_ref().is_some_and(|a|rule.motion.is_some()||!action_assets::role_ok(&a.role_id)||!action_assets::id_ok(&a.id)){return false;}
        rule.title=rule.title.trim().to_owned();rule.body=rule.body.trim().to_owned();
        if !(1..=24).contains(&rule.title.encode_utf16().count())||!(1..=100).contains(&rule.body.encode_utf16().count()){return false;}
        match &mut rule.schedule{
            Schedule::Default=>matches!(rule.id.as_str(),"water"|"stretch"|"look-away"),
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
        motion:Some(motion.into()),action:None,schedule:if time.is_empty(){Schedule::Default}
        else{Schedule::Fixed{days:(0..7).collect(),times:vec![time.into()]}}}).collect()
}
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
struct State{
    rules:Vec<Rule>,shown:BTreeMap<String,i64>,effective:i64,
    #[serde(default)] context:context::Settings,
    #[serde(default)] context_history:context::History,
}
impl Default for State{
    fn default()->Self{Self{rules:starter(),shown:BTreeMap::new(),effective:0,context:context::Settings::default(),context_history:context::History::default()}}
}
#[derive(Clone)]
struct Due{rule:Rule,key:String,at:i64,expires:i64}
fn due<T:TimeZone>(state:&State,tz:&T,now:i64,last:i64)->Vec<Due>{
    let floor=|t:i64|t.div_euclid(MIN)*MIN;
    let ceil=|t:i64|floor(t+MIN-1);
    let from=floor(last.min(now)).max(ceil(now-CATCH)).max(ceil(state.effective));
    let mut all=Vec::new();
    let mut seen=state.shown.keys().cloned().collect::<BTreeSet<_>>();
    for stamp in (from..=now).step_by(MIN as usize){
        let Some(date)=tz.timestamp_millis_opt(stamp).single()else{continue;};
        let day=format!("{}-{}-{}",date.year(),date.month(),date.day());
        let weekday=date.weekday().num_days_from_sunday() as u8;
        let min=i64::from(date.hour()*60+date.minute());
        let clock=format!("{:02}:{:02}",date.hour(),date.minute());
        for rule in state.rules.iter().filter(|r|r.enabled) {
            let matches=match &rule.schedule{
                Schedule::Default=>!(cfg!(any(target_os="macos",target_os="windows"))&&rule.id=="stretch"&&state.context.daytime)
                    &&activity_time(&rule.id,&day,weekday,min),
                Schedule::Fixed{days,times}=>days.contains(&weekday)&&times.contains(&clock),
                Schedule::Interval{days,start,end,every}=>days.contains(&weekday)&&clock>=*start&&clock<=*end&&
                    time(start).is_some_and(|from|(min-from)%every==0),
                Schedule::Once{..}=>false,
            };
            let key=format!("{day}/{}/{clock}",rule.id);
            if matches&&seen.insert(key.clone()){
                all.push(Due{rule:rule.clone(),key,at:stamp,expires:stamp+CATCH});
            }
        }
    }
    for rule in state.rules.iter().filter(|r|r.enabled) {
        if let Schedule::Once{at}=&rule.schedule{
            let Some(stamp)=when(at)else{continue;};
            let key=format!("once/{}/{at}",rule.id);
            if now>=stamp&&now<stamp+CATCH&&seen.insert(key.clone()){
                all.push(Due{rule:rule.clone(),key,at:stamp,expires:stamp+CATCH});
            }
        }
    }
    all.sort_by_key(|r|r.at);all
}
pub struct Timers{root:Option<PathBuf>,lock:Mutex<BTreeMap<String,State>>,
    context:Mutex<(String,context::Runtime)>,
}
impl Timers{
    pub fn new(root:Option<PathBuf>)->Self{Self{root,lock:Mutex::default(),context:Mutex::default()}}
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
    fn save(&self,owner:&str,rules:Value,allowed:impl Fn(&LocalAction)->bool)->Result<Vec<Rule>,String>{
        let mut rules:Vec<Rule>=serde_json::from_value(rules).map_err(|_|"提醒内容或时间不符合要求。")?;
        if !valid_rules(&mut rules){return Err("提醒内容或时间不符合要求。".into());}
        let mut lock=self.lock.lock().unwrap();
        let mut state=self.load(owner,&mut lock)?;
        if state.rules==rules{return Ok(rules);}
        if rules.iter().any(|r|r.action.as_ref().is_some_and(|act|
            !state.rules.iter().any(|old|old.id==r.id&&old.action.as_ref()==Some(act))&&!allowed(act))){
            return Err("该动作未装配到当前角色的定时提醒。".into());
        }
        state.rules=rules.clone();state.effective=Utc::now().timestamp_millis();
        self.persist(owner,state,&mut lock)?;Ok(rules)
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
    fn toggle_quiet(&self,owner:&str,night:i32)->Result<(),String>{
        let mut store=self.lock.lock().unwrap();
        let mut state=self.load(owner,&mut store)?;
        state.context_history.quiet_night=if state.context_history.quiet_night==Some(night){None}else{Some(night)};
        self.persist(owner,state,&mut store)
    }
    fn claim<T:TimeZone>(&self,owner:&str,tz:&T,now:i64,last:i64,still_current:impl Fn()->bool)->Result<Vec<Due>,String>{
        let mut lock=self.lock.lock().unwrap();
        let mut state=self.load(owner,&mut lock)?;
        let rows=due(&state,tz,now,last);
        if rows.is_empty()||!still_current(){return Ok(vec![]);}
        state.shown.retain(|_,stamp|*stamp>=now-WEEK);
        for item in &rows{state.shown.insert(item.key.clone(),item.at);}
        self.persist(owner,state,&mut lock)?;Ok(rows)
    }
}
fn session(app:&AppHandle)->Option<(String,String,String)>{
    let acct=app.state::<Accounts>();
    let (owner,hint)=acct.role_identity()?;
    let token=acct.role_token(&owner)?;
    let role=app.state::<Roles>().active(Some((&owner,hint.as_deref())));
    Some((owner,token,role))
}
pub fn quiet_tonight(app:&AppHandle)->Option<bool>{
    let (owner,_,_)=session(app)?;
    let (night,_)=context::night_clock(&Local::now());
    let timers=app.state::<Timers>();
    let mut store=timers.lock.lock().ok()?;
    let state=timers.load(&owner,&mut store).ok()?;
    Some(state.context_history.quiet_night==Some(night))
}
pub fn toggle_quiet_tonight(app:&AppHandle)->Result<(),String>{
    let (owner,_,_)=session(app).ok_or("请先登录桌宠。")?;
    let (night,_)=context::night_clock(&Local::now());
    app.state::<Timers>().toggle_quiet(&owner,night)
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
            Some(motion.into()),None,Duration::from_secs(8));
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
            let end=if former.as_deref()==Some(&token){last}else{now};
            let mut fixed_due=false;
            if let Ok(rows)=timers.claim(&owner,&Local,now,end,||session(&app).is_some_and(|v|v.0==owner&&v.1==token)){
                fixed_due=!rows.is_empty();
                for item in rows {
                    if !session(&app).is_some_and(|v|v.0==owner&&v.1==token){break;}
                    let expires=Duration::from_millis(item.expires.saturating_sub(now).max(1) as u64);
                    let rule=item.rule;
                    let clock=DateTime::from_timestamp_millis(item.at).map(|t|t.with_timezone(&Local).format("%H:%M").to_string()).unwrap_or_default();
                    bubble::local(&app,&token,item.key,rule.title,rule.body,clock,rule.motion,rule.action,expires);
                }
                last=now;
            }
            contextual(&app,&timers,&owner,&token,now,fixed_due);
            former=Some(token);
        }else{former=None;last=now;*timers.context.lock().unwrap()=Default::default();}
        tokio::time::sleep(Duration::from_secs(5)).await;
    }
}
pub fn open(app:&AppHandle)->tauri::Result<()>{
    if session(app).is_none(){return crate::account_windows::open_account(app,None);}
    if let Some(win)=app.get_webview_window("timers"){return crate::placement::show(app,&win);}
    let window=WebviewWindowBuilder::new(app,"timers",WebviewUrl::App("ui/personal-reminders.html".into()))
        .title("醒酒器 · 定时提醒").inner_size(398.,500.).visible(false).focused(false).resizable(false).decorations(false).transparent(true)
        .shadow(false).skip_taskbar(true).on_navigation(|url|matches!((url.scheme(),url.host_str()),
            ("tauri",Some("localhost"))|("http"|"https",Some("tauri.localhost")))&&
            url.port().is_none()&&url.username().is_empty()&&url.password().is_none()&&url.path()=="/ui/personal-reminders.html")
        .build()?;
    crate::placement::show(app,&window)
}
#[tauri::command]
pub async fn timers_control(win:WebviewWindow,action:String,rules:Option<Value>)->Value{
    let failure=|msg:&str|json!({"ok":false,"message":msg});
    if win.label()!="timers"{return failure("请从定时提醒操作。");}
    let Some((owner,token,role))=session(win.app_handle())else{return failure("请重新登录。");};
    let timers=win.state::<Timers>();
    let prefs=win.state::<LocalPreferences>();
    let assets=win.state::<action_assets::Actions>();
    let allowed=|act:&LocalAction| act.role_id==role&&prefs.for_timer(&owner,&role,&act.id)&&assets.owned_row(&owner,&role,&act.id).is_ok()&&
        session(win.app_handle())==Some((owner.clone(),token.clone(),role.clone()));
    match action.as_str(){
        "close"=>{let _=win.close();json!({"ok":true})},
        "list"=>{
            let mut lock=timers.lock.lock().unwrap();
            match timers.load(&owner,&mut lock){
                Ok(data)=>json!({"ok":true,"rules":data.rules,"limit":MAX,"motions":MOTIONS,
                    "context":data.context,"focusUntil":timers.focus_until(&owner),
                    "contextSupported":cfg!(any(target_os="macos",target_os="windows")),
                    "actions":assets.timer_choices(&owner,&role,|id|prefs.for_timer(&owner,&role,id))}),
                Err(err)=>failure(&err)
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
            Ok(rules)=>{
                bubble::clear_pending_local(win.app_handle());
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
