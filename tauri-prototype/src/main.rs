#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod accounts;
mod account_windows;
mod roles;
mod public_catalog;
mod role_cache;
mod role_reference;
mod role_import;
mod action_assets;
mod action_preferences;
mod incoming_actions;
mod chat;
mod chat_sync;
mod chat_push;
mod chat_effects;
mod bubble;
mod notifications;
mod official_notice;
mod timers;
mod context_reminders;
mod social;
mod games;
mod game_plugins;
#[cfg(all(target_os="macos",debug_assertions))]
mod local_plugin_window;
mod game_room;
mod visitor;
mod mcp_codec;
mod mcp_local;
mod mcp_import;
mod lifecycle;
mod updates;
mod window_position;
mod system_state;
mod ambient;
mod quick_settings;
mod webp;
mod desktop_menu;
mod settings_hub;
mod desktop_appearance;
mod placement;
#[cfg(any(target_os = "macos", target_os = "windows", test))]
mod typing_activity;
mod music_audio;
mod drag_motion;
mod audio_capture;
#[cfg(target_os = "macos")]
mod mac_spaces;
#[cfg(target_os = "macos")]
mod mac_keycaps;
#[cfg(target_os = "windows")]
mod windows_typing;

use tauri::{Manager, WebviewWindow};

#[tauri::command]
fn drag_pet(window: WebviewWindow, initial_dx: f64, initial_dy: f64, gesture_id: u32) -> Result<(), String> {
    if window.label() != "pet" || ![initial_dx, initial_dy].iter().all(|v| v.is_finite() && v.abs() <= 4096.) {
        return Err("请从桌宠窗口拖动。".into());
    }
    drag_motion::start(window, (initial_dx, initial_dy), gesture_id).map_err(|err| err.to_string())
}

fn main() {
    if std::env::args_os().nth(1).as_deref()==Some(std::ffi::OsStr::new("--pets-mcp-stdio")){
        mcp_local::stdio();
        return;
    }
    let lifecycle=lifecycle::Plan::current();
    if let Some(code)=lifecycle.as_ref().and_then(lifecycle::supervise){std::process::exit(code);}
    let _instance=if let Some(plan)=&lifecycle{
        match plan.lock_ui(){Ok(Some(file))=>Some(file),Ok(None)=>return,Err(_)=>None}
    }else{None};
    #[cfg(windows)]
    if let Some(plan) = &lifecycle {
        if let Err(error) = plan.repair_legacy_login() {
            eprintln!("prototype login migration: {error}");
        }
    }
    tauri::Builder::default()
        .plugin(tauri::plugin::Builder::<_, ()>::new("pet-context-menu-policy")
            .js_init_script(include_str!("../webview-context-menu.js"))
            .build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![drag_pet,system_state::desktop_system_state,desktop_menu::pet_context_menu,ambient::ambient_ids,ambient::ambient_visual, account_windows::account_window,
            account_windows::account_login, account_windows::account_register, account_windows::profile_get,
            account_windows::profile_update, roles::current_role, roles::list_roles,
            roles::preview_role, roles::select_role, roles::role_picker_window,
            public_catalog::public_roles, public_catalog::public_role_thumbnail,
            public_catalog::install_public_role, roles::remove_cached_role,
            role_reference::download_role_reference, role_reference::download_role_skill,
            role_import::stage_role_import,role_import::confirm_role_import,role_reference::download_action_skill,
            action_assets::open_role_actions,action_assets::actions_roles,action_assets::actions_role,
            action_assets::actions_motion_asset,action_assets::actions_list,action_assets::actions_load,
            action_assets::actions_public,action_assets::try_public_action,action_assets::action_preview_result,action_assets::action_role_thumbnail,action_assets::install_action,action_assets::clear_action,action_assets::try_action,
            action_assets::close_actions,action_assets::private_import,action_preferences::save_action_flags,action_assets::action_scope,action_assets::stage_action,action_assets::save_action,
            action_assets::publish_local_action,action_assets::set_action_visibility,
            action_preferences::action_assembly,action_preferences::save_local_assembly,
            action_preferences::action_music_setting,action_preferences::save_music_action,music_audio::active_music_action,
            incoming_actions::incoming_action_settings,incoming_actions::save_incoming_action,
            incoming_actions::active_incoming_action,incoming_actions::preview_incoming_action,
            action_preferences::save_friend_settings,action_preferences::reminder_action_names,
            desktop_appearance::desktop_resize,desktop_appearance::desktop_window_chrome,desktop_appearance::desktop_drag_popup,desktop_appearance::desktop_controls_visible,desktop_appearance::desktop_popup_resize_info,
            chat::open_pet_chat,chat::chat_window,chat::chat_request,chat::initial_chat_mode,chat::send_desktop_heart,chat::chat_avatar,
            settings_hub::settings_hub,notifications::desk_panel,bubble::bubble_control,bubble::bubble_confirm,timers::timers_control,social::social_request,game_plugins::game_plugin_request,games::pet_game_request,games::pet_game_notices,game_room::game_room,visitor::visitor_control,
            quick_settings::quick_reminders,quick_settings::save_quick_reminders,mcp_local::mcp_control,mcp_import::mcp_confirm,mcp_import::desktop_toast,updates::update_reply,music_audio::music_role_ready])
        .setup(move |app| {
            let accounts = accounts::Accounts::new(std::env::var("PETS_TAURI_API_ORIGIN").ok())
                .map_err(|failure| std::io::Error::other(failure.message))?;
            let role_path = if accounts.is_isolated() { None }
                else { Some(app.path().app_data_dir()?.join("role-selections.json")) };
            let quick_path=role_path.as_ref().and_then(|p|p.parent()).map(|p|p.join("chat-quick-reminders"));
            app.manage(quick_settings::QuickSettings::new(quick_path));
            app.manage(notifications::Center::new(role_path.as_ref().and_then(|p|p.parent()).map(|p|p.join("desktop-notifications"))));
            let assembly_path=role_path.as_ref().and_then(|p|p.parent()).map(|p|p.join("local-action-assemblies"));
            app.manage(action_preferences::LocalPreferences::new(assembly_path));
            let incoming_path=role_path.as_ref().and_then(|p|p.parent()).map(|p|p.join("incoming-actions"));
            app.manage(incoming_actions::Preferences::new(incoming_path));
            let action_path = role_path.as_ref().and_then(|p|p.parent()).map(|p|p.join("action-cache"));
            let position_path=role_path.as_ref().and_then(|p|p.parent()).map(|p|p.join("pet-position.json"));
            app.manage(window_position::WindowPosition::new(position_path));
            let appearance_path=role_path.as_ref().and_then(|p|p.parent()).map(|p|p.join("desktop-appearance.json"));
            app.manage(desktop_appearance::Appearance::new(appearance_path));
            app.manage(settings_hub::SyncHealth::default());
            app.manage(system_state::Desktop::default());
            let mcp_path=role_path.as_ref().and_then(|p|p.parent()).map(|p|p.join("mcp-prefs"));
            let role_path_for_timers=role_path.as_ref().and_then(|p|p.parent()).map(|p|p.join("personal-reminders"));
            app.manage(roles::Roles::new(role_path).map_err(std::io::Error::other)?);
            app.manage(action_assets::Actions::new(action_path).map_err(std::io::Error::other)?);
            app.manage(music_audio::MusicAudio::default());
            app.manage(action_assets::PublicPreview::default());
            app.manage(accounts);
            app.manage(mcp_local::Mcp::new(mcp_path));
            app.manage(mcp_import::Confirm::default());
            app.manage(mcp_import::Toast::default());
            app.manage(updates::Update::default());
            tauri::async_runtime::spawn(mcp_local::watch(app.handle().clone()));
            app.manage(chat_sync::Snapshot::default());
            let chat_cache_path=role_path_for_timers.as_ref().and_then(|p|p.parent()).map(|p|p.join("chat-cache-v1"));
            app.manage(chat::cache::Cache::new(chat_cache_path));
            app.manage(ambient::Warm::default());
            tauri::async_runtime::spawn(ambient::run(app.handle().clone()));
            app.manage(chat::View::default());
            app.manage(bubble::Bubbles::default());
            app.manage(social::Photo::default());
            app.manage(game_room::Room::default());
            app.manage(games::Notices::default());
            app.manage(visitor::Visitor::default());
            tauri::async_runtime::spawn(visitor::run(app.handle().clone()));
            let timers_path=role_path_for_timers;
            app.manage(timers::Timers::new(timers_path));
            tauri::async_runtime::spawn(timers::run(app.handle().clone()));
            tauri::async_runtime::spawn(bubble::run(app.handle().clone()));
            app.manage(account_windows::Requests::default());
            app.manage(role_import::Imports::default());
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            let window = app.get_webview_window("pet").expect("prototype window");
            #[cfg(target_os = "macos")]
            mac_spaces::configure_pet(&window);
            desktop_appearance::restore_pet(&window);
            window_position::restore(&window);
            desktop_menu::setup(app, &window, lifecycle.clone())?;
            system_state::start(window);
            let restoring = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                restoring.state::<accounts::Accounts>().restore().await;
                roles::refresh(&restoring);
                tauri::async_runtime::spawn(updates::watch(restoring.clone()));
                chat_sync::run(restoring).await;
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("launching Tauri desktop prototype");
}

#[cfg(target_os = "macos")]
mod mac_typing {
    use crate::typing_activity::{self,TypingActivity};
    use std::{thread, time::{Duration, Instant}};
    use tauri::{Emitter, Runtime, WebviewWindow};

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventSourceCounterForEventType(state: i32, event: u32) -> u32;
    }

    pub fn start<R: Runtime>(window: WebviewWindow<R>) {
        thread::spawn(move || {
            loop {
                let epoch=typing_activity::wait_active();
                let mut previous = unsafe { CGEventSourceCounterForEventType(1, 10) };
                let mut activity = TypingActivity::default();
                while typing_activity::current(epoch) {
                    typing_activity::wait_poll(epoch,Duration::from_millis(150));
                    if !typing_activity::current(epoch){break;}
                    let count = unsafe { CGEventSourceCounterForEventType(1, 10) };
                    let delta = count.checked_sub(previous).unwrap_or(0);
                    previous = count;
                    if let Some(next) = activity.update(Instant::now(), true, delta as usize) {
                        if window.emit("prototype-typing", next).is_err() { return; }
                    }
                }
                if window.emit("prototype-typing",false).is_err(){return;}
            }
        });
    }
}
