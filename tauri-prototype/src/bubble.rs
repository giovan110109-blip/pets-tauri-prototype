use crate::{accounts::Accounts,action_assets,chat, public_catalog::asset_id, roles::Roles};
use chrono::DateTime;
use serde_json::{json,Value};
use std::{collections::{HashSet,VecDeque},sync::Mutex,time::{Duration,Instant}};
use tauri::{AppHandle,Emitter,Manager,PhysicalPosition,PhysicalSize,WebviewUrl,WebviewWindow,WebviewWindowBuilder};
use tokio::sync::Notify;

#[derive(Clone)]
struct Notice{
    game:Option<Value>,due:Option<Instant>,
    id:String,conversation:Option<String>,title:String,body:String,motion:Option<String>,reference:Option<Value>,
    expires:Instant,local:bool,time:Option<String>,local_action:Option<crate::timers::LocalAction>,kind:&'static str,
}
const MOTIONS:&[&str]=&["wave","water","stretch","look-away","lunch","end-of-day","lookAround"];
fn clean(value:&Value,max:usize)->String{
    value.as_str().unwrap_or("").trim().chars().filter(|ch|!ch.is_control()||*ch=='\n').take(max).collect()
}
fn read(row:&Value,server:i64,floor:Option<i64>,now:Instant)->Option<Notice>{
    if row["sender"]!="admin"||!row["confirmedAt"].is_null()||!row["social"].is_null(){return None;}
    let knock=row["kind"]=="text"&&row["interaction"]=="knock";
    if !knock&&row["kind"]!="reminder"{return None;}
    let id=row["id"].as_str().filter(|id|asset_id(id))?;
    let conversation=row["conversationId"].as_str();
    if conversation.is_some_and(|conv|!chat::conversation(conv)||chat::group_id(conv).is_some()){return None;}
    let stamp=DateTime::parse_from_rfc3339(row["createdAt"].as_str()?).ok()?.timestamp_millis();
    let age=server.saturating_sub(stamp);
    if !(-6_000..120_000).contains(&age)||floor.is_some_and(|limit|stamp<=limit){return None;}
    let mut title=clean(&row["senderName"],32);
    if title.is_empty(){title="对方".into();}
    let text=clean(&row["text"],150);
    let preset=row["preset"].as_str().and_then(crate::quick_settings::preset_text);
    let body=if knock{format!("{title} 敲敲你")}else if let Some(text)=&preset{
        format!("{title} 提醒你{text}")
    }else if !text.is_empty(){format!("{title} 提醒你：{text}")}else{return None;};
    let has_ref=!knock&&preset.is_none()&&!row["reminderId"].is_null();
    let reference=has_ref.then(||row["reminderAction"].clone()).filter(|reference|reference.is_object());
    let motion=if knock||row["gameNotice"]==true{None} else if has_ref{None}else{
        Some(row["preset"].as_str().filter(|p|preset.is_some()&&MOTIONS.contains(p)).unwrap_or("wave").into())
    };
    Some(Notice{due:None,game:None,id:id.into(),conversation:if knock{None}else{conversation.map(str::to_owned)},title,body,motion,reference,
        expires:now+Duration::from_millis((120_000-age.max(0)) as u64),local:false,time:None,local_action:None,
        kind:if row["gameNotice"]==true{"game"}else{"friend"}})
}
#[derive(Clone)]
struct Active{key:u64,notice:Notice,end:Instant,confirming:bool}
#[derive(Default)]
struct State{token:Option<String>,pending:VecDeque<Notice>,seen:HashSet<String>,order:VecDeque<String>,active:Option<Active>,serial:u64}
#[derive(Default)]
pub struct Bubbles{state:Mutex<State>,wake:Notify}
impl Bubbles{
    fn clear(&self){
        let mut state=self.state.lock().unwrap();
        state.pending.clear();
        state.active=None;
        self.wake.notify_one();
    }
    fn ingest(&self,token:&str, rows:&[Value],data:&Value,floor:Option<i64>){
        let Some(server)=data["serverTime"].as_i64()else{return;};
        let mut state=self.state.lock().unwrap();
        if state.token.as_deref()!=Some(token){
            let serial=state.serial;
            *state=State{token:Some(token.into()),serial,..State::default()};
        }
        for row in data["recentConfirmations"].as_array().into_iter().flatten().take(60){
            if row["sender"]!="admin"||row["kind"]!="reminder"||row["confirmedAt"].as_str().is_none(){continue;}
            let matches=|item:&Notice|row["id"]==item.id&&row["conversationId"].as_str()==item.conversation.as_deref()&&item.conversation.is_some();
            state.pending.retain(|item|!matches(item));
            if state.active.as_ref().is_some_and(|active|matches(&active.notice)){state.active=None;}
        }
        let now=Instant::now();
        for row in rows.iter().chain(["recentReminders","recentKnocks"].into_iter()
            .flat_map(|k|data[k].as_array().into_iter().flatten().take(60))){
            let Some(item)=read(row,server,floor,now)else{continue;};
            if item.kind=="game"{continue;}
            if !state.seen.insert(item.id.clone()){continue;}
            state.order.push_back(item.id.clone());
            if state.order.len()>1024{if let Some(id)=state.order.pop_front(){state.seen.remove(&id);}}
            if state.pending.len()<60{state.pending.push_back(item);}
        }
        drop(state);
        self.wake.notify_one();
    }
}
pub fn clear(app:&AppHandle){
    app.state::<Bubbles>().clear();
    if let Some(window)=app.get_webview_window("bubble"){let _=window.hide();}
}
pub fn clear_chat(app:&AppHandle){
    let store=app.state::<Bubbles>();
    let mut state=store.state.lock().unwrap();
    state.pending.retain(|item|item.local);
    if state.active.as_ref().is_some_and(|active|!active.notice.local){state.active=None;}
    store.wake.notify_one();
}
pub fn clear_pending_local(app:&AppHandle){
    let store=app.state::<Bubbles>();
    store.state.lock().unwrap().pending.retain(|item|!item.local);
}
pub fn local(app:&AppHandle,token:&str,id:String,title:String,body:String,time:String,motion:Option<String>,
    local_action:Option<crate::timers::LocalAction>,expires:Duration){
    let store=app.state::<Bubbles>();
    let mut state=store.state.lock().unwrap();
    if state.token.as_deref()!=Some(token){
        let serial=state.serial;
        *state=State{token:Some(token.into()),serial,..State::default()};
    }
    if state.pending.len()<60{
        let kind=if id.starts_with("context/"){"daily"}else{"scheduled"};
        state.pending.push_back(Notice{due:None,game:None,id,title,body,motion,conversation:None,reference:None,
            expires:Instant::now()+expires,local:true,time:Some(time),local_action,kind});
    }
    store.wake.notify_one();
}
pub fn ingest(app:&AppHandle,token:&str,rows:&[Value],data:&Value,floor:Option<i64>,directory:Option<&Value>){
    let store=app.state::<Bubbles>();
    store.ingest(token,rows,data,floor);
    let foreground=crate::game_room::foreground(app);
    let muted=app.state::<crate::game_room::Room>().muted.load(std::sync::atomic::Ordering::Relaxed);
    let players=if data["gameNotices"].as_array().is_some_and(|v|!v.is_empty()){
        directory.map(crate::game_room::targets).unwrap_or_default()
    }else{Vec::new()};
    let mut state=store.state.lock().unwrap();
    if state.token.as_deref()!=Some(token){return;}
    if data["gameNotices"].is_array(){sync_games(&mut state,data,floor,&players,&foreground,muted);}
    game_results(&mut state,rows,data,floor,&foreground,muted);
    store.wake.notify_one();
}
fn game_results(state:&mut State,rows:&[Value],data:&Value,floor:Option<i64>,foreground:&Value,muted:bool){
    let Some(server)=data["serverTime"].as_i64()else{return;};
    let progress=data["drawProgress"].as_array().into_iter().flatten().take(20).map(|row|(row,true));
    let received=rows.iter().chain(data["recentReminders"].as_array().into_iter().flatten().take(60))
        .filter(|row|row["gameResult"]==true&&matches!(row["gameKind"].as_str(),Some("gomoku"|"draw"))&&row["sender"]=="admin").map(|row|(row,false));
    let mut results:Vec<_>=progress.chain(received).collect();
    results.sort_by_key(|(row,_)|(row["createdAt"].as_str(),row["id"].as_str()));
    for (row,live) in results{
        let chess=row["gameKind"]=="gomoku";
        let Some(game)=row["gameId"].as_str().filter(|id|crate::games::game_id(id))else{continue;};
        let Some(conv)=row["conversationId"].as_str().filter(|id|chat::conversation(id))else{continue;};
        let Some(message)=row["id"].as_str().filter(|id|asset_id(id))else{continue;};
        let id=format!("result/{game}/{message}/{}",row["version"].as_u64().unwrap_or(0));
        if !state.seen.insert(id.clone()){continue;}
        state.order.push_back(id.clone());
        if state.order.len()>1024{if let Some(old)=state.order.pop_front(){state.seen.remove(&old);}}
        let Some(stamp)=row["createdAt"].as_str().and_then(|s|DateTime::parse_from_rfc3339(s).ok()) else{continue;};
        let age=server.saturating_sub(stamp.timestamp_millis());
        if !(-6000..120000).contains(&age)||floor.is_some_and(|t|stamp.timestamp_millis()<=t){continue;}
        let prefix=format!("result/{game}/");
        state.pending.retain(|n|!n.id.starts_with(&prefix));
        if state.active.as_ref().is_some_and(|a|a.notice.id.starts_with(&prefix)){state.active=None;}
        let group=chat::group_id(conv).is_some();
        let visible=foreground["kind"]==if chess{"gomoku"}else{"draw"} && (foreground["groupId"]==conv ||
            (!group && foreground["peerId"]==row["senderId"] && row["senderId"].is_string()));
        if muted || visible || state.pending.len()>=60{continue;}
        let name=clean(&row["senderName"],32);
        let label=if chess{"五子棋"}else{"你画我猜"};
        let title=match row["gameOutcome"].as_str(){
            Some("sender")=>format!("{label} · {name}赢了"),
            Some("peer")=>format!("{label} · 你赢了"),
            Some("tie")=>format!("{label} · 平局"),
            Some("group") if row["gameLeader"].is_string()=>format!("{} 最先猜对",clean(&row["gameLeader"],24)),
            _ if live=>"你画我猜 · 群进度".into(),
            _ if group=>"你画我猜 · 群结果".into(),
            _=>format!("{label} · {name}"),
        };
        state.pending.push_back(Notice{due:None,game:None,id,title,body:clean(&row["text"],150),kind:"game",
            conversation:None,motion:None,reference:None,local:false,time:None,local_action:None,
            expires:Instant::now()+Duration::from_millis((120000-age.max(0))as u64)});
    }
}
fn sync_games(state:&mut State,data:&Value,floor:Option<i64>,players:&[Value],foreground:&Value,muted:bool){
    let Some(server)=data["serverTime"].as_i64() else{return;};
    let mut valid=HashSet::new();
    for mut row in crate::games::clean(&data["gameNotices"]){
        let draw=row["kind"]=="draw";
        let invite=row["event"]=="invite" || (!draw && row["version"]==1);
        let id=format!("game/{}/{}",row["gameId"],if draw{0}else{row["version"].as_u64().unwrap_or(0)});
        let suppressed=muted || (foreground["kind"]==row["kind"] && crate::game_room::same(foreground,&row));
        if !suppressed{valid.insert(id.clone());}
        if !state.seen.insert(id.clone()){continue;}
        state.order.push_back(id.clone());
        if state.order.len()>1024{if let Some(old)=state.order.pop_front(){state.seen.remove(&old);}}
        if suppressed || state.pending.len()>=60{continue;}
        let Some(raw)=data["gameNotices"].as_array().and_then(|items|items.iter().find(|n|n["gameId"]==row["gameId"])) else{continue;};
        let Some(stamp)=raw["updatedAt"].as_str().and_then(|s|DateTime::parse_from_rfc3339(s).ok()) else{continue;};
        let age=server.saturating_sub(stamp.timestamp_millis());
        if !(-6000..120000).contains(&age)||floor.is_some_and(|t|stamp.timestamp_millis()<=t){continue;}
        let name=players.iter().find(|p|crate::game_room::same(p,&row)).and_then(|p|p["label"].as_str()).unwrap_or(if row["groupId"].is_string(){"群聊"}else{"好友"});
        row["label"]=json!(name);
        let (title,body)=if draw{("你画我猜",format!("{name} 有一张画等你猜"))}
            else if invite{("五子棋邀请",format!("{name} 邀请你下五子棋"))}
            else{("轮到你了",format!("{name} 已落子，轮到你了"))};
        state.pending.push_back(Notice{due:None,id,game:Some(row),title:title.into(),body,kind:"game",conversation:None,
            motion:None,reference:None,local:false,time:None,local_action:None,
            expires:Instant::now()+Duration::from_millis((120000-age.max(0))as u64)});
    }
    let keep=|n:&Notice|n.kind!="game"||(!muted&&(n.game.is_none()||valid.contains(&n.id)));
    state.pending.retain(keep);
    if state.active.as_ref().is_some_and(|a|!keep(&a.notice)){state.active=None;}
}
fn place(bubble:&WebviewWindow, pet:&WebviewWindow,height:Option<u32>)->tauri::Result<()>{
    let Some(monitor)=pet.current_monitor()? else{return Ok(());};
    let scale=monitor.scale_factor();
    let area=monitor.work_area();
    let pos=pet.outer_position()?;
    let size=pet.outer_size()?;
    let old=bubble.outer_size()?;
    let custom = crate::desktop_appearance::preferred_popup_size(bubble);
    let w=((custom.map_or(290.,|size|size.0)*scale).round() as u32).min(area.size.width);
    let h=custom.map(|size|(size.1*scale).round() as u32)
        .or_else(||height.map(|css|(css.clamp(72,270) as f64*scale).round() as u32))
        .unwrap_or(old.height).min(area.size.height);
    let above=pos.y-h as i32-4;
    let x=(pos.x+size.width as i32/2-w as i32/2).clamp(area.position.x,area.position.x+(area.size.width-w) as i32);
    let y=(if above>=area.position.y{above}else{pos.y+size.height as i32+4})
        .clamp(area.position.y,area.position.y+(area.size.height-h) as i32);
    bubble.set_size(PhysicalSize::new(w,h))?;
    bubble.set_position(PhysicalPosition::new(x,y))
}
fn build(app:&AppHandle)->tauri::Result<WebviewWindow>{
    let window = WebviewWindowBuilder::new(app,"bubble",WebviewUrl::App("ui/bubble.html".into()))
        .title("醒酒器 · 桌宠提醒").inner_size(290.,104.).decorations(false).transparent(true).shadow(false)
        .skip_taskbar(true).resizable(false).visible(false).focused(false).always_on_top(true)
        .visible_on_all_workspaces(true)
        .on_navigation(|url|matches!((url.scheme(),url.host_str()),
            ("tauri",Some("localhost"))|("http"|"https",Some("tauri.localhost"))) &&
            url.port().is_none()&&url.username().is_empty()&&url.password().is_none()&&url.path()=="/ui/bubble.html")
        .build()?;
    #[cfg(target_os = "macos")]
    crate::mac_spaces::configure_overlay(&window);
    Ok(window)
}
fn playing(app:&AppHandle,key:u64,token:&str,role:&str)->Option<WebviewWindow>{
    let acct=app.state::<Accounts>();
    let (owner,role_key)=acct.role_identity()?;
    if acct.role_token(&owner).as_deref()!=Some(token)||app.state::<Roles>().active(Some((&owner,role_key.as_deref())))!=role{return None;}
    let store=app.state::<Bubbles>();
    if !store.state.lock().unwrap().active.as_ref().is_some_and(|active|active.key==key&&active.end>Instant::now()){return None;}
    app.get_webview_window("pet").filter(|pet|pet.is_visible().unwrap_or(false))
}
async fn play(app:AppHandle,token:String,active:Active){
    let account=app.state::<Accounts>();
    let Some((owner,role_key))=account.role_identity()else{return;};
    let roles=app.state::<Roles>();
    let role=roles.active(Some((&owner,role_key.as_deref())));
    let Ok(selected)=roles.visual(&role)else{return;};
    let valid_motion=|motion:&str|action_assets::ROLE_MOTIONS.contains(&motion)&&
        (role=="chibi-glasses"||!selected["motions"][motion].is_null());
    if let Some(action)=&active.notice.local_action{
        let assembly=app.state::<crate::action_preferences::LocalPreferences>();
        if action.role_id==role&&assembly.for_timer(&owner,&role,&action.id){
            let assets=app.state::<action_assets::Actions>();
            if let Ok(visual)=assets.owned_visual(&owner,&role,&action.id){
                if let Some(pet)=playing(&app,active.key,&token,&role){let _=pet.emit("prototype-play-action",visual);}
            }
        }
        return;
    }
    if let Some(motion)=active.notice.motion.as_deref().filter(|motion|valid_motion(motion)){
        if let Some(pet)=playing(&app,active.key,&token,&role){let _=pet.emit("prototype-reminder-motion",motion);}
        return;
    }
    let Some(reference)=&active.notice.reference else{return;};
    if reference["roleKey"]!=role{return;}
    if let Some(motion)=reference["motion"].as_str().filter(|motion|valid_motion(motion)){
        if let Some(pet)=playing(&app,active.key,&token,&role){let _=pet.emit("prototype-reminder-motion",motion);}
    }else if let Some(id)=reference["assetId"].as_str().filter(|id|asset_id(id)){
        let (client,origin)=account.public_http();
        let assets=app.state::<action_assets::Actions>();
        if let Ok(visual)=action_assets::notice_asset(client,origin,&assets,&selected,id).await{
            if let Some(pet)=playing(&app,active.key,&token,&role){let _=pet.emit("prototype-play-action",visual);}
        }
    }else if let Some(visual)=crate::official_notice::load(&account,&token,&role,reference).await{
        if let Some(pet)=playing(&app,active.key,&token,&role){let _=pet.emit("prototype-play-action",visual);}
    }
}
pub async fn run(app:AppHandle){
    let store=app.state::<Bubbles>();
    let mut shown=None;
    loop{
        let pet=app.get_webview_window("pet");
        let visible=pet.as_ref().is_some_and(|pet|pet.is_visible().unwrap_or(false));
        let now=Instant::now();
        let (next,continues)={
            let mut state=store.state.lock().unwrap();
            state.pending.retain(|notice|notice.expires>now);
            if state.active.as_ref().is_some_and(|active|active.end<=now||(!visible&&!active.notice.local)){state.active=None;}
            if state.active.is_none(){
                if let Some(index)=state.pending.iter().position(|item|(item.local||visible)&&item.due.is_none_or(|due|due<=now)){
                    let notice=state.pending.remove(index).unwrap();
                    let end=now+Duration::from_secs(if notice.local{30}else{10});
                    state.serial=state.serial.wrapping_add(1);
                    state.active=Some(Active{key:state.serial,notice,end,confirming:false});
                }
            }
            (state.active.clone().zip(state.token.clone()),state.active.is_some()||!state.pending.is_empty())
        };
        if let Some((active,token))=next{
            if shown!=Some(active.key){
                if let Some(pet)=pet{
                    if let Ok(window)=app.get_webview_window("bubble").map(Ok).unwrap_or_else(||build(&app)){
                        let _=place(&window,&pet,Some(104));
                        let _=window.emit("prototype-reminder",payload(&active));

                        shown=Some(active.key);
                        tauri::async_runtime::spawn(play(app.clone(),token,active));
                    }
                }
            }
        }else if shown.take().is_some(){
            if let Some(window)=app.get_webview_window("bubble"){let _=window.hide();}
        }
        if continues{let _=tokio::time::timeout(Duration::from_millis(250),store.wake.notified()).await;}
        else{store.wake.notified().await;}
    }
}
fn payload(active:&Active)->Value{
    json!({"key":active.key,"title":active.notice.title,"body":active.notice.body,"time":active.notice.time,"kind":active.notice.kind,
        "game":active.notice.game,"confirmId":active.notice.conversation.as_ref().map(|_|active.notice.id.as_str())})
}
#[tauri::command]
pub async fn bubble_control(window:WebviewWindow,action:String,key:Option<u64>,height:Option<u32>)->Value{
    if window.label()!="bubble"{return Value::Null;}
    let store=window.state::<Bubbles>();
    if action=="decline" {
        let target={
            let mut state=store.state.lock().unwrap();
            let Some(active)=state.active.as_mut().filter(|a|Some(a.key)==key&&!a.confirming&&a.end>Instant::now())else{return Value::Null;};
            let Some(game)=active.notice.game.as_ref().filter(|g|g["kind"]=="gomoku"&&g["version"]==1)else{return Value::Null;};
            active.confirming=true;
            json!({"peerId":game["peerId"],"gameId":game["gameId"]})
        };
        let result=crate::games::request(&window,"gomoku/decline",Some(target)).await;
        let mut state=store.state.lock().unwrap();
        if let Some(active)=state.active.as_mut().filter(|a|Some(a.key)==key){
            if result["ok"]==true{state.active=None;store.wake.notify_one();}
            else{active.confirming=false;}
        }
        return result;
    }
    let mut state=store.state.lock().unwrap();
    let Some(active)=state.active.as_ref()else{return Value::Null;};
    if action=="current"{return payload(active);}
    if key!=Some(active.key){return Value::Null;}
    match action.as_str(){
        "snooze" if active.notice.kind=="scheduled"=>{
            let mut notice=active.notice.clone();
            let due=Instant::now()+Duration::from_secs(600);
            notice.due=Some(due);
            notice.expires=due+Duration::from_secs(120);
            notice.time=None;
            state.active=None;
            state.pending.push_back(notice);
            store.wake.notify_one();
        }
        "dismiss"=>{state.active=None;store.wake.notify_one();}
        "resize"=>{
            let local=active.notice.local;
            let contextual=local && active.notice.id.starts_with("context/");
            if contextual && !crate::timers::context_present(window.app_handle()).is_some_and(|idle|idle<=25){
                state.active=None;
                store.wake.notify_one();
                return Value::Null;
            }
            drop(state);
            if let Some(pet)=window.get_webview_window("pet").filter(|pet|local||pet.is_visible().unwrap_or(false)){
                let _=place(&window,&pet,height);
                if store.state.lock().unwrap().active.as_ref().is_some_and(|active|Some(active.key)==key&&active.end>Instant::now()){
                    let _=window.show();
                }
            }
        }
        _=>{}
    }
    Value::Null
}
#[tauri::command]
pub async fn bubble_confirm(window:WebviewWindow,key:u64,id:String)->Value{
    let invalid=||json!({"ok":false,"message":"这条提醒已结束，可在聊天里查看。"});
    if window.label()!="bubble"{return invalid();}
    let store=window.state::<Bubbles>();
    let accounts=window.state::<Accounts>();
    let Some((owner,_))=accounts.role_identity()else{return invalid();};
    let Some(token)=accounts.role_token(&owner)else{return invalid();};
    let conv={
        let mut state=store.state.lock().unwrap();
        if state.token.as_deref()!=Some(&token){return invalid();}
        let Some(active)=state.active.as_mut().filter(|active|active.key==key&&active.notice.id==id&&!active.confirming&&active.end>Instant::now())else{return invalid();};
        let Some(conv)=active.notice.conversation.clone()else{return invalid();};
        active.confirming=true;
        conv
    };
    let result=chat::wire(&accounts,&token,&owner,"confirm",json!({"id":id,"conversationId":conv})).await;
    if accounts.role_token(&owner).as_deref()!=Some(&token){return invalid();}
    let mut state=store.state.lock().unwrap();
    if state.active.as_ref().is_some_and(|active|active.key==key){
        if result["ok"]==true{state.active=None;}
        else if let Some(active)=state.active.as_mut(){active.confirming=false;}
    }
    store.wake.notify_one();
    if result["ok"]==true{
        if let Some(chat)=window.get_webview_window("chat"){let _=chat.emit("prototype-chat-confirmations",json!([result["data"]]));}
    }
    result
}
#[cfg(test)]
mod tests{
    use super::*;
    fn row()->Value{json!({"id":"aaaaaaaaaaaaaaaaaaaaaaaa","sender":"admin","kind":"reminder","text":"喝水",
        "senderName":"测试好友","conversationId":"pet-friends:aaaaaaaaaaaaaaaaaaaaaaaa:bbbbbbbbbbbbbbbbbbbbbbbb",
        "createdAt":"2026-01-01T00:00:01.000Z"})}
    #[test]
    fn source_and_receipt_shape_preserve_existing_chat_contract(){
        let now=Instant::now();
        let mut value=row();
        let latest=1_767_225_602_000;
        let normal=read(&value,latest,None,now).unwrap();
        assert_eq!(normal.motion.as_deref(),Some("wave"));
        assert!(normal.conversation.is_some());
        assert_eq!(normal.kind,"friend");
        value["reminderId"]=json!("role-action");
        value["reminderAction"]=json!({"roleKey":"jingjing","motion":"water"});
        let official=read(&value,latest,None,now).unwrap();
        assert!(official.motion.is_none()&&official.reference.is_some());
        assert!(read(&value,latest,Some(latest),now).is_none());
        value["confirmedAt"]=value["createdAt"].clone();
        assert!(read(&value,latest,None,now).is_none());
    }
    #[test]
    fn remote_receipt_clears_only_matching_conversation_and_keeps_dedupe(){
        let store=Bubbles::default();
        let value=row();
        let time=json!({"serverTime":1_767_225_602_000_i64});
        store.ingest("fixture", &[value.clone()], &time,None);
        store.ingest("fixture", &[value.clone()], &time,None);
        assert_eq!(store.state.lock().unwrap().pending.len(),1);
        let mut receipt=value.clone();receipt["confirmedAt"]=receipt["createdAt"].clone();
        store.ingest("fixture",&[],&json!({"serverTime":time["serverTime"],"recentConfirmations":[receipt]}),None);
        assert!(store.state.lock().unwrap().pending.is_empty());
        store.ingest("fixture", &[value], &time,None);
        assert!(store.state.lock().unwrap().pending.is_empty());
    }
    #[test]
    fn draw_results_are_visible_without_a_receipt_or_invitation(){
        let mut state=State::default();
        let mut msg=row();
        msg["gameId"]=json!("e".repeat(24));
        msg["gameKind"]=json!("draw");
        msg["gameResult"]=json!(true);
        msg["text"]=json!("猜错了，还可以猜 2 次。");
        let poll=json!({"serverTime":1767225602000_i64,"gameNotices":[]});
        game_results(&mut state,&[msg.clone()],&poll,None,&Value::Null,false);
        sync_games(&mut state,&poll,None,&[],&Value::Null,false);
        assert_eq!(state.pending.len(),1);
        msg["id"]=json!("f".repeat(24));
        msg["text"]=json!("猜对了！");
        game_results(&mut state,&[msg.clone(),msg],&poll,None,&Value::Null,false);
        assert_eq!(state.pending.len(),1);
        assert_eq!(state.pending[0].body,"猜对了！");
        assert!(state.pending[0].conversation.is_none()&&state.pending[0].game.is_none());
    }
    #[test]
    fn game_queue_coalesces_drawings_and_replaces_old_turns(){
        let peer="a".repeat(24);
        let mut game=json!({"kind":"gomoku","gameId":"b".repeat(24),"peerId":peer,"version":1,
            "updatedAt":"2026-01-01T00:00:01.000Z"});
        let mut state=State::default();
        let poll=|state:&mut State,game:&Value,front:&Value,muted|{
            sync_games(state,&json!({"serverTime":1767225602000_i64,"gameNotices":[game]}),None,&[],front,muted);
        };
        poll(&mut state,&game,&Value::Null,false);
        poll(&mut state,&game,&Value::Null,false);
        assert_eq!(state.pending.len(),1);
        assert!(state.pending[0].conversation.is_none());
        game["version"]=json!(3);
        poll(&mut state,&game,&Value::Null,false);
        assert_eq!(state.pending.len(),1);
        assert_eq!(state.pending[0].game.as_ref().unwrap()["version"],3);
        poll(&mut state,&game,&game,false);
        assert!(state.pending.is_empty());
        game["version"]=json!(5);
        poll(&mut state,&game,&Value::Null,true);
        poll(&mut state,&game,&Value::Null,false);
        assert!(state.pending.is_empty());
        game["kind"]=json!("draw");
        poll(&mut state,&game,&Value::Null,false);
        state.pending.clear();
        game["version"]=json!(6);
        poll(&mut state,&game,&Value::Null,false);
        assert!(state.pending.is_empty());
    }
    #[test]
    fn game_reminder_keeps_normal_bubble_without_a_second_animation(){
        let now=Instant::now();
        let row=json!({"id":"a".repeat(24),"sender":"admin","kind":"reminder",
            "gameNotice":true,"text":"邀请你下一局五子棋，到「互动」查看。",
            "conversationId":"pet-friends:aaaaaaaaaaaaaaaaaaaaaaaa:bbbbbbbbbbbbbbbbbbbbbbbb",
            "createdAt":"2026-01-01T00:00:01.000Z"});
        let notice=read(&row,1_767_225_602_000,None,now).unwrap();
        assert!(notice.body.contains("五子棋") && notice.motion.is_none());
        assert_eq!(notice.kind,"game");
        assert!(notice.conversation.is_some());
    }

}
