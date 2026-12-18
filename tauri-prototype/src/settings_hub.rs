use std::{sync::Mutex,time::{SystemTime,UNIX_EPOCH}};
use serde_json::{json,Value};
use tauri::{AppHandle,Emitter,Manager,WebviewUrl,WebviewWindow,WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;
use crate::{accounts::Accounts,desktop_appearance::Appearance,chat::cache::Cache};
#[derive(Default)]
pub struct SyncHealth(Mutex<Option<Health>>);
struct Health{owner:String,online:bool,last_ok:Option<u64>,persisted:u64}
pub fn account_changed(app:&AppHandle){
    if let Ok(mut s)=app.state::<SyncHealth>().0.lock(){*s=None;}
    if let Some(w)=app.get_webview_window("settings-hub"){let _=w.close();}
}
pub fn observed(app:&AppHandle,owner:&str,token:&str,online:bool){
    if app.state::<Accounts>().role_token(owner).as_deref()!=Some(token){return;}
    let health=app.state::<SyncHealth>();let Ok(mut h)=health.0.lock()else{return;};
    let now=SystemTime::now().duration_since(UNIX_EPOCH).ok().map_or(0,|t|t.as_secs());
    let cache=app.state::<Cache>();
    let changed=h.as_ref().is_none_or(|s|s.owner!=owner||s.online!=online);
    if h.as_ref().is_none_or(|s|s.owner!=owner){let prev=cache.stored_sync(owner);*h=Some(Health{owner:owner.to_owned(),online,last_ok:prev,persisted:prev.unwrap_or(0)});}
    if let Some(row)=h.as_mut(){row.online=online;
        if online{row.last_ok=Some(now);if changed||now.saturating_sub(row.persisted)>=120{cache.save_sync(owner,now);row.persisted=now;}}
    }
    drop(h);
    if changed{if let Some(w)=app.get_webview_window("settings-hub"){let _=w.emit("settings-health",());}}
}
fn owner(app:&AppHandle)->Option<String>{app.state::<Accounts>().role_identity().map(|x|x.0)}
pub fn open(app:&AppHandle)->tauri::Result<()>{open_page(app,false)}
pub fn open_updates(app:&AppHandle)->tauri::Result<()>{open_page(app,true)}
fn open_page(app:&AppHandle,updates:bool)->tauri::Result<()>{
    if let Some(w)=app.get_webview_window("settings-hub"){
        if updates{let mut url=w.url()?;url.set_fragment(Some("updates"));w.navigate(url)?;}
        return crate::placement::show(app,&w);
    }
    let path=if updates{"ui/settings-hub.html#updates"}else{"ui/settings-hub.html"};
    let w=crate::placement::build_business_window(WebviewWindowBuilder::new(app,"settings-hub",WebviewUrl::App(path.into()))
        .title("醒酒器 · 设置").inner_size(400.,538.).min_inner_size(320.,360.).decorations(false).transparent(true).shadow(false).visible(false)
        .on_navigation(|u|matches!((u.scheme(),u.host_str()),("tauri",Some("localhost"))|("http"|"https",Some("tauri.localhost")))&&u.port().is_none()&&u.username().is_empty()&&u.password().is_none()&&u.path()=="/ui/settings-hub.html"), "settings-hub")?;
    crate::placement::show(app,&w)
}
fn permissions()->Value{
    #[cfg(target_os="macos")] {json!({"platform":"macOS","keyboard":crate::mac_keycaps::permission_allowed(),"systemLink":true})}
    #[cfg(target_os="windows")] {json!({"platform":"Windows","keyboard":null,"systemLink":false})}
    #[cfg(not(any(target_os="macos",target_os="windows")))] {json!({"platform":"其他","keyboard":null,"systemLink":false})}
}
fn state(app:&AppHandle)->Value{
    let accounts=app.state::<Accounts>();let who=owner(app);
    let a=app.state::<Appearance>();
    let (startup,recover)=crate::desktop_menu::startup_flags(app);
    let (label,can)=crate::updates::menu_state(app).presentation();
    #[cfg(target_os="macos")] let keyboard=Some(crate::mac_keycaps::enabled());
    #[cfg(target_os="windows")] let keyboard=Some(a.cross_app_keycaps());
    #[cfg(not(any(target_os="macos",target_os="windows")))] let keyboard:Option<bool>=None;
    let available=who.as_deref().and_then(|owner|crate::notifications::available_update(app,owner));
    json!({"availableVersion":available,"owner":who,"name":accounts.menu_name(),"controls":a.controls_visible(),"startup":startup,"recover":recover,
        "music":a.music_reaction(),"audioSupported":crate::audio_capture::supported(),"audioState":crate::music_audio::capture_observation(app),"economy":a.prefer_economy(),"keyboard":keyboard,"permissions":permissions(),
        "mcp":crate::mcp_local::view(app)["status"],"version":env!("CARGO_PKG_VERSION"),"updateLabel":label,"canUpdate":can&&crate::updates::available()})
}
#[tauri::command]
pub async fn settings_hub(window:WebviewWindow,action:String,input:Option<Value>)->Result<Value,String>{
    if window.label()!="settings-hub"{return Err("请从设置窗口操作。".into());}
    let app=window.app_handle().clone();let v=input.unwrap_or(Value::Null);
    if action=="close"{window.close().map_err(|e|e.to_string())?;return Ok(Value::Null);}
    if action=="state"{return Ok(state(&app));}
    let who=owner(&app);
    if v["owner"].as_str()!=who.as_deref(){return Err("账号已切换，请重新打开设置。".into());}
    if matches!(action.as_str(),"history-list"|"clear-local-history"){
        let id=who.as_deref().ok_or("请先登录。")?;let cache=app.state::<Cache>();
        if action=="history-list"{return Ok(cache.stored_conversations(id));}
        cache.clear_previewed_history(id,v["conversation"].as_str().ok_or("请选择会话。")?,v["preview"].as_str().ok_or("请先确认。")?)?;
        return Ok(Value::Null)
    }
    if action=="usage"||action=="clear-avatars" {
        let id=who.as_deref().ok_or("请先登录。")?;
        let cache=app.state::<Cache>();
        if action=="clear-avatars"{let freed=cache.clear_previewed_avatars(id,v["preview"].as_str().ok_or("请先确认清理范围。")?)?;return Ok(json!({"freed":freed}));}
        let mut usage=cache.cache_usage(id); if usage.is_null(){return Err("存储暂不可用。".into());}
        let health=app.state::<SyncHealth>();let h=health.0.lock().map_err(|_|"同步状态暂不可用。")?;
        let recent=h.as_ref().filter(|s|s.owner==id);
        usage["online"]=json!(recent.map(|s|s.online));usage["last"]=json!(recent.and_then(|s|s.last_ok).or_else(||cache.stored_sync(id)));
        return Ok(usage)
    }
    match action.as_str(){
        "economy"=>app.state::<Appearance>().set_economy(v["on"].as_bool().ok_or("设置无效")?)?,
        "music"=>{app.state::<Appearance>().set_music_reaction(v["on"].as_bool().ok_or("设置无效")?)?;
            if let Some((id,role))=app.state::<Accounts>().role_identity(){let selected=app.state::<crate::roles::Roles>().active(Some((&id,role.as_deref())));crate::music_audio::refresh_choice(&app,&selected);}
        }
        "keyboard-privacy"=>{
            #[cfg(target_os="macos")] app.opener().open_url("x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent",None::<&str>).map_err(|_|"无法打开系统设置。")?;
            #[cfg(not(target_os="macos"))] return Err("此平台不需要输入监控授权。".into());
        }
        "audio-privacy"=>{
            #[cfg(target_os="macos")] app.opener().open_url("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",None::<&str>).map_err(|_|"无法打开系统设置。")?;
            #[cfg(not(target_os="macos"))] return Err("请在系统设置中查看输出设备。".into());
        }
        "notifications"|"notification-settings"=>{
            if who.is_none(){return Err("请先登录。".into());}
            let page=if action=="notifications"{"center"}else{"prefs"};
            crate::notifications::open_page(&app,page).map_err(|_|"无法打开消息与通知。")?;
        }
        "account"|"profile"|"actions"|"timers"|"desk-panel"|"mcp-settings"|"check-update"|"cross-app-keycaps"|"toggle-pet-controls"|"login-start"|"recover"|"chat"=>{
            if who.is_none()&&matches!(action.as_str(),"profile"|"actions"|"timers"|"desk-panel"|"mcp-settings"|"chat"){return Err("请先登录。".into());}
            crate::desktop_menu::dispatch(app.clone(),action).await.map_err(|_|"无法打开或应用设置。")?;
        }
        _=>return Err("不支持的操作。".into())
    }
    Ok(state(&app))
}
