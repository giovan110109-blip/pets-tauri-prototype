use crate::{accounts::Accounts, chat::{avatars, conversation, group_id}, public_catalog::asset_id};
use reqwest::Method;
use serde_json::{json, Value};
use std::{collections::{BTreeMap, HashSet, VecDeque}, sync::Mutex, time::Duration};
use tauri::{AppHandle, Emitter, Manager};
const CHAT:&str="/api/pets/chat";
const SEEN:usize=1024;
const MAX_SAFE:u64=9_007_199_254_740_991;

#[derive(Default)]
struct Cursor{
    after:Option<u64>,
    seen:HashSet<String>,
    order:VecDeque<String>,
}
struct Page<'a>{
    received:&'a [Value],
    delta:&'a [Value],
    cursor:Option<u64>,
    reset:bool,
    more:bool,
}
fn rows(value:&Value, max:usize)->Option<&[Value]>{
    let rows=value.as_array()?;
    (rows.len()<=max && rows.iter().all(|row|row["id"].as_str().is_some_and(asset_id)&&
        (row["conversationId"].is_null()||row["conversationId"].as_str().is_some_and(conversation)))).then_some(rows)
}
impl Cursor{
    fn path(&self,multi:bool,groups:bool,sync:bool)->String{
        if !multi {return format!("{CHAT}/poll");}
        let mut path=format!("{CHAT}/poll?all=1");
        if groups {path.push_str("&groups=1");}
        if sync {
            path.push_str("&sync=1");
            if let Some(after)=self.after {path.push_str(&format!("&after={after}"));}
        }
        path
    }
    fn parse<'a>(&self,data:&'a Value,sync:bool)->Option<Page<'a>>{
        let received=rows(&data["messages"],120)?;
        data["unread"].as_bool()?;
        data["serverTime"].as_f64().filter(|time|time.is_finite())?;
        let mut page=Page{received,delta:&[],cursor:None,reset:false,more:data["more"]==true};
        if sync && !data["sync"].is_null() {
            let delta=&data["sync"];
            page.reset=delta["reset"].as_bool()?;
            page.more|=delta["more"].as_bool()?;
            let cursor=delta["cursor"].as_u64().filter(|cursor|*cursor<=MAX_SAFE)?;
            if !page.reset && self.after.is_some_and(|old|old>cursor){return None;}
            page.cursor=Some(cursor);
            page.delta=rows(&delta["messages"],30)?;
        }
        Some(page)
    }
    fn deliver(&mut self,page:&Page<'_>)->Vec<Value>{
        let mut fresh=Vec::new();
        for row in page.received.iter().chain(if page.reset { [].iter() } else { page.delta.iter() }) {
            let id=row["id"].as_str().expect("validated id");
            let recalled=format!("recall:{id}");
            if !row["recalledAt"].is_string()&&self.seen.contains(&recalled){continue;}
            let key=if row["recalledAt"].is_string(){recalled}else{id.into()};
            if self.seen.insert(key.clone()){
                self.order.push_back(key);
                fresh.push(row.clone());
                if self.order.len()>SEEN{
                    if let Some(id)=self.order.pop_front(){self.seen.remove(&id);}
                }
            }
        }
        fresh
    }
}
#[derive(Default)]
pub struct Snapshot {
    data: Mutex<Option<(String, Value, Value)>>,
    directory: Mutex<Option<(String, Value)>>,
    // A poll started before a read acknowledgement must publish before that read,
    // rather than restoring an unread count after it has been cleared.
    pub(crate) unread_gate: tokio::sync::Mutex<()>,
    read_refresh: tokio::sync::Notify,
    pub(crate) directory_dirty: std::sync::atomic::AtomicBool,
}
fn update_read(summaries: &mut Value, id: &str, read: &Value) -> Option<bool> {
    let unread = read["unread"].as_bool()?;
    let rows = summaries.as_array_mut()?;
    let row = rows.iter_mut().find(|row| row["conversationId"] == id)?;
    row["unread"] = json!(unread);
    for key in ["unreadCount", "mentionedUnread"] {
        if let Some(value) = read.get(key) {
            row[key] = value.clone();
        } else if !unread || key == "unreadCount" {
            if let Some(record) = row.as_object_mut() { record.remove(key); }
        }
    }
    if !unread || read["ordinaryUnreadCount"].as_u64().is_some(){
        row["ordinaryUnreadCount"]=json!(read["ordinaryUnreadCount"].as_u64().unwrap_or(0));
        row["unreadInteractionIds"]=read["unreadInteractionIds"].clone();
        row["latestOrdinaryUnread"]=read["latestOrdinaryUnread"].clone();
    }else{row.as_object_mut()?.remove("ordinaryUnreadCount");row.as_object_mut()?.remove("latestOrdinaryUnread");}
    Some(rows.iter().any(chat_unread))
}
fn chat_unread(row:&Value)->bool{
    row["ordinaryUnreadCount"].as_u64().map(|n|n>0)
        .unwrap_or_else(||row["unread"]==true||row["unreadCount"].as_u64().unwrap_or(0)>0)
}
// Older servers count game announcements as unread chat. Do not turn that number
// into a native badge unless the server actually distinguishes ordinary messages.
fn tray_chat_state(rows:&[Value])->Option<bool>{
    let mut known=true;
    for row in rows.iter().filter(|row|row["conversationId"].as_str().is_some_and(conversation)){
        match row["ordinaryUnreadCount"].as_u64(){
            Some(n) if n>0=>return Some(true),
            Some(_)=>{},
            None if !chat_unread(row)=>{},
            None=>known=false,
        }
    }
    known.then_some(false)
}
impl Snapshot{
    fn replace(&self,data:Option<(String,Value,Value)>){
        if let Ok(mut snapshot)=self.data.lock(){*snapshot=data;}
    }
    pub fn unread_summary(&self,token:&str)->(usize,bool){
        self.data.lock().ok().and_then(|lock|lock.as_ref().filter(|row|row.0==token)
            .and_then(|(_,summaries,_)|summaries.as_array())
            .map(|rows|{
                let exact=rows.iter().all(|r|r["ordinaryUnreadCount"].as_u64().is_some());
                let count=rows.iter().filter(|r|chat_unread(r)).filter_map(|r|r["conversationId"].as_str().filter(|id|conversation(id)))
                    .collect::<std::collections::BTreeSet<_>>().len();
                (count,exact)
            })).unwrap_or_default()
    }
    fn tray_unread(&self,token:&str)->Option<bool>{
        self.data.lock().ok()?.as_ref().filter(|row|row.0==token)
            .and_then(|(_,summaries,_)|summaries.as_array()).and_then(|rows|tray_chat_state(rows))
    }
    pub(crate) fn desk_unread(&self,token:&str)->Vec<Value>{
        let Ok(lock)=self.data.lock() else{return vec![]};
        let Some((_,summaries,previews))=lock.as_ref().filter(|row|row.0==token) else{return vec![]};
        let mut rows=Vec::new();
        let mut seen=std::collections::BTreeSet::new();
        for row in summaries.as_array().into_iter().flatten().filter(|r|chat_unread(r)){
            let Some(conv)=row["conversationId"].as_str().filter(|id|conversation(id)) else{continue};
            if !seen.insert(conv){continue;}
            let at=row["latestOrdinaryUnread"]["at"].as_str().or_else(||previews.as_array()?.iter()
                .find(|p|p["conversationId"]==conv&&p["sender"]=="admin"&&p["recalledAt"].is_null()&&p["gameNotice"]!=true)?["createdAt"].as_str());
            rows.push(json!({"conversation":conv,"group":group_id(conv).is_some(),"at":at,"latestId":row["latestOrdinaryUnread"]["id"],
                "interactionIds":row["unreadInteractionIds"],
                "count":row["ordinaryUnreadCount"].as_u64().or_else(||row["unreadCount"].as_u64()),
                "mentioned":row["mentionedUnread"]==true}));
        }
        rows.sort_by(|a,b|b["mentioned"].as_bool().cmp(&a["mentioned"].as_bool())
            .then_with(||b["at"].as_str().cmp(&a["at"].as_str())));
        rows
    }
    pub(crate) fn desk_unread_target(&self,token:&str,conv:&str)->Option<String>{
        self.desk_unread(token).iter().any(|r|r["conversation"]==conv).then(||format!("unread/{conv}"))
    }
    pub fn unread_target(&self,token:&str)->Option<String>{
        Some(format!("unread/{}",self.desk_unread(token).first()?["conversation"].as_str()?))
    }
    pub fn note_read(&self, app: &AppHandle, token: &str, id: Option<&str>, read: &Value) {
        if let Some(id) = id {
            if let Ok(mut snapshot) = self.data.lock() {
                if let Some((_, summaries, _)) = snapshot.as_mut().filter(|saved| saved.0 == token) {
                    if let Some(any) = update_read(summaries, id, read) { unread(app, any); }
                }
            }
        } else if let Some(unread_state) = read["unread"].as_bool() {
            unread(app, unread_state);
        }
        match self.tray_unread(token){
            Some(value)=>crate::desktop_menu::set_chat_tray_unread(app,value,Some(token)),
            None if id.is_none()&&read["unread"]==false=>crate::desktop_menu::set_chat_tray_unread(app,false,None),
            _=>{},
        }
        crate::notifications::changed(app);
        // Reconcile promptly even when push is disconnected and there is no cached summary.
        self.read_refresh.notify_one();
    }
    pub fn remember_directory(&self, token: &str, data: &Value) {
        if let Ok(mut directory) = self.directory.lock() {
            *directory = Some((token.to_owned(), data.clone()));
        }
    }
    pub fn cached_directory(&self, token: &str) -> Option<Value> {
        let mut cached = {
            let entry = self.directory.lock().ok()?;
            entry.as_ref().filter(|entry| entry.0 == token)?.1.clone()
        };
        self.apply(token, &mut cached);
        Some(cached)
    }
    pub fn invalidate_directory(&self,token:&str,key:&str){
        if let Ok(mut lock)=self.directory.lock(){
            if let Some((_,dir))=lock.as_mut().filter(|(t,_)|t==token){
                if let Some((kind,id))=key.split_once('/'){
                    let field=if kind=="friend"{"requests"}else{"groupInvitations"};
                    if let Some(rows)=dir[field].as_array_mut(){rows.retain(|r|r["id"]!=id);}
                }
            }
        }
        self.directory_dirty.store(true,std::sync::atomic::Ordering::Release);
        self.read_refresh.notify_one();
    }
    pub fn retain_directory(&self, token: Option<&str>) {
        if let Ok(mut directory) = self.directory.lock() {
            if directory.as_ref().is_some_and(|entry| Some(entry.0.as_str()) != token) {
                *directory = None;
            }
        }
    }
    pub fn apply(&self,token:&str,directory:&mut Value){
        if let Ok(snapshot)=self.data.lock(){
            if let Some((scope,conversations,previews))=snapshot.as_ref().filter(|saved|saved.0==token){
                let _=scope;
                directory["conversations"]=conversations.clone();
                if let Some(rows)=directory["previews"].as_array_mut(){
                    rows.extend(previews.as_array().into_iter().flatten().cloned());
                }
            }
        }
    }
}
fn current(accounts:&Accounts,owner:&str,token:&str)->bool{
    accounts.role_token(owner).as_deref()==Some(token)
}
fn unread(app:&AppHandle,value:bool){
    if let Some(pet)=app.get_webview_window("pet"){let _=pet.emit("prototype-chat-unread",value);}
}
fn acknowledged<'a>(page:&Page<'a>)->BTreeMap<&'a str,Vec<&'a str>>{
    let mut groups=BTreeMap::<_,Vec<_>>::new();
    for row in page.received{
        let ids=groups.entry(row["conversationId"].as_str().unwrap_or_default()).or_default();
        let id=row["id"].as_str().expect("validated id");
        if !ids.contains(&id){ids.push(id);}
    }
    groups
}
#[derive(Debug, PartialEq, Eq)]
enum PollOutcome { CaughtUp, More, RetryDelivery }
fn next_poll(outcome: PollOutcome, push_ready: bool, chat_open: bool) -> u64 {
    match outcome {
        PollOutcome::More => 1,
        PollOutcome::RetryDelivery => 3,
        PollOutcome::CaughtUp if push_ready => 60,
        PollOutcome::CaughtUp if chat_open => 8,
        PollOutcome::CaughtUp => 15,
    }
}
fn chat_in_foreground(app:&AppHandle)->bool{
    app.get_webview_window("chat").is_some_and(|w|w.is_visible().unwrap_or(false)&&!w.is_minimized().unwrap_or(true))
}
fn resume_poll(due:tokio::time::Instant,now:tokio::time::Instant,was_open:bool,open:bool)->tokio::time::Instant{
    if open&&!was_open {due.min(now)}else{due}
}
async fn poll(app:&AppHandle,accounts:&Accounts,owner:&str,token:&str, cursor:&mut Cursor,dir:&mut Option<Value>,effects:&mut crate::chat_effects::Effects,failed:bool)->Result<PollOutcome,()>{
    let mut legacy=false;
    let store=app.state::<Snapshot>();
    if store.directory_dirty.swap(false,std::sync::atomic::Ordering::AcqRel){*dir=None;}
    if dir.is_none(){
        match accounts.request(Method::GET,"/api/pets/friends?groups=1",Some(token),None,None).await{
            Ok(mut data)=>{
                if !current(accounts,owner,token)||!crate::chat::normalize_directory(accounts,owner,&mut data){return Err(());}
                app.state::<crate::chat::cache::Cache>().remember_directory(owner,&data);
                store.remember_directory(token,&data);
                crate::notifications::directory(app,owner,token,&data);
                *dir=Some(data);
            },
            Err(error) if matches!(error.status(),404|405)=>{ legacy=true; },
            Err(error)=>{if error.is_transport(){effects.game_disconnected();}return Err(())}
        }
    }
    if !current(accounts,owner,token){return Err(());}
    let flags=dir.as_ref();
    let sync=flags.is_some_and(|d|d["pushVersion"]==1);
    let groups=flags.is_some_and(|d|d["groups"].is_array());
    let mentions=flags.is_some_and(|d|d["mentionsVersion"]==1);
    let gate=store.unread_gate.lock().await;
    if !current(accounts,owner,token){return Err(());}
    let mut path=cursor.path(!legacy,groups,sync);
    if !legacy&&flags.is_some_and(|d|d["gamesVersion"]==1){path.push_str("&gameNotices=1&drawProgress=1");}
    let mut data=match accounts.request(Method::GET,&path,Some(token),None,None).await{
        Ok(data)=>data,
        Err(error)=>{
            if error.is_transport(){effects.game_disconnected();}
            if current(accounts,owner,token)&&matches!(error.status(),401|403){unread(app,false);crate::desktop_menu::set_chat_tray_unread(app,false,None);*dir=None;}
            return Err(())
        }
    };
    if !current(accounts,owner,token){return Err(());}
    avatars(accounts,&mut data);
    let page=cursor.parse(&data,sync).ok_or(())?;
    let rows=cursor.deliver(&page);

    if let Some(pet)=app.get_webview_window("pet"){
        if page.reset{clear_effects(app);}
        let effect_rows=rows.iter().filter(|r|r["recalledAt"].is_null()&&!crate::notifications::friend_muted(app,r)).cloned().collect::<Vec<_>>();
        let mut incoming=effects.collect_view(&data,&effect_rows,pet.is_visible().unwrap_or(false),&crate::game_room::foreground(app));
        if crate::notifications::suppress_quiet(app,owner){
            incoming.retain(|item|!matches!(item["kind"].as_str(),Some("text"|"heart"|"knock"|"interaction"|"reminder"|"football"|"confirmation")));
        }
        crate::bubble::ingest(app,token,&rows,&data,effects.floor(),effects.game_floor(),flags);
        if !incoming.is_empty(){let _=pet.emit("prototype-incoming",incoming);}
        for row in rows.iter().filter(|row|row["interaction"]=="football"&&row["sender"]=="pet"){
            if let Some(id)=row["footballReplyTo"].as_str().filter(|id|asset_id(id)){let _=pet.emit("prototype-football-replied",id);}
        }
    }
    if let Some(notices)=data.get("gameNotices"){crate::games::publish(app,owner,notices);}
    crate::visitor::signal(app,token,effects.floor(),page.reset||data["sync"]["social"]==true||rows.iter().any(|row|row["social"]=="visit"));
    let summary=data["conversations"].as_array().filter(|items|
        items.len()<=1000 && items.iter().all(|v|v["conversationId"].as_str().is_some_and(conversation)));
    let mut summary_changed=true;
    if let Some(summaries)=summary{
        let mut previews=BTreeMap::new();
        if let Ok(snapshot)=store.data.lock(){
            if let Some((_,previous,prior))=snapshot.as_ref().filter(|saved|saved.0==token && !page.reset){
                summary_changed=previous.as_array()!=Some(summaries);
                for row in prior.as_array().into_iter().flatten(){
                    if let Some(id)=row["conversationId"].as_str(){previews.insert(id.to_owned(),row.clone());}
                }
            }
        }
        for row in &rows {
            let Some(id)=row["conversationId"].as_str().filter(|id|summaries.iter().any(|v|v["conversationId"]==*id)) else{continue;};
            if previews.get(id).is_none_or(|prior|row["createdAt"].as_str()>=prior["createdAt"].as_str()){
                previews.insert(id.into(),row.clone());
            }
        }
        previews.retain(|id,_|summaries.iter().any(|v|v["conversationId"]==id.as_str()));
        store.replace(Some((token.into(),json!(summaries),json!(previews.into_values().collect::<Vec<_>>()))));
        let (count,exact)=store.unread_summary(token);
        unread(app,if exact{count>0}else{data["unread"]==true||count>0});
        if let Some(value)=store.tray_unread(token){crate::desktop_menu::set_chat_tray_unread(app,value,Some(token));}
    }else{
        unread(app,data["unread"]==true);
        if data["unread"]==false{crate::desktop_menu::set_chat_tray_unread(app,false,None);}
    }
    crate::notifications::incoming(app,owner,token,&data,&rows,summary_changed);
    if let Some(window)=app.get_webview_window("chat"){
        if page.reset{let _=window.emit("prototype-chat-reset",());}
        if page.reset||data["sync"]["social"]==true||rows.iter().any(|row|row["social"].is_string()){
            let _=window.emit("prototype-social-changed",());
        }
        if data["sync"]["directory"]==true{let _=window.emit("prototype-chat-directory",());}
        if !rows.is_empty(){let _=window.emit("prototype-chat-messages",&rows);}
        if let Some(progress)=data["drawProgress"].as_array(){
            let _=window.emit("prototype-draw-progress",progress);
        }
        if let Some(summaries)=summary{
            let _=window.emit("prototype-chat-conversations",json!([summaries,data["incomingRequests"]]));
        }
        if let Some(items)=rows_for_confirmations(&data){let _=window.emit("prototype-chat-confirmations",items);}
    }
    drop(gate);
    if page.reset || data["sync"]["social"]==true || failed || rows.iter().any(|r|r["social"]=="photo"){
        crate::notifications::refresh_photos(app,owner,token);
    }
    // Paint the notification and update the open chat before persisting the cache.
    app.state::<crate::chat::cache::Cache>().remember_live(owner,&rows);
    let refresh_directory=data["sync"]["directory"]==true;
    if refresh_directory||failed{*dir=None;}
    for (conv,ids) in acknowledged(&page){
        if !current(accounts,owner,token){return Err(());}
        let mut body=json!({"received":ids});
        if !conv.is_empty(){body["conversationId"]=json!(conv);}
        if mentions&&group_id(conv).is_some(){body["includeMentions"]=json!(true);}
        match accounts.request(Method::POST,&format!("{CHAT}/ack"),Some(token),Some(body),None).await{
            Ok(_)=>{},
            Err(error) if group_id(conv).is_some()&&error.status()==404=>{*dir=None;},
            Err(_)=>{
                // The payload already arrived and is deduplicated locally. A
                // failed delivery ACK must not cancel any animation it queued.
                return if current(accounts,owner,token){Ok(PollOutcome::RetryDelivery)}else{Err(())};
            },
        }
    }
    if !current(accounts,owner,token){return Err(());}
    if page.cursor.is_some(){cursor.after=page.cursor;}
    Ok(if page.more||refresh_directory{PollOutcome::More}else{PollOutcome::CaughtUp})
}
fn rows_for_confirmations(data:&Value)->Option<&[Value]>{
    rows(&data["recentConfirmations"],60)
}
fn clear_effects(app:&AppHandle){
    crate::bubble::clear_chat(app);
    crate::visitor::recover(app);
    if let Some(pet)=app.get_webview_window("pet"){let _=pet.emit("prototype-effects-clear",());}
}
fn push_pull_due(now: tokio::time::Instant, previous: Option<tokio::time::Instant>) -> tokio::time::Instant {
    previous.map_or(now, |previous| now.max(previous + Duration::from_secs(1)))
}
pub async fn run(app:AppHandle){
    use crate::chat_push::{self,Signal};
    use futures_util::future::{select, Either};
    use tokio::sync::watch;
    let mut push:Option<(tauri::async_runtime::JoinHandle<()>,watch::Receiver<Signal>)>=None;
    let mut observed=Signal::default();
    let mut last_cycle=std::time::SystemTime::now();
    let accounts=app.state::<Accounts>();
    let store=app.state::<Snapshot>();
    let mut prior=None;
    let mut cursor=Cursor::default();
    let mut directory=None;
    let mut effects=crate::chat_effects::Effects::default();
    let mut failures=0_u32;
    let mut due=tokio::time::Instant::now();
    let mut last_pull=None;
    let mut was_open=false;
    loop{
        let now=std::time::SystemTime::now();
        if now.duration_since(last_cycle).is_ok_and(|duration|duration>Duration::from_secs(20)){
            effects.recover();
            clear_effects(&app);
            if let Some((job,_))=push.take(){job.abort();}
            observed=Signal::default();
            due=tokio::time::Instant::now();
        }
        last_cycle=now;
        let chat_open=chat_in_foreground(&app);
        due=resume_poll(due,tokio::time::Instant::now(),was_open,chat_open);
        was_open=chat_open;
        let auth=accounts.role_identity().and_then(|(owner,_)| accounts.role_token(&owner).map(|token|(owner,token)));
        if prior!=auth{
            if let Some((job,_))=push.take(){job.abort();}
            observed=Signal::default();
            unread(&app,false);
            crate::desktop_menu::set_chat_tray_unread(&app,false,None);
            crate::settings_hub::account_changed(&app);
            if prior.is_some(){crate::notifications::close(&app);}
            crate::notifications::changed(&app);
            crate::games::clear(&app);
            store.replace(None);
            store.retain_directory(auth.as_ref().map(|(_, token)| token.as_str()));
            if prior.is_some(){crate::bubble::clear(&app);}
            prior=auth;
            effects=crate::chat_effects::Effects::default();
            effects.recover();
            clear_effects(&app);
            cursor=Cursor::default();
            directory=None;
            failures=0;
            last_pull=None;
            due=tokio::time::Instant::now();
        }
        if let Some((owner,token))=&prior{
            crate::notifications::pulse(&app,owner,token);
            if let Some((_,receiver))=&mut push{
                if receiver.has_changed().unwrap_or(false){
                    let signal=*receiver.borrow_and_update();
                    if signal.needs_pull(observed,cursor.after){
                        // The first push after idle pulls immediately. Only bursts are coalesced.
                        due=due.min(push_pull_due(tokio::time::Instant::now(),last_pull));
                    }
                    observed=signal;
                }
            }
            if tokio::time::Instant::now()>=due {
                last_pull=Some(tokio::time::Instant::now());
                let seconds=match poll(&app,&accounts,owner,token,&mut cursor,&mut directory,&mut effects,failures>0).await{
                    Ok(outcome)=>{
                        crate::settings_hub::observed(&app,owner,token,true);
                        failures=0;
                        let advertised=directory.as_ref().map(|data|data["pushVersion"]==1);
                        if advertised==Some(false){
                            if let Some((job,_))=push.take(){job.abort();}
                            observed=Signal::default();
                        }
                        if advertised==Some(true)&&push.is_none(){
                            if let Some(url)=chat_push::endpoint(accounts.public_http().1){
                                let (sender,receiver)=watch::channel(Signal::default());
                                push=Some((tauri::async_runtime::spawn(chat_push::run(url,token.clone(),sender)),receiver));
                            }
                        }
                        next_poll(outcome, push.as_ref().is_some_and(|(_,receiver)|receiver.borrow().ready),
                            chat_open)
                    },
                    Err(())=>{
                        crate::settings_hub::observed(&app,owner,token,false);
                        // Transport outages mark game alerts for silent catch-up;
                        // normal message delivery, HTTP errors and ACK retries remain independent.
                        if directory.is_none(){
                            if let Some((job,_))=push.take(){job.abort();}
                            observed=Signal::default();
                        }
                        failures=(failures+1).min(4);3*2_u64.pow(failures-1)
                    }
                };
                due=tokio::time::Instant::now()+Duration::from_secs(seconds);
            }
        }
        // Keep the account-change check bounded without waiting for the next network poll.
        let account_check = tokio::time::Instant::now() + Duration::from_secs(1);
        let tick = tokio::time::sleep_until(if prior.is_some(){due.min(account_check)}else{account_check});
        let wake = select(Box::pin(tick), Box::pin(store.read_refresh.notified()));
        if let Some((_, receiver)) = &mut push {
            let signaled = match select(Box::pin(wake), Box::pin(receiver.changed())).await {
                Either::Left((Either::Right(_), _)) => { due=due.min(tokio::time::Instant::now()); false },
                Either::Right((Ok(()), _)) => true,
                _ => false,
            };
            if signaled { receiver.mark_changed(); }
        } else if matches!(wake.await, Either::Right(_)) {
            due=due.min(tokio::time::Instant::now());
        }
    }
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn recalled_version_is_delivered_once_and_an_old_message_never_reappears(){
        let id="aaaaaaaaaaaaaaaaaaaaaaaa";
        let mut cursor=Cursor::default();
        let original=json!([{"id":id,"text":"old"}]);
        let recalled=json!([{"id":id,"text":"消息已撤回","recalledAt":"2026-01-01T00:00:01Z"}]);
        let page=|rows|Page{received:rows,delta:&[],cursor:None,reset:false,more:false};
        assert_eq!(cursor.deliver(&page(original.as_array().unwrap())).len(),1);
        assert_eq!(cursor.deliver(&page(recalled.as_array().unwrap())).len(),1);
        assert!(cursor.deliver(&page(recalled.as_array().unwrap())).is_empty());
        assert!(cursor.deliver(&page(original.as_array().unwrap())).is_empty());
    }
    #[test]
    fn foreground_return_brings_forward_an_overdue_fallback_without_repeated_polling() {
        let now=tokio::time::Instant::now();
        let future=now+Duration::from_secs(15);
        assert_eq!(resume_poll(future,now,false,true),now);
        assert_eq!(resume_poll(future,now,true,true),future);
        assert_eq!(resume_poll(future,now,true,false),future);
        assert_eq!(resume_poll(future,now,false,false),future);
    }
    #[test]
    fn tray_only_accepts_ordinary_unread_and_legacy_uncertainty_preserves_state(){
        let group="pet-group:aaaaaaaaaaaaaaaaaaaaaaaa";
        let direct="pet-friends:aaaaaaaaaaaaaaaaaaaaaaaa:bbbbbbbbbbbbbbbbbbbbbbbb";
        let ordinary=|id,n|json!({"conversationId":id,"unread":true,"unreadCount":3,"ordinaryUnreadCount":n});
        let legacy=json!({"conversationId":direct,"unread":true,"unreadCount":1});
        assert_eq!(tray_chat_state(&[ordinary(group,0),ordinary(direct,0)]),Some(false));
        assert_eq!(tray_chat_state(&[ordinary(group,1),ordinary(direct,0)]),Some(true));
        assert_eq!(tray_chat_state(&[ordinary(group,0),ordinary(direct,1)]),Some(true));
        assert_eq!(tray_chat_state(&[ordinary(group,0),legacy.clone()]),None);
        assert_eq!(tray_chat_state(&[ordinary(group,1),legacy]),Some(true));
        let store=Snapshot::default();
        store.replace(Some(("session".into(),json!([ordinary(group,1)]),json!([]))));
        assert_eq!(store.tray_unread("another-session"),None);
        assert_eq!(store.tray_unread("session"),Some(true));
    }
    #[test]
    fn inbox_prioritizes_mentions_then_recent_messages_and_deduplicates(){
        let s=Snapshot::default();
        let a="pet-group:aaaaaaaaaaaaaaaaaaaaaaaa";
        let b="pet-group:bbbbbbbbbbbbbbbbbbbbbbbb";
        let c="pet-group:cccccccccccccccccccccccc";
        let row=|id,at,mention|json!({"conversationId":id,"ordinaryUnreadCount":4,
            "latestOrdinaryUnread":{"at":at},"mentionedUnread":mention});
        s.replace(Some(("own".into(),json!([row(a,"2",false),row(b,"1",true),row(c,"3",false),row(b,"1",true)]),json!([]))));
        let inbox=s.desk_unread("own");
        assert_eq!(inbox.iter().map(|i|i["conversation"].as_str().unwrap()).collect::<Vec<_>>(),vec![b,c,a]);
        assert_eq!(inbox[0]["count"],4);
        assert_eq!(s.unread_target("own"),Some(format!("unread/{b}")));
    }
    #[test]
    fn unread_target_is_current_account_only_and_prefers_latest_unread_peer_message(){
        let store=Snapshot::default();
        let a="pet-group:aaaaaaaaaaaaaaaaaaaaaaaa";
        let b="pet-group:bbbbbbbbbbbbbbbbbbbbbbbb";
        let m="111111111111111111111111";
        store.replace(Some(("own".into(),json!([{"conversationId":a,"unread":false},{"conversationId":b,"unread":true}]),
            json!([{"id":m,"sender":"admin","conversationId":a,"createdAt":"3"},{"id":m,"sender":"admin","conversationId":b,"createdAt":"1"}]))));
        assert_eq!(store.unread_target("other"),None);
        assert_eq!(store.unread_target("own"),Some(format!("unread/{b}")));
    }
    #[test]
    fn gameplay_history_does_not_count_or_preempt_a_real_unread_message(){
        let s=Snapshot::default();
        let game="pet-group:bbbbbbbbbbbbbbbbbbbbbbbb";
        let peer="pet-friends:aaaaaaaaaaaaaaaaaaaaaaaa:bbbbbbbbbbbbbbbbbbbbbbbb";
        let gm="111111111111111111111111";let chat="222222222222222222222222";
        s.replace(Some(("own".into(),json!([{"conversationId":game,"unread":true,"ordinaryUnreadCount":0},
            {"conversationId":peer,"unread":true,"ordinaryUnreadCount":1,"latestOrdinaryUnread":{"id":chat,"at":"1"}}]),
            json!([{"id":gm,"sender":"admin","conversationId":game,"gameNotice":true,"createdAt":"3"},
                {"id":gm,"sender":"admin","conversationId":peer,"gameNotice":true,"createdAt":"4"}]))));
        assert_eq!(s.unread_summary("own"),(1,true));
        assert_eq!(s.unread_summary("other"),(0,false));
        assert_eq!(s.unread_target("own"),Some(format!("unread/{peer}")));
        assert_eq!(s.desk_unread("own")[0]["conversation"],peer);
        assert!(s.desk_unread("other").is_empty());
        assert_eq!(s.desk_unread_target("own",game),None);
        assert_eq!(s.desk_unread_target("other",peer),None);
        assert_eq!(s.desk_unread_target("own",peer),Some(format!("unread/{peer}")));
    }
    #[test]
    fn push_pulls_immediately_after_idle_and_only_coalesces_a_burst() {
        let now=tokio::time::Instant::now();
        assert_eq!(push_pull_due(now,None),now);
        assert_eq!(push_pull_due(now,Some(now-Duration::from_secs(10))),now);
        assert_eq!(push_pull_due(now,Some(now-Duration::from_millis(200))),now+Duration::from_millis(800));
    }

    #[test]
    fn failed_delivery_ack_uses_short_retry_even_with_working_push() {
        assert_eq!(next_poll(PollOutcome::RetryDelivery,true,false),3);
        assert_eq!(next_poll(PollOutcome::CaughtUp,false,false),15);
        assert_eq!(next_poll(PollOutcome::CaughtUp,true,false),60);
    }

    #[test]
    fn reading_one_conversation_does_not_clear_other_badges() {
        let mut summaries = json!([
            {"conversationId":"first","unread":true,"unreadCount":2,"mentionedUnread":true,"latestSeq":9},
            {"conversationId":"second","unread":true,"unreadCount":1},
        ]);
        assert_eq!(update_read(&mut summaries,"first",&json!({"unread":false,"unreadCount":0,"mentionedUnread":false})),Some(true));
        assert_eq!(summaries[0]["latestSeq"],9);
        assert_eq!(summaries[0]["mentionedUnread"],false);
        assert_eq!(summaries[1]["unreadCount"],1);
        assert_eq!(update_read(&mut summaries,"second",&json!({"unread":false})),Some(false));
        assert!(summaries[1].get("unreadCount").is_none());
        assert_eq!(update_read(&mut summaries,"unknown",&json!({"unread":false})),None);
    }

    #[test]
    fn cached_directory_is_scoped_to_the_active_session_and_can_be_cleared() {
        let store = Snapshot::default();
        let value = json!({"friendships":[{"peer":{"nickname":"缓存好友"}}],"requests":[],"previews":[]});
        store.remember_directory("owner-token",&value);
        assert_eq!(store.cached_directory("owner-token"),Some(value.clone()));
        assert_eq!(store.cached_directory("new-token"),None);
        store.replace(Some(("owner-token".into(),json!([{"conversationId":"first","unreadCount":0}]),json!([]))));
        assert_eq!(store.cached_directory("owner-token").unwrap()["conversations"][0]["unreadCount"],0);
        store.retain_directory(Some("owner-token"));
        assert!(store.cached_directory("owner-token").is_some());
        store.retain_directory(None);
        assert!(store.cached_directory("owner-token").is_none());
    }

    fn row(id:&str)->Value{json!({"id":id,"conversationId":"pet-group:0123456789abcdef01234567"})}
    #[test]
    fn sync_merges_and_acknowledges_only_delivery_rows(){
        let mut cursor=Cursor::default();
        let body=json!({"unread":true,"serverTime":123,"messages":[row("000000000000000000000001")],
            "sync":{"cursor":7,"reset":false,"more":true,"messages":[row("000000000000000000000001"),row("000000000000000000000002")]}});
        let page=cursor.parse(&body,true).unwrap();
        assert!(page.more);
        assert_eq!(cursor.deliver(&page).len(),2);
        assert_eq!(acknowledged(&page).into_values().next().unwrap(),["000000000000000000000001"]);
        assert!(cursor.deliver(&page).is_empty());
        cursor.after=page.cursor;
        assert!(cursor.path(true,true,true).ends_with("sync=1&after=7"));
        assert_eq!(cursor.path(false,false,false),"/api/pets/chat/poll");
    }
    #[test]
    fn cursor_rejects_backwards_unless_reset_and_skips_reset_history(){
        let mut cursor=Cursor{after:Some(99),..Cursor::default()};
        let mut body=json!({"unread":false,"serverTime":123,"messages":[],
            "sync":{"cursor":12,"reset":false,"more":false,"messages":[row("000000000000000000000001")]}});
        assert!(cursor.parse(&body,true).is_none());
        body["sync"]["reset"]=json!(true);
        let page=cursor.parse(&body,true).unwrap();
        assert!(cursor.deliver(&page).is_empty());
        body["sync"]["cursor"]=json!(MAX_SAFE+1);
        assert!(cursor.parse(&body,true).is_none());
    }
}
