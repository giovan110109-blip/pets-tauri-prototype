#[path = "chat_cache.rs"]
pub mod cache;
use crate::{accounts::Accounts, action_assets, action_preferences, public_catalog::asset_id, roles::Roles};
use reqwest::{Method,Url};
use serde_json::{json,Value};
use std::collections::BTreeSet;
use tauri::{AppHandle,Emitter,Manager,WebviewUrl,WebviewWindow,WebviewWindowBuilder};

struct Plan { method: Method, path: String, body: Option<Value> }
const CHAT: &str="/api/pets/chat";
const FRIENDS: &str="/api/pets/friends";
const REMINDERS: &str="/api/pets/quick-reminders";

fn get(path:String)->Plan{Plan{method:Method::GET,path,body:None}}
fn post(path:String,body:Value)->Plan{Plan{method:Method::POST,path,body:Some(body)}}
pub fn group_id(value:&str)->Option<&str>{value.strip_prefix("pet-group:").filter(|id|asset_id(id))}
pub(crate) fn football_conversation(value:&str)->bool{conversation(value)&&group_id(value).is_none()}
fn pair(value:&str)->bool{value.split_once(':').is_some_and(|(first,second)|asset_id(first)&&asset_id(second))}
pub fn conversation(value:&str)->bool{
    group_id(value).is_some() || value.strip_prefix("pet-friends:").is_some_and(pair) ||
        value.strip_suffix(":jingjing").is_some_and(asset_id)
}
fn client_id(value:&str)->bool{action_assets::id_ok(&value.to_ascii_lowercase())}
fn plain(value:&str,max:usize)->bool{
    !value.trim().is_empty() && value.encode_utf16().count()<=max && !value.chars().any(|ch|ch.is_ascii_control())
}
fn query(base:&str,params:&[(&str,Option<&str>)])->String{
    let mut url=Url::parse(&format!("http://localhost{base}")).expect("static route");
    if params.iter().any(|(_,value)|value.is_some()){
        let mut pairs=url.query_pairs_mut();
        for (key,value) in params {if let Some(value)=value {pairs.append_pair(key,value);}}
    }
    if let Some(query)=url.query(){format!("{}?{query}",url.path())}else{url.path().into()}
}
fn optional<'a>(payload:&'a Value,key:&str,valid:fn(&str)->bool)->Option<Option<&'a str>>{
    match payload.get(key){
        None|Some(Value::Null)=>Some(None),
        Some(value)=>value.as_str().filter(|text|valid(text)).map(Some)
    }
}
fn roster(value:&Value,max:usize)->Option<Vec<&str>>{
    let rows=value.as_array().filter(|rows|!rows.is_empty()&&rows.len()<=max)?;
    let mut seen=BTreeSet::new();
    rows.iter().map(|item|item.as_str().filter(|id|asset_id(id)&&seen.insert(*id))).collect()
}
fn body(draft:&Value,owner:&str)->Option<Value>{
    let uuid=draft["clientId"].as_str().filter(|text|client_id(text))?;
    let conv=optional(draft,"conversationId",conversation)?;
    let group=conv.is_some_and(|c|group_id(c).is_some());
    let kind=draft["kind"].as_str()?;
    if group && kind!="text"{return None;}
    if kind!="football"&&draft.get("footballReplyTo").is_some(){return None;}
    if kind!="text"&&draft.get("replyTo").is_some(){return None;}
    let mention_all=draft.get("mentionAll");
    if mention_all.is_some_and(|flag| !group || kind!="text" || flag.as_bool()!=Some(true)
        || draft.get("mentionIds").is_some()){return None;}
    let mut out=json!({"clientId":uuid,"kind":kind});
    if let Some(conv)=conv {out["conversationId"]=json!(conv);}
    let text=draft.get("text").and_then(Value::as_str);
    let any_reminder=draft.get("reminderId").is_some()||draft.get("reminderRole").is_some()||draft.get("preset").is_some();
    match kind{
        "text" if !any_reminder=>{
            let text=text.filter(|value|!value.trim().is_empty()&&value.encode_utf16().count()<=500)?;
            out["text"]=json!(text);
            if let Some(id)=optional(draft,"replyTo",asset_id)?{out["replyTo"]=json!(id);}
            if mention_all.is_some(){out["mentionAll"]=json!(true);}
            if let Some(mentions)=draft.get("mentionIds"){
                if !group{return None;}
                let ids=roster(mentions,5)?;
                if ids.contains(&owner){return None;}
                out["mentionIds"]=json!(ids);
            }
        },
        "heart" if text.is_none()&&!any_reminder&&draft.get("mentionIds").is_none()=>{},
        "football" if conv.is_some_and(football_conversation)&&draft.get("text").is_none()&&!any_reminder&&draft.get("mentionIds").is_none()=>{
            if let Some(id)=optional(draft,"footballReplyTo",asset_id)?{out["footballReplyTo"]=json!(id);}
        },
        "knock" if conv.is_some()&&text.is_none()&&!any_reminder&&draft.get("mentionIds").is_none()=>{},
        "reminder" if draft.get("mentionIds").is_none()=>{
            match (draft.get("reminderId"),draft.get("reminderRole"),draft.get("preset")){
                (None,None,Some(preset)) if text.is_none()=>{
                    let preset=preset.as_str().filter(|id|crate::quick_settings::builtin(id))?;
                    out["preset"]=json!(preset);
                }
                (None,None,None)=>{out["text"]=json!(text.filter(|text|plain(text,100))?);}
                (Some(id),Some(role),None) if conv.is_some()=>{
                    out["reminderId"]=json!(id.as_str().filter(|id|action_preferences::reminder_id(id))?);
                    out["reminderRole"]=json!(role.as_str().filter(|id|action_assets::role_ok(id))?);
                    out["text"]=json!(text.filter(|text|plain(text,100))?);
                }
                _=>return None
            }
        },
        _=>return None
    }
    Some(out)
}
fn plan(op:&str,value:&Value,owner:&str)->Option<Plan>{
    let conv=||optional(value,"conversationId",conversation);
    let identifier=||value["id"].as_str().filter(|id|asset_id(id));
    let answer=||value["action"].as_str().filter(|action|matches!(*action,"accept"|"reject"));
    let group=||value["conversationId"].as_str().and_then(group_id);
    let code=||value["code"].as_str().filter(|value|value.len()==16&&value.bytes().all(|byte|byte.is_ascii_hexdigit()));
    Some(match op{
        "directory"=>get(format!("{FRIENDS}?groups=1")),
        "messageSearch"=>get(query(&format!("{CHAT}/message-search"),&[
            ("q",Some(value["q"].as_str().filter(|q|plain(q,40))?)),("conversationId",conv()?)
        ])),
        "messageAround"=>get(query(&format!("{CHAT}/message-around"),&[
            ("id",Some(identifier()?)),("conversationId",conv()?)
        ])),
        "messageRecall"=> {
            let mut payload=json!({"id":identifier()?});
            if let Some(id)=conv()?{payload["conversationId"]=json!(id);}
            post(format!("{CHAT}/message-recall"),payload)
        },
        "sendStatus"=>get(query(&format!("{CHAT}/message-status"),&[
            ("clientId",Some(value["clientId"].as_str().filter(|id|client_id(id))?)),("conversationId",conv()?)
        ])),
        "history"=>get(query(&format!("{CHAT}/messages"),&[
            ("before",optional(value,"before",asset_id)?),("conversationId",conv()?)
        ])),
        "send"=>post(format!("{CHAT}/messages"),body(value,owner)?),
        "read"=>{
            let mut data=json!({"syncRead":true});
            if let Some(ids)=value.get("readIds"){
                let batch=ids.as_array()?;
                if batch.is_empty() || batch.len()>30 || !batch.iter().all(|v|v.as_str().is_some_and(asset_id)){return None;}
                data["readIds"]=ids.clone();
            }else{data["readThrough"]=json!(identifier()?);}
            if let Some(conv)=conv()?{
                data["conversationId"]=json!(conv);
                if group_id(conv).is_some(){data["includeMentions"]=json!(true);}
            }
            post(format!("{CHAT}/ack"),data)
        },
        "confirm"=>{
            let conv=conv()?.filter(|conv|group_id(conv).is_none())?;
            post(format!("{CHAT}/reminder-confirmation"),json!({"id":identifier()?,"conversationId":conv}))
        },
        "roleReminders"=>{
            let conv=conv()?.filter(|conv|group_id(conv).is_none())?;
            get(query(REMINDERS,&[("roleActions",Some("1")),("conversationId",Some(conv))]))
        },
        "friendLookup"=>post(format!("{FRIENDS}/lookup"),json!({"code":code()?})),
        "friendRequest"=>post(format!("{FRIENDS}/requests"),json!({"code":code()?})),
        "friendRespond"=>post(format!("{FRIENDS}/requests/{}/respond",identifier()?),json!({"action":answer()?})),
        "friendChange"=>{
            let id=value["id"].as_str().filter(|id|pair(id))?;
            let op=value["action"].as_str().filter(|op|matches!(*op,"remove"|"block"|"unblock"))?;
            post(format!("{FRIENDS}/{id}/{op}"),json!({}))
        },
        "contactProfile"=>get(query(&format!("{FRIENDS}/profile"),&[
            ("userId",Some(value["userId"].as_str().filter(|id|asset_id(id))?)),
            ("conversationId",optional(value,"conversationId",|id|group_id(id).is_some())?)
        ])),
        "groupFriendRequest"=>post(format!("{FRIENDS}/requests"),json!({
            "peerId":value["peerId"].as_str().filter(|id|asset_id(id))?,
            "conversationId":value["conversationId"].as_str().filter(|id|group_id(id).is_some())?
        })),
        "groupCreate"=>post(format!("{CHAT}/groups"),json!({
            "name":value["name"].as_str().map(str::trim).filter(|text|(1..=40).contains(&text.chars().count()))?,
            "memberIds":roster(&value["memberIds"],19)?
        })),
        "groupAdd"=>post(format!("{CHAT}/groups/{}/members",group()?),json!({"memberIds":roster(&value["memberIds"],19)?})),
        "groupLeave"=>post(format!("{CHAT}/groups/{}/leave",group()?),json!({})),
        "groupInviteRespond"=>post(format!("{CHAT}/group-invitations/{}/respond",identifier()?),json!({"action":answer()?})),
        "presence"=>{
            let ids=roster(&value["userIds"],50)?;
            let mut data=json!({"userIds":ids});
            if let Some(conv)=optional(value,"conversationId",|id|group_id(id).is_some())?{data["conversationId"]=json!(conv);}
            post("/api/pets/presence".into(),data)
        },
        _=>return None
    })
}

pub(crate) fn avatars(accounts:&Accounts,data:&mut Value){
    match data {
        Value::Array(items)=>items.iter_mut().for_each(|item|avatars(accounts,item)),
        Value::Object(values)=>{
            if let Some(avatar)=values.get_mut("avatar"){
                let canonical=avatar.as_str().and_then(|path|accounts.avatar_url(path));
                *avatar=json!(canonical.unwrap_or_default());
            }
            for (key,value) in values {if key!="avatar"{avatars(accounts,value);}}
        },
        _=>{}
    }
}

pub(crate) fn normalize_directory(accounts: &Accounts, owner: &str, data: &mut Value) -> bool {
    if !data["friendships"].is_array() || !data["requests"].is_array() { return false; }
    avatars(accounts, data);
    data["selfId"] = json!(owner);
    if !data["previews"].is_array() { data["previews"] = json!([]); }
    if !data["conversations"].is_array() { data["conversations"] = json!([]); }
    true
}

pub(crate) async fn wire(accounts:&Accounts,token:&str,owner:&str,op:&str,payload:Value)->Value{
    let Some(plan)=plan(op,&payload,owner) else {return json!({"ok":false,"message":"无效的桌宠消息请求。"});};
    match accounts.request(plan.method,&plan.path,Some(token),plan.body,None).await{
        Ok(mut data)=>{
            let valid= match op {
                "directory"=>normalize_directory(accounts,owner,&mut data),
                "history"=>data["more"].is_boolean()&&data["messages"].as_array().is_some_and(|rows|
                    rows.len()<=150 && rows.iter().all(|row|row["id"].as_str().is_some_and(asset_id))),
                "send"=>data["id"].as_str().is_some_and(asset_id),
                "messageSearch"|"messageAround"=>data["messages"].as_array().is_some_and(|rows|rows.len()<=40&&rows.iter().all(|row|
                    row["id"].as_str().is_some_and(asset_id)&&(payload["conversationId"].is_null()||row["conversationId"]==payload["conversationId"]))),
                "messageRecall"=>data["id"]==payload["id"]&&data["sender"]=="pet"&&data["recalledAt"].is_string()&&
                    (payload["conversationId"].is_null()||data["conversationId"]==payload["conversationId"]),
                "sendStatus"=>data.get("message").is_some_and(|m|m.is_null() || (
                    m["id"].as_str().is_some_and(asset_id)&&m["sender"]=="pet"&&m["clientId"]==payload["clientId"]&&
                    (payload["conversationId"].is_null()||m["conversationId"]==payload["conversationId"]))),
                "read"=>(payload.get("readIds").is_none() || data["exactRead"]==true) && data["unread"].is_boolean() &&
                    data.get("unreadCount").is_none_or(|count| count.as_u64().is_some_and(|value| (value > 0) == (data["unread"] == true))) &&
                    data.get("mentionedUnread").is_none_or(Value::is_boolean),
                "confirm"=>data["id"]==payload["id"]&&data["conversationId"]==payload["conversationId"]&&
                    data["kind"]=="reminder"&&data["sender"]=="admin"&&data["confirmedAt"].is_string(),
                "roleReminders"=>action_preferences::defaults_valid(&data["motions"])&&
                    action_preferences::defaults_valid(&data["extensions"]),
                _=>data.is_object(),
            };
            if !valid{return json!({"ok":false,"message":"桌宠聊天响应无效。"});}
            if op!="directory" {avatars(accounts,&mut data);}
            if op=="presence"{
                let requested=roster(&payload["userIds"],50).unwrap_or_default();
                let known:Vec<&str>=data["knownIds"].as_array().into_iter().flatten().filter_map(Value::as_str)
                    .filter(|id|requested.contains(id)).collect();
                let online:Vec<&str>=data["onlineIds"].as_array().into_iter().flatten().filter_map(Value::as_str)
                    .filter(|id|known.contains(id)).collect();
                return json!({"ok":true,"data":{"knownIds":known,"onlineIds":online}});
            }
            json!({"ok":true,"data":data})
        },
        Err(error)=>{
            if op=="send" {
                if let Some(retry)=error.retry_after{
                    return json!({"ok":false,"message":format!("发送太快了，请等 {retry} 秒再试。"),"retryAfterSeconds":retry});
                }
            }
            json!({"ok":false,"message":error.message,"status":error.status()})
        }
    }
}

fn authorization(window:&WebviewWindow)->Result<(String,String),String>{
    if window.label()!="chat" {return Err("请从聊天窗口操作。".into());}
    let accounts=window.state::<Accounts>();
    let owner=accounts.role_identity().ok_or("请登录桌宠。")?.0;
    let token=accounts.role_token(&owner).ok_or("请登录桌宠。")?;
    Ok((owner,token))
}

#[derive(Default)]
pub struct View(std::sync::Mutex<Option<String>>,std::sync::Mutex<Option<(String,String)>>);
pub(crate) fn reading(app:&AppHandle, token:&str)->Option<String>{
    let window=app.get_webview_window("chat")?;
    if !window.is_focused().ok()? || !window.is_visible().ok()? || window.is_minimized().ok()?{return None;}
    app.state::<View>().1.lock().ok()?.as_ref().filter(|(t,_)|t==token).map(|(_,id)|id.clone())
}
pub fn open(app:&AppHandle)->tauri::Result<()>{open_view(app,"resume")}
pub(crate) fn open_view(app:&AppHandle,view:&str)->tauri::Result<()>{
    *app.state::<View>().0.lock().unwrap()=Some(view.to_owned());
    if !app.state::<Accounts>().signed_in(){return crate::account_windows::open_account(app,None);}
    if let Some(window)=app.get_webview_window("chat"){
        crate::placement::show(app,&window)?;
        return window.emit("prototype-chat-mode",view);
    }
    *app.state::<View>().1.lock().unwrap()=None;
    let (width,height)=app.state::<crate::desktop_appearance::Appearance>().chat_size();
    let window=crate::placement::build_business_window(WebviewWindowBuilder::new(app,"chat",WebviewUrl::App("ui/chat.html".into()))
        .title("醒酒器 · 桌宠聊天").inner_size(width,height).resizable(false).visible(false).focused(false).decorations(false)
        .transparent(true).shadow(false).skip_taskbar(true)
        .on_navigation(|url|matches!((url.scheme(),url.host_str()),
            ("tauri",Some("localhost"))|("http"|"https",Some("tauri.localhost"))) &&
            url.port().is_none() && url.username().is_empty() && url.password().is_none() && url.path()=="/ui/chat.html"), "chat")?;
    crate::placement::show(app,&window)
}

pub fn reset(app:&AppHandle){
    *app.state::<View>().0.lock().unwrap()=None;
    *app.state::<View>().1.lock().unwrap()=None;
    crate::games::clear(app);
    crate::notifications::close(app);
    app.state::<cache::Cache>().clear_memory();
    crate::mcp_local::clear(app);
    app.state::<crate::chat_sync::Snapshot>().retain_directory(None);
    if let Some(window)=app.get_webview_window("timers"){let _=window.close();}
    if let Some(window)=app.get_webview_window("chat"){let _=window.close();}
}

#[tauri::command]
pub fn initial_chat_mode(window:WebviewWindow)->Option<String>{
    if window.label()!="chat"{return None;}
    Some(window.state::<View>().0.lock().unwrap().clone().unwrap_or_else(||"resume".into()))
}
enum HeartRoute<'a>{Legacy,Single(&'a str),Contacts,Picker}
fn heart_route(directory:&Value)->HeartRoute<'_>{
    if directory["legacy"]==true{return HeartRoute::Legacy;}
    let only=directory["friendships"].as_array().into_iter().flatten().filter_map(|row| {
        if row["status"]=="active"&&row["canSend"]==true{
            row["conversationId"].as_str().filter(|id|conversation(id)&&group_id(id).is_none())
        }else{None}
    }).collect::<BTreeSet<_>>();
    match only.len(){0=>HeartRoute::Contacts,1=>HeartRoute::Single(only.into_iter().next().unwrap()),_=>HeartRoute::Picker}
}
#[tauri::command]
pub async fn send_desktop_heart(window:WebviewWindow,client:String)->Value{
    let failed=|message:&str|json!({"ok":false,"message":message});
    if window.label()!="pet"||!client_id(&client){return failed("无效的爱心请求。");}
    let accounts=window.state::<Accounts>();
    let Some(owner)=accounts.role_identity().map(|(owner,_)|owner)else{
        let _=crate::account_windows::open_account(window.app_handle(),None);
        return failed("请先登录桌宠账号。");
    };
    let Some(token)=accounts.role_token(&owner)else{return failed("请先登录桌宠账号。");};
    let mut directory=match accounts.request(Method::GET,"/api/pets/friends?groups=1",Some(&token),None,None).await{
        Ok(value) if value["friendships"].is_array()=>value,
        Err(error) if matches!(error.status(),404|405)=>json!({"legacy":true}),
        _ => {
            let msg="暂时无法读取好友列表，请重试。";
            crate::mcp_import::toast(window.app_handle(),msg,"warning");
            return failed(msg);
        }
    };
    if accounts.role_token(&owner).as_deref()!=Some(&token){return failed("账号已切换。");}
    avatars(&accounts,&mut directory);
    let mut outgoing=json!({"clientId":client,"kind":"heart"});
    match heart_route(&directory){
        HeartRoute::Contacts=>{let _=open_view(window.app_handle(),"contacts");return failed("请先添加好友。");},
        HeartRoute::Picker=>{let _=open_view(window.app_handle(),"heart");return failed("请选择收件人。");},
        HeartRoute::Single(id)=>outgoing["conversationId"]=json!(id),
        HeartRoute::Legacy=>{}
    }
    let result=wire(&accounts,&token,&owner,"send",outgoing).await;
    if accounts.role_token(&owner).as_deref()!=Some(&token){return failed("账号已切换。");}
    if result["ok"]!=true {
        let message=result["message"].as_str().unwrap_or("暂时无法确认爱心是否送达，请重试。");
        crate::mcp_import::toast(window.app_handle(),message,"warning");
    }
    result
}

#[tauri::command]
pub async fn open_pet_chat(window:WebviewWindow,unread:Option<bool>)->Result<(),String>{
    if window.label()!="pet"{return Err("请从桌宠打开聊天。".into());}
    if unread==Some(true){
        let accounts=window.state::<Accounts>();
        let target=accounts.role_identity().and_then(|(owner,_)|accounts.role_token(&owner))
            .and_then(|token|window.state::<crate::chat_sync::Snapshot>().unread_target(&token));
        return open_view(window.app_handle(),target.as_deref().unwrap_or("directory")).map_err(|_|"无法打开聊天窗口。".into());
    }
    open(window.app_handle()).map_err(|_|"无法打开聊天窗口。".into())
}
#[tauri::command]
pub async fn chat_window(window:WebviewWindow,action:String)->Result<(),String>{
    let (owner,_)=authorization(&window)?;
    match action.as_str() {
        "wide"|"compact"=>{
            let layout=if action=="wide"{"chat-wide"}else{"chat-compact"};
            let default=if action=="wide"{(820.,510.)}else{(350.,450.)};
            let (w,h)=window.state::<crate::desktop_appearance::Appearance>().layout_size(layout).unwrap_or(default);
            crate::desktop_appearance::desktop_resize(window,w,h,true,None).await
        },
        "remember-size"=>{
            if window.is_maximized().unwrap_or(true)||window.is_fullscreen().unwrap_or(true){return Ok(());}
            let scale=window.scale_factor().map_err(|e|e.to_string())?;
            let size=window.inner_size().map_err(|e|e.to_string())?.to_logical::<f64>(scale);
            if size.width<350.||size.height<406.{return Ok(());}
            let key=if size.width>=720.{"chat-wide"}else{"chat-compact"};
            window.state::<crate::desktop_appearance::Appearance>().remember_layout(key,(size.width,size.height))
        }
        "close"=>window.close().map_err(|_|"无法关闭聊天窗口。".into()),
        "drag"=>window.start_dragging().map_err(|_|"无法拖动聊天窗口。".into()),
        "replay-knock"=>{
            if let Some(pet)=window.get_webview_window("pet").filter(|pet|pet.is_visible().unwrap_or(false)){
                pet.emit_to(tauri::EventTarget::webview_window("pet"),"prototype-knock-replay",()).map_err(|_|"无法重播敲敲。".to_owned())?;
            }
            Ok(())
        },
        "replay-heart-rain"=>{
            if let Some(pet)=window.get_webview_window("pet").filter(|pet|pet.is_visible().unwrap_or(false)){
                pet.emit_to(tauri::EventTarget::webview_window("pet"),"prototype-heart-rain-replay",()).map_err(|_|"无法重播爱心雨。".to_owned())?;
            }
            Ok(())
        },
        "actions"=>{
            let role=window.state::<Accounts>().role_identity().and_then(|data|data.1);
            let current=window.state::<Roles>().active(Some((&owner,role.as_deref())));
            action_assets::open(window.app_handle(),current).map_err(|_|"无法打开动作库。".into())
        },
        _=>Err("聊天窗口操作无效。".into())
    }
}
fn football_sent(window:&WebviewWindow,row:&Value){
    if row["interaction"]!="football"||row["sender"]!="pet"||!row["id"].as_str().is_some_and(asset_id){return;}
    if let Some(pet)=window.get_webview_window("pet").filter(|pet|pet.is_visible().unwrap_or(false)){
        let _=pet.emit("prototype-football-kick",json!({"id":row["id"],"replyTo":row["footballReplyTo"]}));
    }
}
async fn desktop_football_reply(window:&WebviewWindow,payload:Value)->Value{
    let fail=|message:&str|json!({"ok":false,"message":message});
    if window.label()!="pet"||!window.is_visible().unwrap_or(false)||payload["kind"]!="football"||
        !payload["footballReplyTo"].as_str().is_some_and(asset_id){return fail("无效的回踢请求。");}
    let accounts=window.state::<Accounts>();
    let Some((owner,_))=accounts.role_identity()else{return fail("请登录桌宠。");};
    let Some(token)=accounts.role_token(&owner)else{return fail("请登录桌宠。");};
    let result=wire(&accounts,&token,&owner,"send",payload).await;
    if accounts.role_token(&owner).as_deref()!=Some(token.as_str()){return fail("账号已切换。");}
    if result["ok"]==true && accounts.role_token(&owner).as_deref()==Some(&token){
        crate::notifications::football_sent(window.app_handle(),&owner,&result["data"]);
    }
    result
}
#[tauri::command]
pub async fn chat_request(window:WebviewWindow,op:String,payload:Value)->Value{
    if op=="footballReply"{return desktop_football_reply(&window,payload).await;}
    let Ok((owner,token))=authorization(&window) else {return json!({"ok":false,"message":"请先登录桌宠。"});};
    if op=="reading"{
        let conv=payload["conversationId"].as_str().filter(|v|conversation(v));
        *window.state::<View>().1.lock().unwrap()=conv.map(|id|(token,id.to_owned()));
        return json!({"ok":true});
    }
    if op=="workspaceOwner" {return json!({"ok":true,"owner":owner});}
    if op=="friendMute"{
        let Some(id)=payload["id"].as_str().filter(|id|asset_id(id))else{return json!({"ok":false,"message":"好友标识无效。"});};
        return match crate::notifications::friend_mute(window.app_handle(),&owner,id,payload["mute"].as_bool()){
            Ok(muted)=>json!({"ok":true,"muted":muted}),Err(message)=>json!({"ok":false,"message":message}),
        }
    }
    let snapshot=window.state::<crate::chat_sync::Snapshot>();
    let cache=window.state::<cache::Cache>();
    if op=="directoryCached" {
        return snapshot.cached_directory(&token).or_else(||cache.directory(&owner))
            .map_or_else(||json!({"ok":false}),|mut cached|{
                cache.apply_previews(&owner,&mut cached);
                json!({"ok":true,"data":cached})
            });
    }
    let history_id=payload["conversationId"].as_str().map(str::to_owned);
    if op=="historyCached" {
        let Some(id)=optional(&payload,"conversationId",conversation) else{return json!({"ok":false});};
        return cache.history(&owner,id).map_or_else(||json!({"ok":false}),|cached|json!({"ok":true,"data":cached}));
    }
    let is_initial_history=op=="history" && payload["before"].is_null();
    let _read_gate=if op=="read" {
        let gate=snapshot.unread_gate.lock().await;
        if !window.is_focused().unwrap_or(false) || !window.is_visible().unwrap_or(false) {
            return json!({"ok":false,"message":"聊天窗口未处于焦点。"});
        }
        if !authorization(&window).is_ok_and(|record|record.0==owner&&record.1==token) {
            return json!({"ok":false,"message":"账号已切换。"});
        }
        Some(gate)
    } else {None};
    let batch=payload["readIds"].as_array().cloned();
    let through=payload["id"].as_str().unwrap_or_default().to_owned();
    let seq=payload["seq"].as_u64();
    let read_id=if op=="read"{payload["conversationId"].as_str().map(str::to_owned)}else{None};
    if op=="presence" && !window.is_visible().unwrap_or(false) {return json!({"ok":false});}
    let accounts=window.state::<Accounts>();
    let response_key=match op.as_str(){"friendRespond"=>Some("friend"),"groupInviteRespond"=>Some("group"),_=>None}
        .and_then(|kind|payload["id"].as_str().filter(|id|asset_id(id)).map(|id|format!("{kind}/{id}")));
    let decision=payload["action"].as_str().unwrap_or_default().to_owned();
    let mut result=wire(&accounts,&token,&owner,&op,payload).await;
    if !authorization(&window).is_ok_and(|record|record.0==owner&&record.1==token) {
        return json!({"ok":false,"message":"账号已切换。"});
    }
    if result["ok"]==true {
        if op=="directory" {
            cache.remember_directory(&owner,&result["data"]);
            snapshot.remember_directory(&token,&result["data"]);
            crate::notifications::directory(window.app_handle(),&owner,&token,&result["data"]);
            snapshot.apply(&token,&mut result["data"]);
            cache.apply_previews(&owner,&mut result["data"]);
        }
        if let Some(key)=response_key{crate::notifications::handled(window.app_handle(),&owner,&token,&key,&decision);}
        if op=="read" {
            if let Some(conv)=read_id.as_deref(){
                crate::notifications::read_chat(window.app_handle(),&owner,&token,conv,&through,seq,batch.as_deref(),&result["data"]);
            }
            snapshot.note_read(window.app_handle(), &token, read_id.as_deref(), &result["data"]);
        }
        if is_initial_history {cache.remember_history(&owner,history_id.as_deref(),&result["data"]);}
        if matches!(op.as_str(),"send"|"confirm"|"messageRecall") {cache.remember_live(&owner,std::slice::from_ref(&result["data"]));}
        if op=="send"{
            football_sent(&window,&result["data"]);
            crate::notifications::football_sent(window.app_handle(),&owner,&result["data"]);
        }
    } else if matches!(op.as_str(),"directory"|"history") && matches!(result["status"].as_u64(),Some(401|403|404)) {
        cache.forbid(&owner, if matches!(result["status"].as_u64(),Some(401)) {None} else {history_id.as_deref()});
        if op=="directory" {snapshot.retain_directory(None);}
    }
    result
}
fn avatar_window(label:&str)->bool{matches!(label,"chat"|"desk-panel")}
fn avatar_auth(window:&WebviewWindow)->Option<(String,String)>{
    if !avatar_window(window.label()){return None;}
    let accounts=window.state::<Accounts>();
    let (owner,_)=accounts.role_identity()?;
    let token=accounts.role_token(&owner)?;
    Some((owner,token))
}
#[tauri::command]
pub async fn chat_avatar(window:WebviewWindow,url:String)->Option<String>{
    let auth=avatar_auth(&window)?;
    let accounts=window.state::<Accounts>();
    let url=accounts.avatar_url(&url)?;
    let cache=window.state::<cache::Cache>();
    if let Some(image)=cache.avatar(&auth.0,&url) {
        return avatar_auth(&window).is_some_and(|current|current==auth).then_some(image);
    }
    let bytes=accounts.avatar_bytes(&url).await?;
    if !avatar_auth(&window).is_some_and(|current|current==auth){return None;}
    cache.remember_avatar(&auth.0,&url,&bytes);
    cache::avatar_src(&bytes)
}

#[cfg(test)]
mod tests{
    #[test]
    fn avatars_can_be_loaded_only_from_chat_and_the_desktop_friend_picker(){
        assert!(super::avatar_window("desk-panel"));
        assert!(super::avatar_window("chat"));
        assert!(!super::avatar_window("pet"));
        assert!(!super::avatar_window("games"));
    }

    #[test]
    fn desktop_heart_only_auto_sends_to_one_active_private_recipient(){
        let conv="pet-friends:aaaaaaaaaaaaaaaaaaaaaaaa:bbbbbbbbbbbbbbbbbbbbbbbb";
        let another="pet-friends:aaaaaaaaaaaaaaaaaaaaaaaa:cccccccccccccccccccccccc";
        assert!(matches!(heart_route(&json!({"friendships":[]})),HeartRoute::Contacts));
        let single=json!({"friendships":[{"status":"active","canSend":true,"conversationId":conv},
            {"status":"blocked","canSend":true,"conversationId":another}]});
        assert!(matches!(heart_route(&single),HeartRoute::Single(id) if id==conv));
        assert!(matches!(heart_route(&json!({"friendships":[{"status":"active","canSend":true,"conversationId":conv},
            {"status":"active","canSend":true,"conversationId":another}]})),HeartRoute::Picker));
    }

    use super::*;
    #[test]
    fn read_ack_requests_cross_device_sync_without_mixing_delivery() {
        let owner = "aaaaaaaaaaaaaaaaaaaaaaaa";
        let group = "pet-group:bbbbbbbbbbbbbbbbbbbbbbbb";
        let id = "cccccccccccccccccccccccc";
        let batch=plan("read",&json!({"readIds":[id],"conversationId":group}),owner).unwrap();
        assert_eq!(batch.body.unwrap(),json!({"conversationId":group,"readIds":[id],"syncRead":true,"includeMentions":true}));
        assert!(plan("read",&json!({"readIds":[]}),owner).is_none());
        assert!(plan("read",&json!({"readIds":vec![id;31]}),owner).is_none());
        let request = plan("read", &json!({"id":id,"conversationId":group}), owner).unwrap();
        assert_eq!(request.path, "/api/pets/chat/ack");
        assert_eq!(request.body.unwrap(), json!({"conversationId":group,"readThrough":id,"syncRead":true,"includeMentions":true}));
    }

    #[test]
    fn group_broadcast_is_never_forwarded_to_private_or_mixed_routes() {
        let owner="aaaaaaaaaaaaaaaaaaaaaaaa";
        let mut draft=json!({
            "clientId":"aabbccdd-aabb-aabb-aabb-aabbccddeeff",
            "conversationId":"pet-group:bbbbbbbbbbbbbbbbbbbbbbbb",
            "kind":"text", "text":"@全体成员 你好", "mentionAll":true
        });
        assert_eq!(body(&draft,owner).unwrap()["mentionAll"],json!(true));
        draft["mentionIds"]=json!(["bbbbbbbbbbbbbbbbbbbbbbbb"]);
        assert!(body(&draft,owner).is_none());
        draft.as_object_mut().unwrap().remove("mentionIds");
        draft["conversationId"]=json!("legacy-chat-fixture");
        assert!(body(&draft,owner).is_none());
    }

    #[test]
    fn football_send_accepts_legacy_friend_threads_and_rejects_groups(){
        let owner="aaaaaaaaaaaaaaaaaaaaaaaa";
        let peer="bbbbbbbbbbbbbbbbbbbbbbbb";
        let original="cccccccccccccccccccccccc";
        for thread in [format!("{owner}:jingjing"),format!("pet-friends:{owner}:{peer}")] {
            let draft=json!({"clientId":"aabbccdd-aabb-aabb-aabb-aabbccddeeff","conversationId":thread,"kind":"football"});
            let sent=plan("send",&draft,owner).expect("both private conversation formats must work");
            assert_eq!(sent.body.unwrap(),draft);
            let mut reply=draft.clone();
            reply["footballReplyTo"]=json!(original);
            assert_eq!(plan("send",&reply,owner).unwrap().body.unwrap(),reply);
            reply["footballReplyTo"]=json!("wrong");
            assert!(plan("send",&reply,owner).is_none());
        }
        for thread in [format!("pet-group:{peer}"),"arbitrary:jingjing".into()] {
            let draft=json!({"clientId":"aabbccdd-aabb-aabb-aabb-aabbccddeeff","conversationId":thread,"kind":"football"});
            assert!(plan("send",&draft,owner).is_none());
        }
    }

    #[test]
    fn validates_chat_routes_and_only_forwards_hardened_message_fields(){
        let owner="aaaaaaaaaaaaaaaaaaaaaaaa";
        let peer="bbbbbbbbbbbbbbbbbbbbbbbb";
        let thread=format!("pet-group:{peer}");
        let fixture=json!({"clientId":"aabbccdd-aabb-aabb-aabb-aabbccddeeff","conversationId":thread,
            "kind":"text","text":"你好","mentionIds":[peer],"sender":"spoof"});
        let send=plan("send",&fixture,owner).unwrap();
        assert_eq!(send.path,"/api/pets/chat/messages");
        assert_eq!(send.method,Method::POST);
        assert!(send.body.unwrap().get("sender").is_none());
        assert!(plan("send",&json!({"clientId":fixture["clientId"],"conversationId":thread,"kind":"heart"}),owner).is_none());
        let mut draft=fixture.clone();
        draft["mentionIds"]=json!([owner]);
        assert!(plan("send",&draft,owner).is_none());
        assert!(plan("history",&json!({"conversationId":"../account"}),owner).is_none());
        assert!(plan("https://elsewhere.invalid",&json!({}),owner).is_none());
    }
}
