use crate::accounts::{Accounts, AvatarInput, Change, Failure};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, LogicalSize, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

#[derive(Default)]
pub struct Requests {
    credentials: AtomicBool,
    profile: AtomicBool,
}

struct Busy<'a>(&'a AtomicBool);
impl<'a> Busy<'a> {
    fn enter(flag: &'a AtomicBool) -> Option<Self> {
        if flag.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).is_ok() {
            Some(Self(flag))
        } else { None }
    }
}
impl Drop for Busy<'_> {
    fn drop(&mut self) { self.0.store(false, Ordering::Release); }
}

fn fail(message: &str) -> Value { json!({ "ok": false, "message": message }) }
fn reply(result: Result<Value, Failure>) -> Value {
    result.unwrap_or_else(|error| fail(&error.message))
}

pub fn open_account(app: &AppHandle, changed: Option<&str>) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window("account") {
        return crate::placement::show(app,&window);
    }
    let path = if let Some(username) = changed {
        let mut url = reqwest::Url::parse("http://localhost/ui/account.html").unwrap();
        url.query_pairs_mut().append_pair("passwordChanged", "1").append_pair("username", username);
        format!("ui/account.html?{}", url.query().unwrap_or_default())
    } else { "ui/account.html".into() };
    let window = build(app, "account", &path, "登录 · 醒酒器桌宠", 382., 326., false)?;
    let handle = app.clone();
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) { handle.state::<Accounts>().cancel_login(); }
    });
    crate::placement::show(app,&window)
}

pub fn open_profile(app: &AppHandle) -> tauri::Result<()> {
    if !app.state::<Accounts>().signed_in() { return open_account(app, None); }
    if let Some(window) = app.get_webview_window("profile") {
        return crate::placement::show(app,&window);
    }
    let window=build(app, "profile", "ui/profile.html", "个人资料 · 醒酒器桌宠", 398., 500., true)?;
    crate::placement::show(app,&window)
}

fn build(app: &AppHandle, label: &str, path: &str, title: &str, width: f64, height: f64,
    transparent: bool) -> tauri::Result<WebviewWindow> {
    let path_guard = path.split('?').next().unwrap_or_default().to_owned();
    crate::placement::build_business_window(WebviewWindowBuilder::new(app, label, WebviewUrl::App(path.into()))
        .title(title).inner_size(width, height).visible(false).focused(false).decorations(false)
        .resizable(false).transparent(transparent).shadow(false).skip_taskbar(true)
        .on_navigation(move |url| {
            matches!((url.scheme(), url.host_str()),
                ("tauri", Some("localhost")) | ("http" | "https", Some("tauri.localhost"))) &&
                url.port().is_none() && url.username().is_empty() && url.password().is_none() &&
                url.path().trim_start_matches('/') == path_guard
        }), label)
}

#[tauri::command]
pub fn account_window(window: WebviewWindow, action: &str) -> Result<(), String> {
    let label = window.label();
    let err = || "当前窗口无法执行此操作。".to_owned();
    let mode_size = |h| {
        if window.is_maximized().unwrap_or(false)||window.is_fullscreen().unwrap_or(false){return Ok(());}
        if let Some((width,height)) = crate::desktop_appearance::preferred_popup_size(&window) {
            window.set_size(LogicalSize::new(width,height))
        } else { window.set_size(LogicalSize::new(382.,h)) }
    };
    let res = match (label, action) {
        ("account" | "profile", "close") => window.close(),
        ("account" | "profile", "drag") => window.start_dragging(),
        ("account", "register") => mode_size(458.).and_then(|_|crate::placement::position(window.app_handle(),&window)),
        ("account", "login") => mode_size(326.).and_then(|_|crate::placement::position(window.app_handle(),&window)),
        _ => return Err(err()),
    };
    res.map_err(|_| err())
}

#[tauri::command]
pub async fn account_login(window: WebviewWindow, username: String, password: String) -> Value {
    let accounts = window.state::<Accounts>();
    let requests = window.state::<Requests>();
    if window.label() != "account" { return fail("请在登录窗口操作。"); }
    let Some(_busy) = Busy::enter(&requests.credentials) else { return fail("请等待上一项操作完成。"); };
    reply(accounts.login(&username, &password).await.map(|()| {
        crate::updates::account_changed(window.app_handle());
        crate::chat::reset(window.app_handle());
        crate::roles::refresh(window.app_handle());
        json!({ "ok": true })
    }))
}

#[tauri::command]
pub async fn account_register(window: WebviewWindow, username: String, nickname: String, password: String, avatar: AvatarInput) -> Value {
    let accounts = window.state::<Accounts>();
    let requests = window.state::<Requests>();
    if window.label() != "account" { return fail("请在注册窗口操作。"); }
    let Some(_busy) = Busy::enter(&requests.credentials) else { return fail("请等待上一项操作完成。"); };
    reply(accounts.register(&username, &nickname, &password, avatar).await.map(|()| json!({ "ok": true })))
}

#[tauri::command]
pub async fn profile_get(window: WebviewWindow) -> Value {
    let accounts = window.state::<Accounts>();
    if window.label() != "profile" { return fail("请从个人资料窗口查看。"); }
    reply(accounts.profile().await)
}

#[tauri::command]
pub async fn profile_update(window: WebviewWindow, field: String, value: Option<String>, old_password: Option<String>, avatar: Option<AvatarInput>) -> Value {
    let accounts = window.state::<Accounts>();
    let requests = window.state::<Requests>();
    if window.label() != "profile" { return fail("请在个人资料窗口操作。"); }
    let Some(_busy) = Busy::enter(&requests.profile) else { return fail("请等待上一项操作完成。"); };
    let change = match field.as_str() {
        "nickname" => Change::Nickname, "bio" => Change::Bio, "avatar" => Change::Avatar, "password" => Change::Password,
        _ => return fail("个人资料项目无效。"),
    };
    match accounts.update(change, value, old_password, avatar).await {
        Ok(Some(username)) => {
            crate::chat::reset(window.app_handle());
            crate::roles::refresh(window.app_handle());
            let _ = open_account(window.app_handle(), Some(&username));
            let _ = window.close();
            json!({ "ok": true })
        }
        Ok(None) => reply(accounts.profile().await),
        Err(error) => fail(&error.message),
    }
}
