use crate::{accounts::Accounts,chat,public_catalog::asset_id};
use serde::{Deserialize,Serialize};
use serde_json::{json,Value};
use std::{collections::{BTreeMap,BTreeSet,VecDeque},io::Write,path::PathBuf,sync::Mutex};
use tauri::{AppHandle,Emitter,LogicalSize,Manager,PhysicalPosition,WebviewUrl,WebviewWindow,WebviewWindowBuilder};
#[path="notification_policy.rs"] mod policy;
use policy::Policy;
pub(crate) use policy::{DesktopNotice,DesktopTypes};
const MAX:usize=240;
fn now()->i64{chrono::Utc::now().timestamp_millis()}
fn stamp(v:&Value)->Option<i64>{chrono::DateTime::parse_from_rfc3339(v.as_str()?).ok().map(|t|t.timestamp_millis())}
fn text(v:&Value,fallback:&str)->String{v.as_str().map(str::trim).filter(|s|!s.is_empty())
    .unwrap_or(fallback).chars().filter(|c|!c.is_control()).take(60).collect()}
fn peer(v:&Value)->String{text(v.get("nickname").filter(|n|n.as_str().is_some_and(|s|!s.is_empty())).unwrap_or(&v["username"]),"桌宠好友")}
#[derive(Clone,Serialize,Deserialize,PartialEq)]
#[serde(rename_all="camelCase")]
struct Item{
    key:String,category:String,title:String,detail:String,at:i64,read:bool,status:String,
    #[serde(default,skip_serializing_if="Option::is_none")] expires:Option<i64>,
    #[serde(default,skip_serializing_if="Value::is_null")] target:Value,
}
impl Item{
    fn new(key:String,category:&str,title:String,detail:String,at:i64,target:Value)->Self{
        Self{key,category:category.into(),title,detail,at,read:false,status:"notice".into(),expires:None,target}
    }
    fn pending(mut self,expires:Option<i64>)->Self{self.status="pending".into();self.expires=expires;self}
    fn conversation(&self)->Option<&str>{
        self.target["mode"].as_str()?.strip_prefix("message/")?.rsplit_once('/').map(|(conv,_)|conv)
    }
    fn badge_unread(&self,t:i64)->bool{
        self.unread(t) && (self.key.starts_with("game/") && self.current(t) ||
            self.key.starts_with("message/") && matches!(self.category.as_str(),"messages"|"interactions"))
    }
    fn unread(&self,t:i64)->bool{!self.read && (self.status=="notice" || self.current(t))}
    fn finish(&mut self,status:&str){self.status=status.into();self.read=true;}
    fn current(&self,t:i64)->bool{self.status=="pending"&&self.expires.is_none_or(|end|end>t)}
}
#[derive(Clone,Default,PartialEq,Serialize,Deserialize)]
#[serde(default,rename_all="camelCase")]
struct Saved{ suppressed_keys:BTreeSet<String>,items:VecDeque<Item>, game_muted:bool, quiet_until:i64, quiet_targets:BTreeSet<String>, quiet_friends:BTreeSet<String>, policy:Policy, suppressed:u32, consumed_games:BTreeMap<String,u64> }
impl Saved{
    fn record(&mut self,item:Item){self.record_with_popup(item,None);}
    fn record_with_popup(&mut self,item:Item,popup:Option<bool>){
        if self.items.iter().any(|x|x.key==item.key){return;}
        let t=now();
        if item.category!="messages" && self.silent(t) && item.at>=t-120_000 && !item.key.starts_with("summary/") &&
            !popup.unwrap_or(item.category=="reminders" && if item.key.starts_with("reminder/"){self.policy.local}else{self.policy.important}) {
            self.suppressed_keys.insert(item.key.clone());
            self.suppressed=self.suppressed_keys.len() as u32;
        }
        self.items.push_front(item);
        if self.items.len()>MAX{
            // Keep the single active/deferred update so repeat detections cannot re-notify it.
            let mut conversations=BTreeSet::new();
            let duplicate=self.items.iter().position(|i|i.category=="messages" &&
                i.conversation().is_some_and(|conv|!conversations.insert(conv)));
            let idx=duplicate.or_else(||self.items.iter().rposition(|x|x.category!="updates"&&!x.current(t)))
                .or_else(||self.items.iter().rposition(|x|x.category!="updates"));
            if let Some(idx)=idx{
                if let Some(old)=self.items.remove(idx){self.suppressed_keys.remove(&old.key);}
            }
        }
    }
    fn prune_installed(&mut self,installed:&str) {
        let Some(here)=crate::updates::version(installed)else{return;};
        self.items.retain(|i|i.category!="updates" || i.key.strip_prefix("update/").and_then(crate::updates::version).is_some_and(|v|v>here));
    }
    fn release_checked(&mut self,installed:&str,available:Option<&str>,at:i64)->bool{
        let Some(here)=crate::updates::version(installed)else{return false;};
        let wanted=match available{
            Some(v)=>match crate::updates::version(v){Some(n) if n>here=>Some(format!("update/{v}")),Some(_)=>None,None=>return false},
            None=>None
        };
        let before=self.items.len();
        self.items.retain(|i|i.category!="updates"||Some(&i.key)==wanted.as_ref());
        let removed=self.items.len()!=before;
        if let (Some(key),Some(v))=(wanted,available){
            if self.items.iter().any(|i|i.key==key){return removed;}
            self.record_with_popup(Item::new(key,"updates","桌宠有新版本".into(),format!("版本 {v}"),at,Value::Null).pending(None),Some(true));
            return true;
        }
        removed
    }
    fn later_update(&mut self,key:&str)->bool{
        let Some(i)=self.items.iter_mut().find(|i|i.key==key && i.category=="updates" && i.current(now()))else{return false;};
        i.status="later".into();i.read=true;true
    }
    fn reconcile(&mut self,prefix:&str,incoming:Vec<Item>,t:i64){
        let keys=incoming.iter().map(|item|item.key.clone()).collect::<BTreeSet<_>>();
        for item in &mut self.items{
            if item.key.starts_with(prefix)&&item.status=="pending"&&!keys.contains(&item.key){
                item.finish(if item.expires.is_some_and(|end|end<=t){"expired"}else{"handled"});
            }
        }
        for item in incoming{self.record(item);}
    }
    fn silent(&self,t:i64)->bool{self.quiet_until>t || self.policy.active(t,policy::scene())}
    fn finish_summary(&mut self,t:i64)->Option<String>{
        if self.suppressed==0 || self.silent(t){return None;}
        self.suppressed=0;
        let keys=std::mem::take(&mut self.suppressed_keys);
        let mut actions=0;
        let mut other=0;
        for item in self.items.iter().filter(|i|i.category!="messages" && keys.contains(&i.key)){
            if item.current(t){actions+=1;}
            else if item.unread(t){other+=1;}
        }
        let mut parts=Vec::new();
        if actions>0{parts.push(format!("{actions} 个待办"));}
        if other>0{parts.push(format!("{other} 条通知"));}
        if parts.is_empty(){return None;}
        let msg=format!("静默期间还有{}。",parts.join("、"));
        self.record(Item::new(format!("summary/{t}"),"summary","免打扰已结束".into(),msg.clone(),t,Value::Null));
        Some(msg)
    }
    #[cfg(test)]
    fn counts(&self,t:i64)->(usize,usize){
        let (other,games)=self.pending_actions(t);
        (self.items.iter().filter(|x|x.unread(t)).count(),other+games.len())
    }
    fn record_local(&mut self,id:&str,title:&str,popup:bool){
        let key=format!("reminder/{id}");
        // A snoozed occurrence reuses its ID when it fires again.
        self.items.retain(|i|i.key!=key);
        let mut row=Item::new(key,"reminders",title.chars().take(60).collect(),
            if popup{"本机提醒"}else{"静默期间的本机提醒"}.into(),now(),Value::Null);
        row.read=true;
        self.record_with_popup(row,Some(popup));
    }
    fn reconcile_local(&mut self,shown:&BTreeSet<String>)->bool{
        let mut changed=false;
        for i in &mut self.items {
            if let Some(key)=i.key.strip_prefix("reminder/"){
                if (i.status=="pending"||i.status=="notice"&&!i.read)&&!shown.contains(key){
                    i.status="handled".into();i.read=true;changed=true;
                }
            }
        }
        changed
    }
    fn consume_game(&mut self,key:&str,version:u64)->bool{
        if self.consumed_games.len()>=240 && !self.consumed_games.contains_key(key){self.consumed_games.clear();}
        let latest=self.consumed_games.entry(key.to_owned()).or_default();
        *latest=(*latest).max(version);
        let mut changed=false;
        for row in &mut self.items{
            if row.key.rsplit_once('/').is_some_and(|(prefix,v)|prefix==key&&v.parse::<u64>().is_ok_and(|v|v<=version))
                && row.status=="pending"{row.finish("handled");changed=true;}
        }
        changed
    }
    fn mark_notifications(&mut self,filter:&str){
        for item in &mut self.items{
            if matches!(filter,"all"|"unread") || filter==item.category ||
                (filter=="system"&&matches!(item.category.as_str(),"summary"|"updates")){
                item.read=true;
            }
        }
    }
    fn apply_chat_read(&mut self,conv:&str,id:&str,seq:Option<u64>,batch:Option<&[Value]>,all:bool)->BTreeSet<String>{
        if let Some(batch)=batch.filter(|_|!all) {
            let exact=batch.iter().filter_map(Value::as_str).map(str::to_owned).collect::<BTreeSet<_>>();
            for item in &mut self.items {
                if item.conversation()==Some(conv) && item.key.strip_prefix("message/").is_some_and(|mid|exact.contains(mid)){
                    item.read=true;
                }
            }
            exact
        } else {self.read_through(conv,id,seq,all)}
    }
    fn read_through(&mut self,conv:&str,id:&str,seq:Option<u64>,all:bool)->BTreeSet<String>{
        let mut cleared=BTreeSet::new();
        for item in self.items.iter_mut().filter(|i|i.conversation()==Some(conv)&&i.category!="games"){
            let Some(mid)=item.key.strip_prefix("message/") else{continue};
            let covered=if chat::group_id(conv).is_some(){
                item.target["seq"].as_u64().zip(seq).is_some_and(|(a,b)|a<=b)
            }else{mid<=id};
            if all||mid==id||covered{
                item.read=true;
                cleared.insert(mid.to_owned());
            }
        }
        cleared
    }
    fn retire_ball(&mut self,conv:&str,id:&str){
        for i in self.items.iter_mut().filter(|i|i.conversation()==Some(conv)&&i.target["interaction"]=="football"){
            if i.key.strip_prefix("message/").is_some_and(|old|old<id){i.finish("handled");}
        }
    }
    #[cfg(test)]
    fn pending_actions(&self,t:i64)->(usize,BTreeSet<String>){
        let mut other=0;
        let mut games=BTreeSet::new();
        for row in self.items.iter().filter(|row|row.current(t)){
            if let Some(key)=row.key.strip_prefix("game/").and_then(|key|key.rsplit_once('/').map(|(game,_)|game)){
                games.insert(key.to_owned());
            }else{other+=1;}
        }
        (other,games)
    }
    fn desktop_rows(&self,t:i64)->BTreeMap<String,&Item>{
        let mut rows=BTreeMap::new();
        for row in self.items.iter().filter(|row|row.current(t) || (!row.key.starts_with("message/") && !row.read && row.status=="notice")){
            let key=if row.key.starts_with("game/"){row.key.rsplit_once('/').map(|(key,_)|key).unwrap_or(&row.key)}else{&row.key};
            rows.entry(key.to_owned()).or_insert(row);
        }
        rows
    }
    fn envelope_rows(&self,t:i64)->BTreeMap<String,&Item>{
        self.desktop_rows(t).into_iter().filter(|(_,row)|row.current(t) &&
            (row.key.starts_with("game/") || row.category=="interactions" && row.badge_unread(t))).collect()
    }
    fn desktop_counts(&self,t:i64)->Value{
        let rows=self.envelope_rows(t);
        let games=rows.keys().filter_map(|key|key.strip_prefix("game/")).collect::<Vec<_>>();
        let other=rows.len()-games.len();
        json!({"ok":true,"unread":self.items.iter().filter(|x|x.badge_unread(t)).count(),
            "pending":other+games.len(),"pendingOther":other,"pendingGameKeys":games,
            "reminderCount":rows.len(),"soleReminder":(rows.len()==1).then(||rows.values().next().unwrap().key.as_str())})
    }

}
pub struct Center{
    root:Option<PathBuf>,
    memory:Mutex<BTreeMap<String,Saved>>,
    respond:tokio::sync::Mutex<()>,
    refresh:tokio::sync::Mutex<()>,
    // Ephemeral navigation only: no private message text or session credentials on disk.
    open_page:Mutex<Option<(u64,&'static str)>>,
    open_serial:std::sync::atomic::AtomicU64,
    photo_refresh:tokio::sync::Mutex<()>,
    last_counts:Mutex<Option<Value>>,
    revision:std::sync::atomic::AtomicU64,
}
impl Center{
    pub fn new(root:Option<PathBuf>)->Self{Self{root,revision:Default::default(),last_counts:Default::default(),photo_refresh:Default::default(),memory:Mutex::default(),respond:tokio::sync::Mutex::new(()),refresh:tokio::sync::Mutex::new(()),open_page:Mutex::default(),open_serial:Default::default()}}
    fn path(&self,owner:&str)->Option<PathBuf>{if !asset_id(owner){return None;}Some(self.root.as_ref()?.join(format!("{owner}.json")))}
    fn change<T>(&self,owner:&str,save:bool,run:impl FnOnce(&mut Saved)->T)->Result<T,String>{
        let mut memory=self.memory.lock().map_err(|_|"通知记录暂不可用")?;
        let state=memory.entry(owner.into()).or_insert_with(||self.path(owner).and_then(|p|std::fs::read(p).ok())
            .filter(|bytes|bytes.len()<=512_000).and_then(|bytes|serde_json::from_slice(&bytes).ok()).unwrap_or_default());
        // Also enforce this offline at first read after an app upgrade.
        state.prune_installed(env!("CARGO_PKG_VERSION"));
        if !save{return Ok(run(state));}
        let mut candidate=state.clone();
        let result=run(&mut candidate);
        if *state==candidate{return Ok(result);}
        let data=serde_json::to_vec(&candidate).map_err(|_|"无法保存通知")?;
        if let Some(path)=self.path(owner){
            let dir=path.parent().ok_or("无效的通知目录")?;
            let err=|_|"无法保存本机通知记录";
            std::fs::create_dir_all(dir).map_err(err)?;
            let mut f=tempfile::Builder::new().prefix(".desk-notice-").tempfile_in(dir).map_err(err)?;
            f.write_all(&data).map_err(err)?;
            f.as_file().sync_all().map_err(err)?;
            f.persist(path).map_err(|_|"无法替换本机通知记录")?;
        }
        *state=candidate;
        self.revision.fetch_add(1,std::sync::atomic::Ordering::Relaxed);
        Ok(result)
    }
}
fn current(app:&AppHandle,owner:&str,token:&str)->bool{app.state::<Accounts>().role_token(owner).as_deref()==Some(token)}
fn auth(app:&AppHandle)->Option<(String,String)>{
    let accounts=app.state::<Accounts>();let (owner,_)=accounts.role_identity()?;let token=accounts.role_token(&owner)?;Some((owner,token))
}
pub(crate) fn available_update(app:&AppHandle,owner:&str)->Option<String>{
    app.state::<Center>().change(owner,false,|s|s.items.iter().find(|i|i.category=="updates")
        .and_then(|i|i.key.strip_prefix("update/")).map(str::to_owned)).ok().flatten()
}
pub(crate) fn release_checked(app:&AppHandle,owner:&str,token:&str,version:Option<&str>){
    if !current(app,owner,token){return;}
    if app.state::<Center>().change(owner,true,|s|s.release_checked(env!("CARGO_PKG_VERSION"),version,now())).unwrap_or(false){changed(app);}
}
fn omit_action_duplicates(chats:&mut Vec<Value>,saved:&Saved,t:i64){
    // Only subtract unread message IDs that also have a live action in this conversation.
    let actions=saved.items.iter().filter(|i|i.current(t)&&i.category=="interactions"&&i.badge_unread(t))
        .filter_map(|i|Some((i.conversation()?,i.key.strip_prefix("message/")?))).collect::<BTreeSet<_>>();
    chats.retain_mut(|row|{
        let Some(conv)=row["conversation"].as_str() else{return true};
        let Some(count)=row["count"].as_u64() else{return true};
        let mut ids=row["interactionIds"].as_array().into_iter().flatten()
            .filter_map(Value::as_str).collect::<BTreeSet<_>>();
        if let Some(latest)=row["latestId"].as_str(){ids.insert(latest);}
        let overlap=ids.iter().filter(|id|actions.contains(&(conv,**id))).count() as u64;
        row.as_object_mut().unwrap().remove("interactionIds");
        if overlap>0 && overlap<=count {
            row["count"]=json!(count-overlap);
            return count>overlap;
        }
        true
    });
}
fn desktop_chats(app:&AppHandle,owner:&str,token:&str)->Vec<Value>{
    let mut chats=app.state::<crate::chat_sync::Snapshot>().desk_unread(token);
    if !chats.is_empty(){
        let _=app.state::<Center>().change(owner,false,|s|omit_action_duplicates(&mut chats,s,now()));
    }
    chats
}
fn open_unread_chat(app:&AppHandle,token:&str)->tauri::Result<()>{
    let target=app.state::<crate::chat_sync::Snapshot>().unread_target(token);
    chat::open_view(app,target.as_deref().unwrap_or("directory"))
}
fn desktop_payload(app:&AppHandle,owner:&str,token:&str)->Value{
    let mut counts=app.state::<Center>().change(owner,false,|s|s.desktop_counts(now())).unwrap_or_else(|_|Saved::default().desktop_counts(now()));
    let (_,exact)=app.state::<crate::chat_sync::Snapshot>().unread_summary(token);
    let chats=desktop_chats(app,owner,token).len();
    counts["pending"]=json!(counts["reminderCount"].as_u64().unwrap_or(0)+chats as u64);
    counts["unreadChats"]=json!(chats);counts["unreadChatsExact"]=json!(exact);
    counts
}
pub fn changed(app:&AppHandle){
    let counts=auth(app).map(|(id,token)|desktop_payload(app,&id,&token))
        .unwrap_or_else(||Saved::default().desktop_counts(now()));
    let center=app.state::<Center>();
    let mut last=center.last_counts.lock().unwrap();
    if last.as_ref()!=Some(&counts){
        if let Some(w)=app.get_webview_window("pet"){let _=w.emit("prototype-desk-count",&counts);}
        *last=Some(counts);
    }
    drop(last);
    if let Some(w)=app.get_webview_window("desk-panel"){let _=w.emit("desk-center-changed",());}
}
pub fn close(app:&AppHandle){
    let center=app.state::<Center>();
    *center.last_counts.lock().unwrap()=None;
    if let Ok(mut intent)=center.open_page.lock(){*intent=None;}
    if let Some(w)=app.get_webview_window("desk-panel"){let _=w.destroy();}
}
// The current backend returns a BSON ObjectId but no createdAt for a friend request.
pub(crate) fn invite_time(row:&Value,kind:&str)->Option<i64>{
    stamp(&row["createdAt"]).or_else(||{
        if kind!="friend"{return None;}
        let id=row["id"].as_str().filter(|v|asset_id(v))?;
        i64::from_str_radix(&id[..8],16).ok().map(|sec|sec*1000)
    })
}
fn directory_item(row:&Value,key:&str,t:i64)->Option<Item>{
    let id=row["id"].as_str().filter(|v|asset_id(v))?;
    if row["status"]!="pending"{return None;}
    Some(match key{
        "friend" if row["direction"]=="incoming"=>Item::new(format!("friend/{id}"),"pending",peer(&row["peer"]),
            "申请添加你为好友".into(),invite_time(row,key).unwrap_or(t),json!({"id":id})).pending(None),
        "group"=>Item::new(format!("group/{id}"),"pending",text(&row["groupName"],"群聊邀请"),
            format!("{} 邀请你加入",peer(&row["inviter"])),invite_time(row,key).unwrap_or(t),json!({"id":id})).pending(stamp(&row["expiresAt"])),
        _=>return None,
    })
}
pub fn directory(app:&AppHandle,owner:&str,token:&str,data:&Value){
    if !current(app,owner,token){return;}
    let t=now();
    let _=app.state::<Center>().change(owner,true,|state|{
        for (field,kind) in [("requests","friend"),("groupInvitations","group")]{
            if let Some(rows)=data[field].as_array(){
                state.reconcile(&format!("{kind}/"),rows.iter().filter_map(|r|directory_item(r,kind,t)).collect(),t);
            }
        }
    });
    changed(app);
}
pub fn handled(app:&AppHandle,owner:&str,token:&str,key:&str,decision:&str){
    if !current(app,owner,token){return;}
    let _=app.state::<Center>().change(owner,true,|s|if let Some(i)=s.items.iter_mut().find(|i|i.key==key){
        i.status=match decision {"accept"=>"accepted","reject"=>"rejected",_=>"handled"}.into();i.read=true;
    });
    crate::bubble::remove_invite(app,token,key);
    app.state::<crate::chat_sync::Snapshot>().invalidate_directory(token,key);
    changed(app);
}
pub(crate) fn viewed_game(app:&AppHandle,owner:&str,token:&str,kind:&str,id:&str,version:u64){
    if !current(app,owner,token){return;}
    let key=format!("game/{kind}/{id}/{version}");
    if app.state::<Center>().change(owner,true,|s|{
        let Some(item)=s.items.iter_mut().find(|i|i.key==key && !i.read && i.current(now())) else{return false};
        item.read=true;
        true
    }).unwrap_or(false){changed(app);}
}
pub(crate) fn consume_game(app:&AppHandle,owner:&str,token:&str,kind:&str,id:&str,version:u64){
    if !current(app,owner,token){return;}
    let key=format!("game/{kind}/{id}");
    if app.state::<Center>().change(owner,true,|s|s.consume_game(&key,version)).unwrap_or(false){changed(app);}
}
pub fn read_chat(app:&AppHandle,owner:&str,token:&str,conv:&str,id:&str,seq:Option<u64>,batch:Option<&[Value]>,data:&Value){
    let all=data["ordinaryUnreadCount"]==0 || data["unread"]==false;
    let ids=app.state::<Center>().change(owner,true,|s|{
        s.apply_chat_read(conv,id,seq,batch,all)
    }).unwrap_or_default();
    crate::bubble::prune(app,token,|kind,c,mid,_|kind=="message" && c==Some(conv) && (all||(batch.is_none()&&mid==id)||ids.contains(mid)));
}
/// Receipt and read state are distinct. Retry is safe because the receipt is idempotent.
pub(crate) async fn confirm_received(app:&AppHandle,owner:&str,token:&str,conv:&str,id:&str)->Value{
    let accounts=app.state::<Accounts>();
    let snapshot=app.state::<crate::chat_sync::Snapshot>();
    let _gate=snapshot.unread_gate.lock().await;
    if !current(app,owner,token){return fail("账号已切换。");}
    let receipt=chat::wire(&accounts,token,owner,"confirm",json!({"id":id,"conversationId":conv})).await;
    if !current(app,owner,token){return fail("账号已切换。");}
    if receipt["ok"]!=true{return receipt;}
    let ids=[json!(id)];
    let read=chat::wire(&accounts,token,owner,"read",json!({"readIds":ids,"conversationId":conv})).await;
    if !current(app,owner,token){return fail("账号已切换。");}
    if read["ok"]!=true{return fail("已发送回执，但未能标为已读，请重试。");}
    read_chat(app,owner,token,conv,id,None,Some(&ids),&read["data"]);
    snapshot.note_read(app,token,Some(conv),&read["data"]);
    if let Some(window)=app.get_webview_window("chat"){let _=window.emit("prototype-chat-confirmations",json!([receipt["data"]]));}
    receipt
}
pub fn football_sent(app:&AppHandle,owner:&str,row:&Value){
    if row["interaction"]!="football"{return;}
    if let (Some(conv),Some(id))=(row["conversationId"].as_str(),row["id"].as_str()){
        let _=app.state::<Center>().change(owner,true,|s|s.retire_ball(conv,id));
        changed(app);
    }
}
// A chat projection only identifies a photo. Ask the social API before exposing an action.
pub(crate) fn refresh_photos(app:&AppHandle,owner:&str,token:&str){
    let (app,owner,token)=(app.clone(),owner.to_owned(),token.to_owned());
    tauri::async_runtime::spawn(async move{
        let center=app.state::<Center>();
        let _guard=center.photo_refresh.lock().await;
        if !current(&app,&owner,&token){return;}
        let targets=center.change(&owner,false,|s|{
            s.items.iter().filter(|i|i.target["interaction"]=="photo" && matches!(i.status.as_str(),"pending"|"notice"))
                .filter_map(|i|Some((i.conversation()?.to_owned(),i.key.strip_prefix("message/")?.to_owned())))
                .collect::<Vec<_>>()
        }).unwrap_or_default();
        let accounts=app.state::<Accounts>();
        for (conv,id) in targets{
            if !current(&app,&owner,&token){break;}
            if !chat::football_conversation(&conv)||!asset_id(&id){continue;}
            if let Ok(photo)=crate::social::record(&accounts,&token,&conv,&id).await{
                if !current(&app,&owner,&token){break;}
                photo_state(&app,&owner,&conv,&photo);
            }
        }
    });
}
pub(crate) fn photo_state(app:&AppHandle,owner:&str,conv:&str,photo:&Value){
    if photo["type"]!="photo"||photo["mine"]!=false||photo["conversationId"]!=conv{return;}
    let Some(id)=photo["id"].as_str().filter(|id|asset_id(id)) else{return;};
    let key=format!("message/{id}");
    let center=app.state::<Center>();
    let revision=center.revision.load(std::sync::atomic::Ordering::Relaxed);
    let _=center.change(owner,true,|s|{
        if let Some(i)=s.items.iter_mut().find(|i|i.key==key&&i.conversation()==Some(conv)&&matches!(i.status.as_str(),"notice"|"pending")){
            i.expires=stamp(&photo["expiresAt"]);
            if photo["status"]=="pending"{
                i.status="pending".into();
                i.detail="邀请你一起合照".into();
            }else{
                i.finish(if photo["status"]=="expired"{"expired"}else{"handled"});
                i.detail="合照邀请已结束".into();
            }
        }
    });
    if revision!=center.revision.load(std::sync::atomic::Ordering::Relaxed){changed(app);}
}
fn read_conversations(data:&Value)->BTreeSet<&str>{
    data["conversations"].as_array().into_iter().flatten()
        .filter(|r|r["ordinaryUnreadCount"]==0 || r["unread"]==false)
        .filter_map(|r|r["conversationId"].as_str()).collect()
}
pub fn incoming(app:&AppHandle,owner:&str,token:&str,data:&Value,rows:&[Value],summary_changed:bool){
    if !current(app,owner,token){return;}
    let t=now();
    let center=app.state::<Center>();
    let revision=center.revision.load(std::sync::atomic::Ordering::Relaxed);
    let read=read_conversations(data);
    let _=center.change(owner,true,|state|{
        if let Some(ids)=data["incomingRequests"].as_array(){
            for item in &mut state.items{
                if item.key.starts_with("friend/")&&item.status=="pending"&&!ids.contains(&item.target["id"]){item.finish("handled");}
            }
        }
        if let Some(games)=data["gameNotices"].as_array(){
            let notices=crate::games::clean(&Value::Array(games.clone()));
            let mut newest=BTreeMap::new();
            for n in notices{
                let key=(n["kind"].as_str().unwrap().to_owned(),n["gameId"].as_str().unwrap().to_owned());
                let version=n["version"].as_u64().unwrap();
                if state.consumed_games.get(&format!("game/{}/{}",key.0,key.1)).is_some_and(|floor|version<=*floor){continue;}
                if newest.get(&key).is_none_or(|old:&Value| n["version"].as_u64()>old["version"].as_u64()){
                    newest.insert(key,n);
                }
            }
            state.reconcile("game/",newest.into_values().map(|n| {
                let raw=games.iter().find(|row|row["gameId"]==n["gameId"]&&row["version"]==n["version"]);
                let at=raw.and_then(|row|stamp(&row["updatedAt"])).unwrap_or(t);
                let expires=raw.and_then(|row|stamp(&row["expiresAt"])).or_else(||{
                    ((n["kind"]=="gomoku" && n["event"]=="invite") || (n["kind"]=="draw" && n["version"]==1))
                        .then_some(at.saturating_add(5*60_000))
                });
                let game=if n["kind"]=="gomoku"{"五子棋"}else{"你画我猜"};
                let label=if n["event"]=="invite"{"邀请你参加"}else if n["event"]=="guess"{"有画等你猜"}else{"轮到你了"};
                Item::new(format!("game/{}/{}/{}",n["kind"].as_str().unwrap(),n["gameId"].as_str().unwrap(),n["version"]),
                    "games",game.into(),label.into(),at,n).pending(expires)
            }).collect(),t);
        }
        for row in rows{
            let Some(id)=row["id"].as_str().filter(|id|asset_id(id)) else{continue;};
            let Some(conv)=row["conversationId"].as_str().filter(|id|chat::conversation(id))else{continue;};
            if row["recalledAt"].is_string(){
                if let Some(i)=state.items.iter_mut().find(|i|i.key==format!("message/{id}")&&i.conversation()==Some(conv)){
                    i.finish("recalled");
                    i.detail="对方撤回了一条消息".into();
                }
            }else if row["interaction"]=="football"{state.retire_ball(conv,id);}
        }
        for row in rows.iter().filter(|row|row["sender"]=="admin"&&row["recalledAt"].is_null()){
            let Some(id)=row["id"].as_str().filter(|id|asset_id(id)) else{continue;};
            let Some(conv)=row["conversationId"].as_str().filter(|id|chat::conversation(id))else{continue;};
            let profile=if chat::group_id(conv).is_some(){"群消息"}else{"好友"};
            let (category,detail)=if row["social"]=="photo"{("interactions","发来合照记录")}
                else if row["social"]=="visit"{("interactions","来串门送了一朵花")}
                else if row["interaction"]=="football"{("interactions","传给你一个足球")}
                else if row["interaction"]=="knock"{("interactions","敲了敲你的桌宠")}
                else if row["kind"]=="heart"{("interactions","送给你一颗爱心")}
                else if row["gameResult"]==true{("games","对局已结算")}
                else if row["gameNotice"]==true{("games","对局有新进展")}
                else if row["kind"]=="reminder"{("reminders","发来提醒")}
                else if !row["social"].is_null()||row["interaction"]=="football"{("interactions","发来互动")}
                else{("messages","发来消息")};
            let title=if row["gameResult"]==true{
                let name=if row["gameKind"]=="gomoku"{"五子棋"}else{"你画我猜"};
                match row["gameOutcome"].as_str(){
                    Some("peer") if row["gameKind"]=="gomoku"=>format!("{name} · 你赢了"),
                    Some("sender") if row["gameKind"]=="gomoku"=>format!("{name} · 对方赢了"),
                    Some("tie")=>format!("{name} · 平局"),
                    _=>format!("{name} · 结果"),
                }
            }else{text(&row["senderName"],profile)};
            // General private/group message bodies are deliberately never stored here.
            let detail=if row["gameResult"]==true{text(&row["text"],detail)}else{detail.into()};
            let mut item=Item::new(format!("message/{id}"),category,title,
                detail,stamp(&row["createdAt"]).unwrap_or(t),json!({"seq":row["seq"].as_u64(),"interaction":row["interaction"].as_str().or_else(||row["social"].as_str()),"mode":format!("message/{conv}/{id}")}));
            if row["interaction"]=="football"{
                let latest=!state.items.iter().any(|i|i.target["interaction"]=="football"&&i.conversation()==Some(conv)
                    && i.key.strip_prefix("message/").is_some_and(|known|known>id))
                    && rows.iter().all(|other|other["conversationId"]!=conv||other["interaction"]!="football"||other["id"].as_str()<=Some(id));
                if latest&&row["footballReplied"]!=true{item=item.pending(None);}
                else{item.finish("handled");}
            }
            if category=="reminders"{item.read=true;}
            state.record(item);
        }
        for i in &mut state.items{
            if i.category!="games" && i.conversation().is_some_and(|c|read.contains(c)){i.read=true;}
        }
    });
    crate::bubble::prune(app,token,|kind,conv,id,_|{
        rows.iter().any(|r|r["recalledAt"].is_string()&&r["id"]==id)
            || (kind=="message"&&conv.is_some_and(|c|read.contains(c)))
    });
    if summary_changed||!rows.is_empty()||revision!=center.revision.load(std::sync::atomic::Ordering::Relaxed){
        changed(app);
    }
}
pub fn reminder(app:&AppHandle,owner:&str,id:&str,title:&str,popup:bool){
    let _=app.state::<Center>().change(owner,true,|s|s.record_local(id,title,popup));
    changed(app);
}
pub(crate) fn retire_local_reminders(app:&AppHandle,owner:&str,token:&str){
    if !current(app,owner,token){return;}
    let updated=app.state::<Center>().change(owner,true,|s|s.reconcile_local(&BTreeSet::new())).unwrap_or(false);
    if updated{changed(app);}
}
pub(crate) fn reconcile_reminders(app:&AppHandle,owner:&str,token:&str){
    if !current(app,owner,token){return;}
    let Some(shown)=app.state::<crate::timers::Timers>().active_desktop_occurrences(owner)else{return;};
    let updated=app.state::<Center>().change(owner,true,|s|s.reconcile_local(&shown)).unwrap_or(false);
    if updated{changed(app);}
}
fn apply_silence(app:&AppHandle,owner:&str,token:&str){
    let policy=app.state::<Center>().change(owner,false,|s|{
        (s.silent(now()),s.policy.important,s.policy.local,s.game_muted,s.quiet_targets.clone(),s.quiet_friends.clone())
    });
    let Ok((quiet,important,local,games,targets,friends))=policy else{return;};
    if !quiet&&!games&&targets.is_empty()&&friends.is_empty(){return;}
    crate::bubble::prune(app,token,|kind,conv,_,game|{
        if quiet{
            return match kind{
                "scheduled"|"daily"=>!local,
                "friend"=>conv.is_none()||!important,
                _=>true,
            };
        }
        let peer=conv.and_then(|id|id.strip_prefix("pet-friends:")).and_then(|s|s.split(':').find(|v|*v!=owner));
        if peer.is_some_and(|p|friends.contains(p)){return true;}
        if kind!="game"{return false;}
        let recipient=game.and_then(|g|g["peerId"].as_str().or_else(||g["groupId"].as_str()))
            .or(peer).or(conv);
        games||recipient.is_some_and(|id|targets.contains(id)||friends.contains(id))
    });
}
pub fn pulse(app:&AppHandle,owner:&str,token:&str){
    if !current(app,owner,token){return;}
    let center=app.state::<Center>();let t=now();
    let (sample,finish)=center.change(owner,false,|s|(s.policy.fullscreen||s.policy.presentation,s.suppressed>0&&!s.silent(t))).unwrap_or_default();
    if sample{policy::poll(app);}
    apply_silence(app,owner,token);
    let expired=center.change(owner,false,|s|s.items.iter().any(|i|i.status=="pending"&&!i.current(t))).unwrap_or(false);
    if expired && center.change(owner,true,|s|{
        for item in &mut s.items{
            if item.status=="pending"&&!item.current(t){item.finish("expired");}
        }
    }).is_ok(){changed(app);}
    if finish {
        if let Ok(Some(msg))=center.change(owner,true,|s|s.finish_summary(t)){
            if current(app,owner,token){crate::bubble::summary(app,token,&msg);changed(app);}
        }
    }
}
pub(crate) fn desktop_types(app:&AppHandle)->DesktopTypes{
    auth(app).and_then(|(owner,_)|app.state::<Center>().change(&owner,false,|s|s.policy.desktop).ok()).unwrap_or_default()
}
pub fn allow_important(app:&AppHandle)->bool{
    auth(app).and_then(|(o,_)|app.state::<Center>().change(&o,false,|s|s.policy.important).ok()).unwrap_or(false)
}
pub(crate) fn local_quiet(app:&AppHandle,owner:&str,t:i64)->(bool,bool,bool){
    app.state::<Center>().change(owner,false,|s|(s.quiet_until>t,s.policy.active(t,policy::scene()),s.policy.local)).unwrap_or((false,false,true))
}
pub fn allow_local(app:&AppHandle)->bool{
    auth(app).and_then(|(o,_)|app.state::<Center>().change(&o,false,|s|!s.silent(now())||s.policy.local).ok()).unwrap_or(true)
}
pub fn game_setting(app:&AppHandle,owner:&str)->bool{
    app.state::<Center>().change(owner,false,|s|s.game_muted).unwrap_or(false)
}
pub fn quiet_remaining(app:&AppHandle)->bool{
    auth(app).and_then(|(owner,_)|app.state::<Center>().change(&owner,false,|s|s.silent(now())).ok()).unwrap_or(false)
}
pub fn suppress_quiet(app:&AppHandle,owner:&str)->bool{
    app.state::<Center>().change(owner,false,|s|s.silent(now())).unwrap_or(false)
}
pub fn games_muted(app:&AppHandle)->bool{
    auth(app).and_then(|(owner,_)|app.state::<Center>().change(&owner,false,|s|s.game_muted||s.silent(now())).ok()).unwrap_or(false)
}
pub(crate) fn friend_mute(app:&AppHandle,owner:&str,id:&str,value:Option<bool>)->Result<bool,String>{
    if !asset_id(id){return Err("好友标识无效。".into());}
    let result=app.state::<Center>().change(owner,value.is_some(),|s|{
        if let Some(muted)=value {
            if muted&&s.quiet_friends.len()<240{s.quiet_friends.insert(id.into());}
            if !muted{s.quiet_friends.remove(id);}
        }
        s.quiet_friends.contains(id)
    });
    if value==Some(true){
        if let Some(token)=app.state::<Accounts>().role_token(owner){apply_silence(app,owner,&token);}
    }
    result
}
pub fn friend_muted(app:&AppHandle,row:&Value)->bool{
    if row["conversationId"].as_str().is_some_and(|id|chat::group_id(id).is_some()){return false;}
    row["senderId"].as_str().zip(auth(app)).is_some_and(|(id,(owner,_))|
        friend_mute(app,&owner,id,None).unwrap_or(false))
}
pub fn game_muted_for(app:&AppHandle,target:&Value)->bool{
    auth(app).and_then(|(owner,_)|app.state::<Center>().change(&owner,false,|s|{
        s.game_muted||s.silent(now())||
            target["peerId"].as_str().is_some_and(|id|s.quiet_friends.contains(id)) ||
            target["peerId"].as_str().or_else(||target["groupId"].as_str()).is_some_and(|id|s.quiet_targets.contains(id))
    }).ok()).unwrap_or(false)
}
pub fn save_game_mute(app:&AppHandle,owner:&str,value:bool)->Result<(),String>{
    app.state::<Center>().change(owner,true,|s|s.game_muted=value)?;
    if let Some(token)=app.state::<Accounts>().role_token(owner){apply_silence(app,owner,&token);}
    if let Some(w)=app.get_webview_window("games"){let _=w.emit("game-muted",value);}
    changed(app);Ok(())
}
const DESK_WIDTH:f64=360.;
fn desk_max_height(page:&str)->Option<f64>{
    Some(match page{"quick"=>300.,"attention"=>380.,"center"|"prefs"=>480.,_=>return None})
}
fn desk_dimensions(page:&str, height:f64, usable:(f64,f64))->Option<(f64,f64)>{
    if !height.is_finite(){return None;}
    Some((DESK_WIDTH.min(usable.0),height.ceil().clamp(136.,desk_max_height(page)?).min(usable.1)))
}
fn fit_desk(window:&WebviewWindow,page:&str,height:f64,entering:bool)->tauri::Result<bool>{
    if desk_max_height(page).is_none()||!height.is_finite(){return Ok(false);}
    let compact=matches!(page,"quick"|"attention");
    #[cfg(any(target_os="macos",target_os="windows"))]
    crate::placement::desk_titlebar(window,page)?;
    // A content refresh must never take the user out of fullscreen or zoom.
    if window.is_fullscreen()? || window.is_maximized()? { return Ok(true); }
    #[cfg(not(any(target_os="macos",target_os="windows")))]
    if compact&&window.is_resizable()?{window.set_resizable(false)?;}
    let scale=window.scale_factor()?;
    let monitor=window.current_monitor()?.or(window.primary_monitor()?);
    let area=monitor.as_ref().map(|m|m.work_area());
    let measured=window.inner_size()?;
    let outer=window.outer_size()?;
    let frame=(outer.width.saturating_sub(measured.width),outer.height.saturating_sub(measured.height));
    let usable=area.map(|a|(f64::from(a.size.width.saturating_sub(frame.0))/scale,
        f64::from(a.size.height.saturating_sub(frame.1))/scale)).unwrap_or((DESK_WIDTH,480.));
    let Some((mut w,mut h))=desk_dimensions(page,height,usable)else{return Ok(false);};
    if compact && !entering {
        w = (f64::from(measured.width) / scale).min(usable.0);
    }
    if !compact{
        let (width,height)=if entering{
            window.state::<crate::desktop_appearance::Appearance>().layout_size(page).unwrap_or((DESK_WIDTH,480.))
        }else{(f64::from(measured.width)/scale,f64::from(measured.height)/scale)};
        w=width.max(330.).min(usable.0);
        h=height.max(300.).min(usable.1);
    }
    let (pw,ph)=((w*scale).round() as u32,(h*scale).round() as u32);
    if measured.width!=pw||measured.height!=ph{window.set_size(LogicalSize::new(w,h))?;}
    if let Some(work)=area{
        // Keep the user's dragged top/left edge unless expansion needs to fit the work area.
        let pos=window.outer_position()?;
        let x=pos.x.clamp(work.position.x,work.position.x+work.size.width.saturating_sub(pw.saturating_add(frame.0)) as i32);
        let y=pos.y.clamp(work.position.y,work.position.y+work.size.height.saturating_sub(ph.saturating_add(frame.1)) as i32);
        if pos.x!=x||pos.y!=y{window.set_position(PhysicalPosition::new(x,y))?;}
    }
    Ok(true)
}
pub fn open(app:&AppHandle)->tauri::Result<()>{open_page(app,"quick")}
pub(crate) fn open_page(app:&AppHandle,page:&'static str)->tauri::Result<()>{
    if auth(app).is_none(){return crate::account_windows::open_account(app,None);}
    let center=app.state::<Center>();
    let rev=center.open_serial.fetch_add(1,std::sync::atomic::Ordering::Relaxed).wrapping_add(1);
    show_page(app,center.inner(),page,rev)
}
fn show_page(app:&AppHandle,center:&Center,page:&'static str,rev:u64)->tauri::Result<()>{
    if let Ok(mut pending)=center.open_page.lock(){if pending.as_ref().is_none_or(|(old,_)|rev>=*old){*pending=Some((rev,page));}}
    let w=if let Some(w)=app.get_webview_window("desk-panel"){w}else{
        crate::placement::build_business_window(WebviewWindowBuilder::new(app,"desk-panel",WebviewUrl::App("ui/desk-panel.html".into()))
            .title("醒酒器 · 快捷面板").inner_size(DESK_WIDTH,if page=="quick"{148.}else{264.}).resizable(false)
            .decorations(false).transparent(true).background_color(tauri::window::Color(0,0,0,0)).shadow(false).visible(false)
            .on_navigation(|u|matches!((u.scheme(),u.host_str()),("tauri",Some("localhost"))|("http"|"https",Some("tauri.localhost")))
                &&u.port().is_none()&&u.username().is_empty()&&u.password().is_none()&&u.path()=="/ui/desk-panel.html"), "desk-panel")?
    };
    #[cfg(any(target_os="macos",target_os="windows"))]
    crate::placement::desk_titlebar(&w,page)?;
    let _=w.emit("desk-center-changed",());
    crate::placement::show(app,&w)
}
fn display(app:&AppHandle,owner:&str,token:&str)->Value{
    let t=now();
    let dir=app.state::<crate::chat_sync::Snapshot>().cached_directory(token).unwrap_or_default();
    let chats=desktop_chats(app,owner,token);
    let data=app.state::<Center>().change(owner,false,|s|{
        let unread=s.items.iter().filter(|i|i.badge_unread(t)).count();
        let mut items=s.items.iter().cloned().collect::<Vec<_>>();
        for i in &mut items{if !i.badge_unread(t){i.read=true;}if i.status=="pending"&&i.expires.is_some_and(|v|v<=t){i.finish("expired");}}
        items.sort_by_key(|i|std::cmp::Reverse(i.at));
        let attention=s.envelope_rows(t).into_values().map(|row|row.key.as_str()).collect::<Vec<_>>();
        json!({"items":items,"attention":attention,"unread":unread,"unreadChats":chats.len(),"pending":attention.len()+chats.len(),"gameMuted":s.game_muted,"quietUntil":s.quiet_until,"quietTargets":s.quiet_targets,"policy":s.policy,"supportsPresentation":cfg!(target_os="windows")})
    }).unwrap_or_default();
    let previews=dir["previews"].as_array();
    let mut peers=dir["friendships"].as_array().into_iter().flatten().filter_map(|r| {
        if r["canSend"]!=true{return None;}
        let conv=r["conversationId"].as_str().filter(|id|chat::football_conversation(id))?;
        let id=r["peer"]["id"].as_str().filter(|id|asset_id(id))?;
        let latest=previews.into_iter().flatten().filter(|p|p["conversationId"]==conv).filter_map(|p|stamp(&p["createdAt"])).max().unwrap_or(0);
        Some((latest,json!({"name":peer(&r["peer"]),"conversation":conv,"id":id,"avatar":r["peer"]["avatar"]})))
    }).collect::<Vec<_>>();
    peers.sort_by_key(|i|std::cmp::Reverse(i.0));
    let open=app.state::<Center>().open_page.lock().ok().and_then(|it|it.as_ref().map(|(serial,page)|json!({"serial":serial,"page":page})));
    let unread=chats.into_iter().map(|mut chat|{
        let conv=&chat["conversation"];
        let title=dir["groups"].as_array().into_iter().flatten().find(|r|&r["conversationId"]==conv)
            .map(|r|text(&r["name"],"群聊")).or_else(||dir["friendships"].as_array().into_iter().flatten()
            .find(|r|&r["conversationId"]==conv).map(|r|peer(&r["peer"]))).unwrap_or_else(||"未读会话".into());
        chat["title"]=json!(title);chat
    }).collect::<Vec<_>>();
    json!({"ok":true,"owner":owner,"data":data,"open":open,"unreadConversations":unread,"friends":peers.into_iter().take(12).map(|(_,p)|p).collect::<Vec<_>>(),
        "targets":crate::game_room::targets(&dir)})
}
fn authorize_item(item:&Item)->bool{item.current(now())}
fn fail(msg:&str)->Value{json!({"ok":false,"message":msg})}
pub async fn respond(app:&AppHandle,owner:&str,token:&str,id:&str,decision:&str)->Value{
    if !current(app,owner,token){return fail("账号已切换。");}
    let state=app.state::<Center>();let accounts=app.state::<Accounts>();
            let Ok(_guard)=state.respond.try_lock()else{return fail("正在处理上一条通知。");};
            let item=state.change(owner,false,|s|s.items.iter().find(|i|i.key==id&&authorize_item(i)).cloned()).ok().flatten();
            let Some(item)=item else{return fail("该通知已经处理或过期。");};
            let decision=matches!(decision,"accept"|"reject").then_some(decision);
            let Some(decision)=decision else{return fail("无效操作。");};
            let op=if id.starts_with("friend/"){"friendRespond"}else if id.starts_with("group/"){"groupInviteRespond"}else{return fail("该事项需前往对应窗口操作。");};
            let result=chat::wire(&accounts,token,owner,op,json!({"id":item.target["id"],"action":decision})).await;
            if !current(app,owner,token){return fail("账号已切换。");}
            if result["ok"]==true{handled(app,owner,token,id,decision);}
            else if matches!(result["status"].as_u64(),Some(404|409|410)){handled(app,owner,token,id,"handled");}
            else{return result;}
            if let Some(chat)=app.get_webview_window("chat"){let _=chat.emit("prototype-chat-directory",());}
    json!({"ok":true})
}
pub fn pending_invite_keys(app:&AppHandle,owner:&str)->BTreeSet<String>{
    app.state::<Center>().change(owner,false,|s|s.items.iter().filter(|i|i.category=="pending"&&i.current(now())).map(|i|i.key.clone()).collect()).unwrap_or_default()
}
#[tauri::command]
pub async fn desk_panel(window:WebviewWindow,action:String,input:Option<Value>)->Value{
    let app=window.app_handle();
    if window.label()=="pet"&&action=="open"{return json!({"ok":open(app).is_ok()});}
    if !matches!(window.label(),"desk-panel"|"pet"){return fail("请从桌宠操作。");}
    if window.label()=="desk-panel" && action=="dismiss-window"{return json!({"ok":window.close().is_ok()});}
    if window.label()=="desk-panel" && action=="drag-window"{return json!({"ok":window.start_dragging().is_ok()});}
    let Some((owner,token))=auth(app)else{return fail("请先登录桌宠。");};
    let state=app.state::<Center>();let accounts=app.state::<Accounts>();
    if window.label()=="pet"{
        return match action.as_str(){
            "counts"=>desktop_payload(app,&owner,&token),
            "open-reminder"=>{
                let chats=desktop_chats(app,&owner,&token);
                let item=state.change(&owner,false,|s|s.envelope_rows(now()).values()
                    .copied().max_by_key(|i|i.at).cloned()).ok().flatten();
                let result=if let Some(conv)=chats.first().and_then(|r|r["conversation"].as_str()).filter(|id|chat::conversation(id)){
                    // Use the same de-duplicated order as the badge: mentions, then latest unread.
                    chat::open_view(app,&format!("unread/{conv}"))
                }else{match item{
                    Some(i) if i.key.starts_with("game/")=>crate::game_room::open(app,i.target),
                    Some(i) if i.key.starts_with("friend/")||i.key.starts_with("group/")=>chat::open_view(app,&i.key),
                    Some(i) if i.category=="interactions"&&i.target["mode"].is_string()=>chat::open_view(app,i.target["mode"].as_str().unwrap()),
                    Some(i) if i.category=="reminders"=>i.key.strip_prefix("reminder/").map_or_else(||crate::timers::open(app),|key|crate::timers::open_occurrence(app,key)),
                    Some(i) if i.category=="updates"=>crate::settings_hub::open_updates(app),
                    Some(i) if i.category=="summary"=>open_page(app,"center"),
                    Some(_)=>open_page(app,"attention"),
                    None=>open(app),
                }};
                json!({"ok":result.is_ok()})
            }
            _=>fail("请从桌面快捷面板操作。"),
        };
    }
    let input=input.unwrap_or_default();
    let id=input["key"].as_str().unwrap_or_default();
    match action.as_str(){
        "snapshot"=>return display(app,&owner,&token),
        "remember-size"=>{
            if let Some(page @ ("center"|"prefs"))=input["view"].as_str(){
                if window.is_maximized().unwrap_or(true)||window.is_fullscreen().unwrap_or(true){return json!({"ok":false});}
                if let (Ok(size),Ok(scale))=(window.inner_size(),window.scale_factor()){
                    let size=size.to_logical::<f64>(scale);
                    if size.width>=330.&&size.height>=300.{
                        let ok=window.state::<crate::desktop_appearance::Appearance>().remember_layout(page,(size.width,size.height)).is_ok();
                        return json!({"ok":ok});
                    }
                }
            }
            return json!({"ok":false});
        }
        "fit"=>{
            if let Some((page,height))=input["view"].as_str().zip(input["height"].as_f64()){
                match fit_desk(&window,page,height,input["entering"]==true){
                    Ok(true)=>return json!({"ok":true}),
                    _=>{}
                }
            }
            return json!({"ok":false});
        },
        "refresh"=>{
            let Ok(_guard)=state.refresh.try_lock()else{return display(app,&owner,&token);};
            let result=chat::wire(&accounts,&token,&owner,"directory",Value::Null).await;
            if !current(app,&owner,&token){return fail("账号已切换。");}
            if result["ok"]!=true{return fail("连接失败，已保留上次通知。");}
            let snapshot=app.state::<crate::chat_sync::Snapshot>();
            snapshot.remember_directory(&token,&result["data"]);
            directory(app,&owner,&token,&result["data"]);
            return display(app,&owner,&token);
        },
        "read-all"=>if let Err(e)=state.change(&owner,true,|s|{
            s.mark_notifications(input["filter"].as_str().unwrap_or("all"));
        }){return fail(&e)},
        "settings"=>{
            let value=input["value"].as_bool().unwrap_or(false);
            let result=match input["setting"].as_str(){
                Some("desktop")=>{
                    let (Some(key),Some(enabled))=(input["category"].as_str(),input["value"].as_bool())else{return fail("无效的通知类型设置。");};
                    if !DesktopTypes::default().set(key,enabled){return fail("无效的通知类型。");}
                    state.change(&owner,true,|s|{s.policy.desktop.set(key,enabled);})
                }
                Some("games")=>save_game_mute(app,&owner,value),
                Some("focus")=>state.change(&owner,true,|s|s.quiet_until=if value{now()+25*60_000}else{0}),
                Some("schedule")=>{
                    let (Some(start),Some(end))=(input["start"].as_str().and_then(policy::minute),input["end"].as_str().and_then(policy::minute)) else{return fail("时间须为 HH:MM。");};
                    if start==end{return fail("起止时间不能相同。");}
                    state.change(&owner,true,|s|{s.policy.scheduled=value;s.policy.start=start;s.policy.end=end;})
                },
                Some(k @ ("fullscreen"|"meeting"|"presentation"|"important"|"local"))=>state.change(&owner,true,|s|match k{
                    "fullscreen"=>s.policy.fullscreen=value,"meeting"=>s.policy.meeting=value,"presentation"=>s.policy.presentation=value,
                    "important"=>s.policy.important=value,_=>s.policy.local=value
                }),
                Some("target")=>{
                    let Some(target)=input["target"].as_str().filter(|v|asset_id(v)||chat::group_id(v).is_some()) else{return fail("无效的会话。");};
                    state.change(&owner,true,|s|{if value&&s.quiet_targets.len()<200{s.quiet_targets.insert(target.into());}else if !value{s.quiet_targets.remove(target);}})
                },
                _=>return fail("无效的设置。"),
            };
            if let Err(e)=result{return fail(&e);}
            apply_silence(app,&owner,&token);
            if input["setting"]=="desktop"{
                if let Ok(types)=state.change(&owner,false,|s|s.policy.desktop){
                    crate::bubble::desktop_changed(app,&token,types);
                }
            }
        }
        "respond"=>{
            let r=respond(app,&owner,&token,id,input["decision"].as_str().unwrap_or("")).await;
            if r["ok"]!=true{return r;}
        }
        "confirm-friend-reminder"=>{
            let target=state.change(&owner,false,|s|s.items.iter().find(|i|i.key==id&&i.category=="reminders")
                .and_then(|i|Some((i.key.strip_prefix("message/")?.to_owned(),i.conversation()?.to_owned())))).ok().flatten();
            let Some((msg,conv))=target.filter(|(msg,conv)|asset_id(msg)&&chat::conversation(conv)) else{return fail("该提醒已不可用。");};
            let result=confirm_received(app,&owner,&token,&conv,&msg).await;
            if result["ok"]!=true{return result;}
        }
        "update-later"=>{
            if !state.change(&owner,true,|s|s.later_update(id)).unwrap_or(false){return fail("没有待处理的此版本更新。");}
        }
        "activate"=>{
            let item=state.change(&owner,false,|s|s.items.iter().find(|i|i.key==id).cloned()).ok().flatten();
            let Some(item)=item else{return fail("该通知已不在列表。");};
            if item.category=="summary"{
                // Dismissing this local digest leaves its component actions untouched.
            }else if item.category=="updates"{
                if crate::settings_hub::open_updates(app).is_err(){return fail("未能打开关于与更新。");}
            }else if let Some(key)=item.key.strip_prefix("reminder/"){
                if crate::timers::open_occurrence(app,key).is_err(){return fail("未能打开定时提醒。");}
                return display(app,&owner,&token);
            }else if let Some(mode)=item.target["mode"].as_str(){if chat::open_view(app,mode).is_err(){return fail("聊天窗口未能打开。");}}
            else if item.key.starts_with("game/")&&item.current(now()){
                if crate::game_room::open(app,item.target).is_err(){return fail("游戏窗口未能打开。");}
            }else{return fail("该事项已处理或过期。");}
            // A successful window open does not establish that its target was rendered.
            if item.category=="summary" || item.category=="updates" {
                let _=state.change(&owner,true,|s|if let Some(i)=s.items.iter_mut().find(|i|i.key==id){i.read=true;});
            }
        }
        "quick"=>{
            let op=input["op"].as_str().unwrap_or_default();
            match op{
                "contacts"=>if chat::open_view(app,"contacts").is_err(){return fail("未能打开好友。");},
                "unread"=>{
                    let result=if let Some(conv)=input["conversation"].as_str(){
                        let Some(target)=app.state::<crate::chat_sync::Snapshot>().desk_unread_target(&token,conv)else{return fail("这条消息已读或不可用。");};
                        chat::open_view(app,&target)
                    }else{open_unread_chat(app,&token)};
                    if result.is_err(){return fail("未能打开未读消息。");}
                },
                "chat"=>if chat::open(app).is_err(){return fail("未能打开聊天。");},
                "games"=>if crate::game_room::open(app,Value::Null).is_err(){return fail("未能打开游戏。");},
                "actions"=>{let accounts=app.state::<Accounts>();let hint=accounts.role_identity().and_then(|(_,r)|r);
                    let role=app.state::<crate::roles::Roles>().active(Some((&owner,hint.as_deref())));
                    if crate::action_assets::open(app,role).is_err(){return fail("未能打开动作库。");}},
                "timers"=>if crate::timers::open(app).is_err(){return fail("未能打开提醒。");},
                _=>{
                    let Some(conv)=input["conversation"].as_str().filter(|id|chat::football_conversation(id))else{return fail("请选择好友。");};
                    let dir=app.state::<crate::chat_sync::Snapshot>().cached_directory(&token).unwrap_or_default();
                    let f=dir["friendships"].as_array().into_iter().flatten().find(|row|row["conversationId"]==conv&&row["canSend"]==true);
                    let Some(f)=f else{return fail("好友状态已变化，请刷新。");};
                    let result=match op{
                        "friend-chat"=>chat::open_view(app,conv),
                        "visit"|"photo"=>chat::open_view(app,&format!("{op}/{conv}")),
                        "friend-game"=>crate::game_room::open(app,json!({"peerId":f["peer"]["id"],"label":peer(&f["peer"])})),
                        "heart"=>{
                            let result=chat::wire(&accounts,&token,&owner,"send",json!({"kind":"heart","conversationId":conv,"clientId":input["clientId"]})).await;
                            if !current(app,&owner,&token){return fail("账号已切换。");}
                            return result;
                        },
                        _=>return fail("无效的互动操作。"),
                    };
                    if result.is_err(){return fail("窗口未能打开。");}
                }
            }
        },
        _=>return fail("无效的面板操作。"),
    }
    changed(app);
    display(app,&owner,&token)
}

#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn desktop_actions_subtract_only_known_unread_ids(){
        let mut saved=Saved::default();
        for id in ["a","b"]{
            let mut item=incoming_message("peer",id,1).pending(None);
            item.category="interactions".into();
            saved.record(item);
        }
        let mut chats=vec![json!({"conversation":"peer","count":3,"interactionIds":["a","b","a"],"latestId":"c"})];
        omit_action_duplicates(&mut chats,&saved,now());
        assert_eq!(chats[0]["count"],1);
        let mut only=vec![json!({"conversation":"peer","count":2,"interactionIds":["a","b"],"latestId":"b"})];
        omit_action_duplicates(&mut only,&saved,now());
        assert!(only.is_empty());
    }
    #[test]
    fn desk_panel_shrinks_to_content_and_gives_long_lists_a_scroll_limit(){
        let workspace=(1440.,800.);
        assert_eq!(desk_dimensions("quick",0.,workspace),Some((360.,136.)));
        assert_eq!(desk_dimensions("quick",216.2,workspace),Some((360.,217.)));
        assert_eq!(desk_dimensions("attention",580.,workspace),Some((360.,380.)));
        assert_eq!(desk_dimensions("center",680.,workspace),Some((360.,480.)));
        assert_eq!(desk_dimensions("prefs",680.,(310.,275.)),Some((310.,275.)));
        assert_eq!(desk_dimensions("unknown",200.,workspace),None);
        assert_eq!(desk_dimensions("quick",f64::NAN,workspace),None);
    }
    const ME:&str="aaaaaaaaaaaaaaaaaaaaaaaa";
    const OTHER:&str="bbbbbbbbbbbbbbbbbbbbbbbb";
    const INVITE:&str="111111111111111111111111";
    const GROUP:&str="222222222222222222222222";
    fn friend(t:i64)->Item{directory_item(&json!({"id":INVITE,"status":"pending","direction":"incoming","peer":{"nickname":"婧婧"}}),"friend",t).unwrap()}
    fn incoming_message(conv:&str,id:&str,seq:u64)->Item{
        Item::new(format!("message/{id}"),"messages","好友".into(),"发来消息".into(),now(),
            json!({"mode":format!("message/{conv}/{id}"),"seq":seq,"canReply":true}))
    }
    #[test]
    fn only_live_games_and_unread_chat_messages_light_badges(){
        let mut s=Saved::default();let t=now();
        s.record(friend(t));
        for (key,category) in [("message/reminder","reminders"),("message/result","games"),("update/1","updates"),("summary/1","summary")]{
            s.record(Item::new(key.into(),category,String::new(),String::new(),t,Value::Null));
        }
        let mut photo=incoming_message("a","1",0).pending(None);
        photo.category="interactions".into();photo.target["interaction"]=json!("photo");
        s.record(photo);
        s.record(incoming_message("a","2",0));
        assert_eq!(s.desktop_counts(t)["unread"],2);
        s.apply_chat_read("a","",None,Some(&[json!("2")]),false);
        assert_eq!(s.desktop_counts(t)["unread"],1);
        s.apply_chat_read("a","",None,Some(&[json!("2")]),true);
        assert_eq!(s.desktop_counts(t)["unread"],0);
        assert!(s.envelope_rows(t).is_empty());
        assert!(s.items.iter().any(|i|i.key=="message/1"&&i.current(t)));
        s.record(Item::new("game/draw/x/1".into(),"games",String::new(),String::new(),t,Value::Null).pending(None));
        assert_eq!(s.desktop_counts(t)["soleReminder"],"game/draw/x/1");
    }
    #[test]
    fn partial_read_respects_group_sequence_and_never_clears_another_chat(){
        let mut s=Saved::default();
        let group=format!("pet-group:{GROUP}");
        let peer=format!("pet-friends:{ME}:{OTHER}");
        s.record(incoming_message(&group,"zz",1));
        s.record(incoming_message(&group,"mm",2));
        s.record(incoming_message(&group,"aa",3));
        s.record(incoming_message(&peer,"bb",0));
        let ids=s.read_through(&group,"mm",Some(2),false);
        assert_eq!(ids,BTreeSet::from(["zz".to_owned(),"mm".to_owned()]));
        assert!(!s.items[0].read&&!s.items[1].read);
        s.read_through(&peer,"bb",None,false);
        assert_eq!(s.counts(now()),(1,0));
        s.read_through(&group,"",None,true);
        assert_eq!(s.counts(now()),(0,0));
    }
    #[test]
    fn category_read_preserves_invites_and_quiet_summary_ignores_finished_work(){
        let mut s=Saved::default();
        let t=now();
        s.policy.meeting=true;
        s.record(friend(t));
        s.record(incoming_message("direct","one",0));
        s.mark_notifications("messages");
        assert_eq!(s.counts(t),(1,1));
        s.mark_notifications("all");
        assert_eq!(s.counts(t),(0,1));
        s.reconcile("friend/",vec![],t);
        s.policy.meeting=false;
        assert!(s.finish_summary(t).is_none());
    }
    #[test]
    fn read_ball_remains_actionable_until_superseded_or_returned(){
        let mut s=Saved::default();
        for (conv,id) in [("a","1"),("b","2"),("a","3")]{
            let mut i=incoming_message(conv,id,0).pending(None);
            i.target["interaction"]=json!("football");
            i.category="interactions".into();
            s.retire_ball(conv,id);
            s.record(i);
        }
        s.read_through("a","3",None,true);
        assert_eq!(s.counts(now()),(1,2));
        assert_eq!(s.desktop_rows(now()).len(),2);
        assert_eq!(s.desktop_counts(now())["soleReminder"],"message/2");
        s.read_through("b","2",None,true);
        assert_eq!(s.desktop_counts(now())["reminderCount"],0);
        assert_eq!(s.desktop_rows(now()).len(),2);
        // Reading the notification alone cannot hide a server-side unread chat.
        let mut chats=vec![json!({"conversation":"a","count":1,"latestId":"3"})];
        omit_action_duplicates(&mut chats,&s,now());
        assert_eq!(chats.len(),1);
        s.retire_ball("a","4");
        assert_eq!(s.counts(now()),(0,1));
    }
    #[test]
    fn actionable_interaction_subtracts_only_itself_from_mixed_unread(){
        let mut s=Saved::default();
        let mut item=incoming_message("a","one",0).pending(None);
        item.category="interactions".into();
        s.record(item);
        let mut rows=vec![json!({"conversation":"a","count":1,"latestId":"one"}),
            json!({"conversation":"a","count":2,"latestId":"one"}),
            json!({"conversation":"b","count":1,"latestId":"other"})];
        omit_action_duplicates(&mut rows,&s,now());
        assert_eq!(rows.len(),2);
        assert_eq!(rows[0]["count"],1);
    }
    #[test]
    fn busy_chat_does_not_evict_unrelated_history(){
        let mut s=Saved::default();
        s.record(incoming_message("quiet","old",0));
        for index in 0..MAX{s.record(incoming_message("busy",&index.to_string(),0));}
        assert_eq!(s.items.len(),MAX);
        assert!(s.items.iter().any(|i|i.key=="message/old"));
    }
    #[test]
    fn quiet_summary_once_across_reopen_and_exceptions_do_not_count(){
        let t=now();let mut s=Saved::default();s.policy.meeting=true;s.policy.local=true;
        let new_item=|k:&str,category:&str|Item::new(k.into(),category,"标题".into(),"通知".into(),t,Value::Null);
        s.record(new_item("message/1","messages"));s.record(new_item("message/1","messages"));
        s.record(new_item("reminder/local","reminders"));s.record(new_item("message/2","reminders"));
        s.policy.important=true;s.record(new_item("message/3","reminders"));
        assert_eq!(s.suppressed,1);assert!(s.finish_summary(t).is_none());
        let mut restored:Saved=serde_json::from_slice(&serde_json::to_vec(&s).unwrap()).unwrap();
        restored.policy.meeting=false;
        assert!(restored.finish_summary(t).unwrap().contains("1 条"));assert!(restored.finish_summary(t+1).is_none());
        assert_eq!(restored.items.iter().filter(|i|i.category=="summary").count(),1);
    }
    #[test]
    fn read_and_action_counts_remain_separate_and_terminal_actions_do_not_resurrect(){
        let mut store=Saved::default();let t=now();
        store.reconcile("friend/",vec![friend(t)],t);
        store.reconcile("friend/",vec![friend(t+1)],t+1);
        assert_eq!(store.counts(t),(1,1));
        for i in &mut store.items{i.read=true;}
        assert_eq!(store.counts(t),(0,1));
        store.items[0].status="accepted".into();
        store.reconcile("friend/",vec![friend(t+2)],t+2);
        assert_eq!(store.counts(t),(0,0));
        assert_eq!(store.items[0].status,"accepted");
        assert!(!authorize_item(&store.items[0]));
    }
    #[test]
    fn disappeared_invitations_remove_actions_and_expiry_is_enforced(){
        let mut store=Saved::default();let t=now();
        let group=Item::new(format!("group/{GROUP}"),"pending","周末画室".into(),"加入".into(),t,Value::Null).pending(Some(t+100));
        store.reconcile("friend/",vec![friend(t)],t);
        store.reconcile("group/",vec![group],t);
        assert_eq!(store.counts(t),(2,2));
        assert_eq!(store.counts(t+200),(1,1));
        store.reconcile("group/",vec![],t+200);
        assert_eq!(store.items[0].status,"expired");
        store.reconcile("friend/",vec![],t+200);
        assert_eq!(store.items[1].status,"handled");
        assert_eq!(store.counts(t+200),(0,0));
        assert!(directory_item(&json!({"id":INVITE,"status":"pending","direction":"outgoing"}),"friend",t).is_none());
    }
    #[test]
    fn desktop_switches_are_independent_preserve_history_and_have_legacy_defaults(){
        let defaults:Policy=serde_json::from_value(json!({"scheduled":true,"start":1300})).unwrap();
        for kind in [DesktopNotice::Private,DesktopNotice::Group,DesktopNotice::GameTurn,DesktopNotice::GameResult]{
            assert!(defaults.desktop.allows(kind));
        }
        let dir=tempfile::tempdir().unwrap();let root=Some(dir.path().to_path_buf());
        let first=Center::new(root.clone());
        first.change(ME,true,|state|{
            state.record(friend(now()));
            state.policy.desktop.set("private",false);state.policy.desktop.set("gameResult",false);
            assert!(!state.policy.desktop.set("someOtherSetting",false));
        }).unwrap();
        let reopened=Center::new(root);
        reopened.change(ME,false,|s|{
            assert!(!s.policy.desktop.allows(DesktopNotice::Private)&&!s.policy.desktop.allows(DesktopNotice::GameResult));
            assert!(s.policy.desktop.allows(DesktopNotice::Group)&&s.policy.desktop.allows(DesktopNotice::GameTurn));
            assert_eq!(s.counts(now()),(1,1));
        }).unwrap();
        reopened.change(OTHER,false,|s|{
            assert!(s.policy.desktop.allows(DesktopNotice::Private)&&s.policy.desktop.allows(DesktopNotice::GameResult));
            assert_eq!(s.counts(now()),(0,0));
        }).unwrap();
    }
    #[test]
    fn disk_reopen_keeps_mute_and_same_account_history_only(){
        let root=tempfile::tempdir().unwrap();
        let path=Some(root.path().into());
        let first=Center::new(path.clone());
        first.change(ME,true,|s|{s.game_muted=true;s.quiet_until=now()+60_000;s.quiet_targets.insert(OTHER.into());s.record(friend(now()));}).unwrap();
        let second=Center::new(path);
        assert!(second.change(ME,false,|s|s.game_muted&&s.quiet_until>now()&&s.quiet_targets.contains(OTHER)).unwrap());
        assert_eq!(second.change(ME,false,|s|s.counts(now())).unwrap(),(1,1));
        assert!(second.change(OTHER,false,|s|!s.game_muted&&s.quiet_until==0&&s.quiet_targets.is_empty()&&s.items.is_empty()).unwrap());
    }
}

#[cfg(test)]
mod release_notice_tests{
    use super::*;
    #[test]
    fn same_release_stays_deferred_even_when_full_a_new_release_only_adds_one_and_never_contains_sources(){
        let mut s=Saved::default();let now=now();
        assert!(s.release_checked("0.2.27",Some("0.2.28"),now));assert_eq!(s.counts(now),(1,1));
        assert!(s.later_update("update/0.2.28"));assert_eq!(s.counts(now),(0,0));
        for i in 0..MAX+2{s.record(Item::new(format!("fixture/{i}"),"messages","测试".into(),"".into(),now,Value::Null));}
        assert_eq!(s.items.len(),MAX);assert!(!s.release_checked("0.2.27",Some("0.2.28"),now+1));
        let old=s.items.iter().find(|i|i.category=="updates").unwrap();assert!(old.read&&old.status=="later");
        assert!(!s.release_checked("0.2.27",Some("https://example.invalid/file?secret=s"),now));
        assert!(s.release_checked("0.2.27",Some("0.2.29"),now+2));
        let updates=s.items.iter().filter(|i|i.category=="updates").collect::<Vec<_>>();assert_eq!(updates.len(),1);
        assert_eq!(updates[0].key,"update/0.2.29");assert!(updates[0].target.is_null()&&!updates[0].read);
        assert!(!serde_json::to_string(&updates[0]).unwrap().contains("http"));
        assert!(s.release_checked("0.2.27",None,now));assert!(s.items.iter().all(|i|i.category!="updates"));
    }
    #[test]
    fn installed_versions_clean_offline_newer_survives_and_two_accounts_do_not_share_rows(){
        let tmp=tempfile::tempdir().unwrap();
        let a="a".repeat(24);let b="b".repeat(24);let t=now();let store=Center::new(Some(tmp.path().into()));
        store.change(&a,true,|s|s.release_checked("0.2.27",Some("9.0.0"),t)).unwrap();
        store.change(&a,true,|s|s.later_update("update/9.0.0")).unwrap();drop(store);
        let store=Center::new(Some(tmp.path().into()));
        assert!(store.change(&b,false,|s|s.items.is_empty()).unwrap());
        store.change(&a,false,|s|{s.prune_installed("8.9.9");assert_eq!(s.items[0].status,"later");s.prune_installed("9.0.0");assert!(s.items.is_empty());}).unwrap();
    }
}


#[cfg(test)]
#[test]
fn desktop_pending_keys_merge_game_versions_and_exclude_friends_and_expired_items(){
    let t=now();
    let mut s=Saved::default();
    for key in ["game/gomoku/abc/1","game/gomoku/abc/2","game/draw/abc/2","friend/alice","friend/bob"]{
        s.record(Item::new(key.to_owned(),"test",String::new(),String::new(),t,Value::Null).pending(None));
    }
    s.record(Item::new("game/draw/expired/1".into(),"test",String::new(),String::new(),t,Value::Null).pending(Some(t)));
    let mut marked=Item::new("friend/alice".into(),"test",String::new(),String::new(),t,Value::Null).pending(None);
    marked.read=true;
    s.items.retain(|i|i.key!="friend/alice");
    s.record(marked);
    s.record(Item::new("reminder/today".into(),"reminders",String::new(),String::new(),t,Value::Null));
    s.record(Item::new("message/chat".into(),"messages",String::new(),String::new(),t,Value::Null));
    let counts=s.desktop_counts(t);
    assert_eq!(counts["reminderCount"],2);
    assert_eq!(counts["pending"],2);
    assert_eq!(counts["pendingOther"],0);
    assert_eq!(counts["pendingGameKeys"],json!(["draw/abc","gomoku/abc"]));
}


#[cfg(test)]
#[test]
fn consumed_round_only_retires_its_action_and_preserves_other_games(){
    let mut s=Saved::default();let t=now();
    for key in ["game/draw/group-round/7","game/gomoku/next-round/1","game/draw/group-round/9"] {
        s.record(Item::new(key.to_owned(),"games",String::new(),String::new(),t,Value::Null).pending(None));
    }
    assert!(s.consume_game("game/draw/group-round",8));
    let actions=s.desktop_rows(t);
    assert_eq!(actions.len(),2);
    assert_eq!(actions["game/draw/group-round"].key,"game/draw/group-round/9");
    assert_eq!(actions["game/gomoku/next-round"].key,"game/gomoku/next-round/1");
    assert!(s.consume_game("game/draw/group-round",9));
    assert_eq!(s.desktop_rows(t).len(),1);
}


#[cfg(test)]
#[test]
fn local_popups_are_history_only_from_the_start(){
    let mut s=Saved::default();let t=now();
    s.record_local("fixed/water/1","该喝水了",true);
    s.record_local("fixed/eyes/1","让眼睛休息一下",true);
    s.record_local("fixed/water/1","再次喝水",true);
    s.record_local("custom/walk/1","走路",false);
    assert_eq!(s.items.len(),3);
    assert_eq!(s.items[1].title,"再次喝水");
    assert!(s.items.iter().all(|i|i.read && i.status=="notice"));
    assert_eq!(s.counts(t),(0,0));
    assert!(s.desktop_rows(t).is_empty());
    s.record(Item::new("message/friend".into(),"reminders","好友提醒".into(),String::new(),t,Value::Null));
    assert_eq!(s.desktop_counts(t)["unread"],0);
}

#[cfg(test)]
#[test]
fn local_desktop_reminders_retire_only_occurrences_no_longer_actionable(){
    let mut s=Saved::default();let t=now();
    for key in ["reminder/fixed/water/1","reminder/fixed/water/2","game/draw/one/1"]{
        s.record(Item::new(key.into(),"test",String::new(),String::new(),t,Value::Null).pending(None));
    }
    let live=BTreeSet::from(["fixed/water/2".into()]);
    assert_eq!(s.desktop_rows(t).len(),3);
    assert!(s.reconcile_local(&live));
    assert!(!s.reconcile_local(&live));
    assert_eq!(s.desktop_rows(t).len(),2);
    assert!(s.reconcile_local(&BTreeSet::new()));
    assert_eq!(s.desktop_rows(t).len(),1);
}

#[cfg(test)]
#[test]
fn local_timer_occurrences_stay_in_history_but_never_count_for_the_pet_envelope(){
    let mut s=Saved::default(); let t=now();
    s.record(Item::new("reminder/fixed/water/1".into(),"reminders","喝水".into(),String::new(),t,Value::Null).pending(None));
    s.record(Item::new("reminder/custom/walk/1".into(),"reminders","走路".into(),String::new(),t,Value::Null).pending(None));
    assert_eq!(s.desktop_counts(t)["reminderCount"],0);
    assert_eq!(s.desktop_rows(t).len(),2);
    s.record(Item::new("message/one".into(),"messages","好友".into(),String::new(),t,Value::Null));
    let mut counts=s.desktop_counts(t);
    counts["unreadChats"]=json!(1);
    assert_eq!(counts["reminderCount"],0);
    assert_eq!(counts["unreadChats"],1);
    assert!(counts["soleReminder"].is_null());
    s.record(Item::new("game/draw/one/1".into(),"games","来猜画".into(),String::new(),t,Value::Null).pending(None));
    assert_eq!(s.desktop_counts(t)["reminderCount"],1);
    assert_eq!(s.desktop_counts(t)["soleReminder"],"game/draw/one/1");
    s.record(Item::new("friend/alice".into(),"pending","好友请求".into(),String::new(),t,Value::Null).pending(None));
    assert_eq!(s.desktop_counts(t)["reminderCount"],1);
}
