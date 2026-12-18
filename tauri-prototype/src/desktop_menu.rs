use std::sync::{Mutex, atomic::{AtomicBool, Ordering}};
use tauri::{
    image::Image,
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::TrayIconBuilder,
    App, AppHandle, Emitter, Manager, WebviewWindow,
};
use tauri_plugin_opener::OpenerExt;

use crate::{
    account_windows,
    accounts::Accounts,
    action_assets::{self, Actions},
    chat,
    lifecycle::Plan,
    mcp_import, mcp_local,
    roles::{self, Roles},
    timers, updates,
};

const TRAY: &str = "pets-tauri-test";
type UpdateItem = MenuItem<tauri::Wry>;
#[derive(Default)]
struct UpdateItems {
    tray: Option<UpdateItem>,
    context: Option<UpdateItem>,
}

struct Settings {
    lifecycle: Option<Plan>,
    extras: bool,
    passthrough: AtomicBool,
    tray_unread: AtomicBool,
    update_items: Mutex<UpdateItems>,
}
fn active(app: &AppHandle) -> (Option<String>, String) {
    let account = app.state::<Accounts>().role_identity();
    let id = app.state::<Roles>().active(
        account
            .as_ref()
            .map(|(id, role)| (id.as_str(), role.as_deref())),
    );
    (account.map(|(id, _)| id), id)
}

pub(crate) fn startup_flags(app:&AppHandle)->(Option<bool>,Option<bool>){
    let config=app.state::<Settings>();
    (config.lifecycle.as_ref().and_then(|plan|plan.login_enabled().ok()),config.lifecycle.as_ref().map(Plan::enabled))
}
fn menu(app: &AppHandle) -> tauri::Result<(Menu<tauri::Wry>, Option<UpdateItem>)> {
    let config = app.state::<Settings>();
    let visible = app
        .get_webview_window("pet")
        .is_some_and(|pet| pet.is_visible().unwrap_or(false));
    let (owner, role) = active(app);
    let name = app
        .state::<Roles>()
        .visual(&role)
        .ok()
        .and_then(|v| v["displayName"].as_str().map(str::to_owned))
        .unwrap_or_else(|| "桌宠".into());
    let item = |id: &str, label: &str| MenuItem::with_id(app, id, label, true, None::<&str>);
    let root = Menu::new(app)?;
    root.append(&item(
        "toggle",
        &format!("{}{name}", if visible { "隐藏" } else { "显示" }),
    )?)?;
    if let Some(owner) = owner.as_deref() {
        root.append(&item("desk-panel", "桌面快捷面板…")?)?;
        root.append(&item("chat", "桌宠聊天")?)?;
        root.append(&item("games", "小游戏…")?)?;
        root.append(&item("roles", "角色选择…")?)?;
        let actions = Submenu::new(app, "动作", true)?;
        let equipped = app
            .state::<crate::action_preferences::LocalPreferences>()
            .read(owner, &role)
            .unwrap_or_default();
        for (id, name) in app.state::<Actions>().desktop_menu(owner, &role, &equipped) {
            actions.append(&item(&format!("pet-action/{owner}/{role}/{id}"), &name)?)?;
        }
        actions.append(&item("actions", "打开动作库…")?)?;
        root.append(&actions)?;
    }
    root.append(&PredefinedMenuItem::separator(app)?)?;
    if let Some(name) = app.state::<Accounts>().menu_name() {
        let accounts = Submenu::with_items(
            app,
            format!("账号 · {name}"),
            true,
            &[
                &item("profile", "个人资料…")?,
                &item("account", "切换账号…")?,
                &item("logout", "退出登录")?,
            ],
        )?;
        root.append(&accounts)?;
        root.append(&item("timers", "我的定时提醒…")?)?;
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        root.append(&item("mcp-settings", "本机 MCP…")?)?;
    } else {
        root.append(&item("account", "登录桌宠账号…")?)?;
    }
    let login = config
        .lifecycle
        .as_ref()
        .and_then(|plan| plan.login_enabled().ok());
    let login = CheckMenuItem::with_id(
        app,
        "login-start",
        "开机自启",
        login.is_some(),
        login == Some(true),
        None::<&str>,
    )?;
    let recover = CheckMenuItem::with_id(
        app,
        "recover",
        "崩溃后自动恢复",
        config.lifecycle.is_some(),
        config.lifecycle.as_ref().is_some_and(Plan::enabled),
        None::<&str>,
    )?;
    let controls_visible = app
        .state::<crate::desktop_appearance::Appearance>()
        .controls_visible();
    let controls = CheckMenuItem::with_id(
        app,
        "toggle-pet-controls",
        "显示底部按钮",
        true,
        controls_visible,
        None::<&str>,
    )?;
    let preferences = Submenu::with_items(app, "设置", true, &[&controls, &login, &recover])?;
    #[cfg(target_os = "macos")]
    preferences.append(&CheckMenuItem::with_id(
        app, "cross-app-keycaps", "跨应用按键落砖", true,
        crate::mac_keycaps::enabled(), None::<&str>,
    )?)?;
    #[cfg(target_os = "windows")]
    preferences.append(&CheckMenuItem::with_id(
        app, "cross-app-keycaps", "跨应用按键落砖", true,
        app.state::<crate::desktop_appearance::Appearance>().cross_app_keycaps(), None::<&str>,
    )?)?;
    preferences.insert(&item("settings-hub","全部设置…")?,0)?;
    root.append(&preferences)?;
    let update_item = if updates::available() {
        let (label, enabled) = updates::menu_state(app).presentation();
        let entry = MenuItem::with_id(app, "check-update", label, enabled, None::<&str>)?;
        root.append(&entry)?;
        Some(entry)
    } else {
        None
    };
    if config.extras {
        let passthrough = CheckMenuItem::with_id(
            app,
            "passthrough",
            "点击穿透",
            true,
            config.passthrough.load(Ordering::Relaxed),
            None::<&str>,
        )?;
        root.append(&Submenu::with_items(
            app,
            "实验工具",
            true,
            &[&passthrough],
        )?)?;
    }
    root.append(&item("about", "关于醒酒器")?)?;
    root.append(&item("quit", "退出")?)?;
    Ok((root, update_item))
}

pub(crate) fn refresh_update(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let settings = handle.state::<Settings>();
        let (tray, context) = {
            let items = settings.update_items.lock().unwrap();
            (items.tray.clone(), items.context.clone())
        };
        let (label, enabled) = updates::menu_state(&handle).presentation();
        for item in [tray, context].into_iter().flatten() {
            let _ = item.set_text(&label);
            let _ = item.set_enabled(enabled);
        }
    });
}

pub fn refresh(app: &AppHandle) {
    if let Some(tray) = app.tray_by_id(TRAY) {
        if let Ok((current, update_item)) = menu(app) {
            if tray.set_menu(Some(current)).is_ok() {
                app.state::<Settings>().update_items.lock().unwrap().tray = update_item;
                refresh_update(app);
            }
        }
    }
}

#[tauri::command]
pub async fn pet_context_menu(window: WebviewWindow) -> Result<(), String> {
    if window.label() != "pet" || !window.is_visible().unwrap_or(false) {
        return Err("请从桌宠打开菜单。".into());
    }
    let app = window.app_handle();
    let (current, update_item) = menu(app).map_err(|e| e.to_string())?;
    app.state::<Settings>().update_items.lock().unwrap().context = update_item;
    refresh_update(app);
    window.popup_menu(&current).map_err(|e| e.to_string())
}

pub(crate) async fn dispatch(app: AppHandle, id: String) -> tauri::Result<()> {
    let Some(window) = app.get_webview_window("pet") else {
        return Ok(());
    };
    let settings = app.state::<Settings>();
    match id.as_str() {
        "toggle" => {
            let show = !window.is_visible()?;
            if show {
                window.show()?;
            } else {
                window.hide()?;
                crate::music_audio::on_hide(&app);
            }
            #[cfg(any(target_os="macos",target_os="windows"))]
            crate::typing_activity::visible(show);
            window.emit("prototype-visible", show)?;
            refresh(&app);
        }
        "toggle-pet-controls" => {
            if let Err(error) = app.state::<crate::desktop_appearance::Appearance>().toggle_controls(&window) {
                mcp_import::toast(&app,&error,"warning");
            }
            refresh(&app);
        }
        #[cfg(target_os = "macos")]
        "cross-app-keycaps" => {
            let handle = app.clone();
            app.run_on_main_thread(move || {
                use crate::{desktop_appearance::Appearance, mac_keycaps};
                let prefs = handle.state::<Appearance>();
                let result = if mac_keycaps::enabled() {
                    mac_keycaps::stop(&window);
                    prefs.set_cross_app_keycaps(false)
                } else if !mac_keycaps::request_permission() {
                    Err("请在「隐私与安全性 → 输入监控」允许桌宠，再开启跨应用按键落砖。".into())
                } else {
                    match mac_keycaps::start_if_allowed(window.clone()) {
                        Ok(true) => prefs.set_cross_app_keycaps(true),
                        Ok(false) => Err("输入监控授权尚未生效，请稍后重试。".into()),
                        Err(error) => Err(error.into()),
                    }
                };
                if let Err(error) = result {
                    mcp_import::toast(&handle, &error, "warning");
                }
                refresh(&handle);
                if let Some(w)=handle.get_webview_window("settings-hub"){let _=w.emit("settings-health",());}
            })?;
        }
        #[cfg(target_os = "windows")]
        "cross-app-keycaps" => {
            let prefs = app.state::<crate::desktop_appearance::Appearance>();
            let enabled = !prefs.cross_app_keycaps();
            match prefs.set_cross_app_keycaps(enabled) {
                Ok(()) if !enabled => window.emit("prototype-keycaps-clear", ())?,
                Ok(()) => {}
                Err(error) => mcp_import::toast(&app, &error, "warning"),
            }
            refresh(&app);
        }
        "account" => account_windows::open_account(&app, None)?,
        "profile" => account_windows::open_profile(&app)?,
        "desk-panel" => crate::notifications::open(&app)?,
        "chat" => chat::open(&app)?,
        "games" => crate::game_room::open(&app,serde_json::Value::Null)?,
        "roles" => roles::open(&app)?,
        "actions" => action_assets::open(&app, active(&app).1)?,
        "timers" => timers::open(&app)?,
        "mcp-settings" => mcp_local::open(&app)?,
        "logout" => {
            if let Some(profile) = app.get_webview_window("profile") {
                let _ = profile.close();
            }
            if let Some(account) = app.get_webview_window("account") {
                let _ = account.close();
            }
            chat::reset(&app);
            app.state::<Accounts>().logout().await;
            set_chat_tray_unread(&app,false,None);
            updates::account_changed(&app);
            roles::refresh(&app);
        }
        "login-start" => {
            if let Some(plan) = &settings.lifecycle {
                if let Ok(old) = plan.login_enabled() {
                    if let Err(error) = plan.login_set(!old) {
                        eprintln!("prototype login: {error}");
                    }
                }
            }
            refresh(&app);
        }
        "recover" => {
            if let Some(plan) = &settings.lifecycle {
                if let Err(error) = plan.set(!plan.enabled()) {
                    eprintln!("prototype recovery: {error}");
                }
            }
            refresh(&app);
        }
        "passthrough" if settings.extras => {
            let next = !settings.passthrough.load(Ordering::Relaxed);
            window.set_ignore_cursor_events(next)?;
            settings.passthrough.store(next, Ordering::Relaxed);
            refresh(&app);
        }
        "settings-hub" => crate::settings_hub::open(&app)?,
        "check-update" if updates::available() => {
            let state=updates::menu_state(&app);
            if state.presentation().1 {
                tauri::async_runtime::spawn(updates::run(app.clone(),state));
            }
        }
        "about" => {
            if app
                .opener()
                .open_url("https://www.giovan.cn", None::<&str>)
                .is_err()
            {
                mcp_import::toast(&app, "无法打开默认浏览器。", "warning");
            }
        }
        "quit" => {
            mcp_local::clear(&app);
            app.exit(0);
        }
        _ => {
            let parts = id.split('/').collect::<Vec<_>>();
            if let ["pet-action", owner, role, action] = parts.as_slice() {
                let (current, current_role) = active(&app);
                if current.as_deref() == Some(*owner)
                    && current_role == *role
                    && window.is_visible().unwrap_or(false)
                {
                    match app.state::<Actions>().owned_visual(owner, role, action) {
                        Ok(visual) => window.emit("prototype-play-action", visual)?,
                        Err(error) => mcp_import::toast(&app, &error, "warning"),
                    }
                }
            }
        }
    }
    Ok(())
}

const TRAY_PNG:&[u8]=include_bytes!("../icons/tray.png");
fn unread_tray_pixels(base:&Image<'_>)->Image<'static>{
    // Rasterize at 2x. Supersampled edges stay clean when macOS/Explorer scale the icon.
    use image::{Rgba,RgbaImage,imageops::FilterType};
    let source=RgbaImage::from_raw(base.width(),base.height(),base.rgba().to_vec()).expect("embedded tray RGBA");
    let (w,h)=(base.width()*2,base.height()*2);
    let base=image::imageops::resize(&source,w*2,h*2,FilterType::Lanczos3);
    let mut badge=base;
    let (cx,cy)=(w as f64*1.63,h as f64*0.39);
    let outer=w.min(h) as f64*0.32;
    let inner=outer*0.68;
    for (x,y,pixel) in badge.enumerate_pixels_mut(){
        let distance=((x as f64+0.5-cx).powi(2)+(y as f64+0.5-cy).powi(2)).sqrt();
        if distance<=inner{*pixel=Rgba([225,22,43,255]);}
        else if distance<=outer{*pixel=Rgba([255,251,247,255]);}
    }
    Image::new_owned(image::imageops::resize(&badge,w,h,FilterType::Lanczos3).into_raw(),w,h)
}
pub(crate) fn set_chat_tray_unread(app:&AppHandle,unread:bool,token:Option<&str>){
    #[cfg(any(target_os="macos",target_os="windows"))]
    {
        let handle=app.clone();
        let token=token.map(str::to_owned);
        let _=app.run_on_main_thread(move||{
            if unread {
                let accounts=handle.state::<Accounts>();
                let current=accounts.role_identity().and_then(|(owner,_)|accounts.role_token(&owner));
                if token.is_none()||current!=token{return;}
            }
            let Some(state)=handle.try_state::<Settings>() else{return;};
            if state.tray_unread.load(Ordering::Relaxed)==unread{return;}
            let Some(tray)=handle.tray_by_id(TRAY) else{return;};
            let Ok(icon)=Image::from_bytes(TRAY_PNG)else{return;};
            let icon=if unread{unread_tray_pixels(&icon)}else{icon};
            // Existing branded icon is full-color, not a macOS template. Keep the badge red.
            if tray.set_icon(Some(icon)).is_ok(){state.tray_unread.store(unread,Ordering::Relaxed);}
        });
    }
    #[cfg(not(any(target_os="macos",target_os="windows")))]
    let _=(app,unread,token);
}

#[cfg(test)]
#[test]
fn tray_unread_dot_is_red_at_top_right_and_leaves_brand_intact(){
    let base=Image::from_bytes(TRAY_PNG).unwrap();
    let icon=unread_tray_pixels(&base);
    assert_eq!((icon.width(),icon.height()),(base.width()*2,base.height()*2));
    let pixel=|x:u32,y:u32|&icon.rgba()[((y*icon.width()+x)*4) as usize..][..4];
    let (x,y)=((icon.width() as f64*0.815) as u32,(icon.height() as f64*0.195) as u32);
    let red=pixel(x,y);
    assert!(red[0]>200&&red[1]<38&&red[2]<65&&red[3]>250);
    let border=pixel(x,y+6);
    assert!(border[0]>210&&border[1]>180&&border[2]>170);
    let source=image::RgbaImage::from_raw(base.width(),base.height(),base.rgba().to_vec()).unwrap();
    let clean=image::imageops::resize(&source,icon.width(),icon.height(),image::imageops::FilterType::Lanczos3);
    for (x,y) in [(5,22),(22,30),(35,31)]{
        assert!(pixel(x,y).iter().zip(clean.get_pixel(x,y).0).all(|(patched,original)|patched.abs_diff(original)<=10));
    }
}
pub fn setup(app: &App, window: &WebviewWindow, lifecycle: Option<Plan>) -> tauri::Result<()> {
    let extras = cfg!(debug_assertions) && std::env::var("PETS_TAURI_EXPERIMENT_TOOLS").ok().as_deref() == Some("1");
    app.manage(Settings {
        lifecycle,
        extras,
        passthrough: AtomicBool::new(false),
        tray_unread: AtomicBool::new(false),
        update_items: Mutex::new(UpdateItems::default()),
    });
    #[cfg(target_os = "macos")]
    {
        crate::mac_typing::start(window.clone());
        if app.state::<crate::desktop_appearance::Appearance>().cross_app_keycaps() {
            if let Err(error) = crate::mac_keycaps::start_if_allowed(window.clone()) {
                eprintln!("prototype keycaps: {error}");
            }
        }
    }
    #[cfg(target_os = "windows")]
    crate::windows_typing::start(window.clone());
    let (tray_menu, update_item) = menu(app.handle())?;
    app.state::<Settings>().update_items.lock().unwrap().tray = update_item;
    TrayIconBuilder::with_id(TRAY)
        .icon(Image::from_bytes(TRAY_PNG)?)
        .tooltip("醒酒器桌宠")
        .menu(&tray_menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| {
            let app = app.clone();
            let id = event.id().as_ref().to_owned();
            tauri::async_runtime::spawn(async move {
                if let Err(err) = dispatch(app, id).await {
                    eprintln!("prototype menu: {err}");
                }
            });
        })
        .build(app)?;
    Ok(())
}
