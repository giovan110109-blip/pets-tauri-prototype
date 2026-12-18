use crate::{accounts::Accounts, chat_sync::Snapshot, public_catalog::asset_id};
use serde_json::{json, Value};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

#[derive(Default)]
pub struct Room {
    target: Mutex<Value>,
    pub muted: std::sync::atomic::AtomicBool,
}

pub fn targets(directory: &Value) -> Vec<Value> {
    let mut list = Vec::new();
    for row in directory["friendships"].as_array().into_iter().flatten() {
        let peer = &row["peer"];
        if row["canSend"] != true || !peer["id"].as_str().is_some_and(asset_id) {
            continue;
        }
        let name = peer["nickname"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .or(peer["username"].as_str())
            .unwrap_or("好友");
        list.push(json!({"peerId":peer["id"],"label":name}));
    }
    for row in directory["groups"].as_array().into_iter().flatten() {
        if row["conversationId"]
            .as_str()
            .and_then(crate::chat::group_id)
            .is_some()
        {
            list.push(json!({"groupId":row["conversationId"],"label":row["name"]}));
        }
    }
    list
}

pub fn same(a: &Value, b: &Value) -> bool {
    a["peerId"] == b["peerId"] && a["groupId"] == b["groupId"]
}

pub fn foreground(app: &AppHandle) -> Value {
    if app
        .get_webview_window("games")
        .is_some_and(|w| w.is_focused().unwrap_or(false))
    {
        return app.state::<Room>().target.lock().unwrap().clone();
    }
    Value::Null
}

pub fn open(app: &AppHandle, target: Value) -> tauri::Result<()> {
    *app.state::<Room>().target.lock().unwrap() = target;
    if let Some(w) = app.get_webview_window("games") {
        w.unminimize()?;
        w.show()?;
        w.set_focus()?;
        return w.emit("game-route", ());
    }
    let w = WebviewWindowBuilder::new(app, "games", WebviewUrl::App("ui/games.html".into()))
        .title("醒酒器 · 小游戏")
        .inner_size(462., 636.)
        .min_inner_size(320., 360.)
        .resizable(true)
        .visible(false)
        .on_navigation(|url| {
            matches!(
                (url.scheme(), url.host_str()),
                ("tauri", Some("localhost")) | ("http" | "https", Some("tauri.localhost"))
            ) && url.port().is_none()
                && url.username().is_empty()
                && url.password().is_none()
                && url.path() == "/ui/games.html"
        })
        .build()?;
    crate::placement::show(app, &w)
}

pub fn reset(app: &AppHandle) {
    *app.state::<Room>().target.lock().unwrap() = Value::Null;
    app.state::<Room>()
        .muted
        .store(false, std::sync::atomic::Ordering::Relaxed);
    if let Some(w) = app.get_webview_window("games") {
        let _ = w.destroy();
    }
}

#[tauri::command]
pub async fn game_room(
    window: WebviewWindow,
    action: String,
    target: Option<Value>,
) -> Result<Value, String> {
    let app = window.app_handle();
    let room = app.state::<Room>();
    let accounts = app.state::<Accounts>();
    let (owner, _) = accounts.role_identity().ok_or("请先登录")?;
    let token = accounts.role_token(&owner).ok_or("请先登录")?;
    if action == "open" && matches!(window.label(), "chat" | "pet" | "bubble") {
        open(app, target.unwrap_or_default()).map_err(|e| e.to_string())?;
        return Ok(Value::Null);
    }
    if window.label() != "games" {
        return Err("请从小游戏窗口操作".into());
    }
    match action.as_str() {
        "route" => {
            let data = app
                .state::<Snapshot>()
                .cached_directory(&token)
                .unwrap_or_default();
            return Ok(
                json!({"target":room.target.lock().unwrap().clone(),"players":targets(&data),
                "canInvite":data["gameInviteVersion"]==1,"owner":owner,
                "muted":room.muted.load(std::sync::atomic::Ordering::Relaxed)}),
            );
        }
        "playing" => *room.target.lock().unwrap() = target.unwrap_or_default(),
        "mute" => room.muted.store(
            target == Some(json!(true)),
            std::sync::atomic::Ordering::Relaxed,
        ),
        _ => return Err("未知操作".into()),
    }
    Ok(Value::Null)
}
