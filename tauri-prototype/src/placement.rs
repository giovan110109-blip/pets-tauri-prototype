use tauri::{AppHandle, Manager, PhysicalPosition, WebviewWindow, WebviewWindowBuilder};

/// Ordinary business windows use the same native caption as the games window.
pub(crate) fn build_business_window<'a,M: Manager<tauri::Wry>>(
    window:WebviewWindowBuilder<'a,tauri::Wry,M>, label:&str,
)->tauri::Result<WebviewWindow>{
    #[cfg(target_os="macos")]
    {
        let (width,height)=crate::desktop_appearance::popup_min(label).unwrap_or((330.,136.));
        let window=window.decorations(true).min_inner_size(width,height)
            .initialization_script("Object.defineProperty(window,'__PET_NATIVE_TITLEBAR__',{value:true})");
        if label=="desk-panel"{
            // Keep the existing small floating panel; the larger views restore the system caption.
            window.resizable(false).title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true).build()
        }else{
            // In this Tauri version Transparent opts out of FullSizeContentView.
            // Give that separate content area an opaque system caption before showing it.
            let window=window.resizable(true).minimizable(true).maximizable(true).shadow(true)
                .transparent(false).hidden_title(false).title_bar_style(tauri::TitleBarStyle::Transparent).build()?;
            with_mac_window(&window,|native|native.setTitlebarAppearsTransparent(false))?;
            Ok(window)
        }
    }
    #[cfg(target_os="windows")]
    {
        let business=label!="desk-panel";
        let (width,height)=crate::desktop_appearance::popup_min(label).unwrap_or((330.,136.));
        window.decorations(business).resizable(business).minimizable(business).maximizable(business)
            .shadow(business).transparent(!business).min_inner_size(width,height)
            .initialization_script("Object.defineProperty(window,'__PET_NATIVE_TITLEBAR__',{value:'windows'})").build()
    }
    #[cfg(not(any(target_os="macos",target_os="windows")))]
    {let _=label;window.build()}
}

#[cfg(any(target_os="macos",target_os="windows"))]
fn desk_caption(page:&str)->&'static str{
    match page{
        "center"=>"醒酒器 · 通知中心",
        "prefs"=>"醒酒器 · 消息与通知",
        _=>"醒酒器 · 桌面快捷",
    }
}

#[cfg(target_os="windows")]
pub(crate) fn desk_titlebar(window:&WebviewWindow,page:&str)->tauri::Result<()>{
    let business=matches!(page,"center"|"prefs");
    if window.is_decorated()?!=business{
        // Don't close/recreate the panel: keep its selected filter, draft, anchor and normal Esc handling.
        window.set_decorations(business)?;
        window.set_resizable(business)?;
        window.set_minimizable(business)?;
        window.set_maximizable(business)?;
        window.set_shadow(business)?;
    }
    if window.title()?!=desk_caption(page){window.set_title(desk_caption(page))?;}
    Ok(())
}

#[cfg(target_os="macos")]
fn with_mac_window(
    window:&WebviewWindow,
    action:impl FnOnce(&objc2_app_kit::NSWindow)+Send+'static,
)->tauri::Result<()>{
    let handle=window.clone();
    window.run_on_main_thread(move||{
        let Ok(ptr)=handle.ns_window()else{return;};
        // The Tauri window owns the NSWindow; run this action before the cloned handle leaves the main thread.
        if let Some(native)=unsafe{ptr.cast::<objc2_app_kit::NSWindow>().as_ref()}{action(native);}
    })
}

#[cfg(target_os="macos")]
pub(crate) fn desk_titlebar(window:&WebviewWindow, page:&str)->tauri::Result<()>{
    use objc2_app_kit::{NSWindowButton,NSWindowStyleMask,NSWindowTitleVisibility};
    let business=matches!(page,"center"|"prefs");
    if !window.is_fullscreen()?&&window.is_resizable()?!=business{window.set_resizable(business)?;}
    if window.title()?!=desk_caption(page){window.set_title(desk_caption(page))?;}
    with_mac_window(window,move|native|{
        // Only the compact panel draws underneath its one remaining native button.
        let mut style=native.styleMask();
        if style.contains(NSWindowStyleMask::FullSizeContentView)==business{
            style.set(NSWindowStyleMask::FullSizeContentView,!business);
            native.setStyleMask(style);
            native.setTitlebarAppearsTransparent(!business);
            native.setTitleVisibility(if business{NSWindowTitleVisibility::Visible}else{NSWindowTitleVisibility::Hidden});
            native.setOpaque(business);
            native.setHasShadow(business);
        }
        if let Some(close)=native.standardWindowButton(NSWindowButton::CloseButton){close.setHidden(false);}
        for kind in [NSWindowButton::MiniaturizeButton,NSWindowButton::ZoomButton]{
            if let Some(button)=native.standardWindowButton(kind){button.setHidden(!business);}
        }
    })
}

fn side(
    area: (i64, i64, i64, i64),
    pet: (i64, i64, i64, i64),
    popup: (i64, i64),
    gap: i64,
) -> (i64, i64) {
    let (ax, ay, aw, ah) = area;
    let (px, py, pw, ph) = pet;
    let (w, h) = popup;
    let left = px - ax;
    let right = ax + aw - (px + pw);
    let x = if left >= w + gap {
        px - w - gap
    } else if right >= w + gap || right > left {
        px + pw + gap
    } else {
        // If neither side fits, use the larger side and keep the window on screen.
        px - w - gap
    };
    let y = py + (ph - h) / 2;
    (
        x.clamp(ax, ax + (aw - w).max(0)),
        y.clamp(ay, ay + (ah - h).max(0)),
    )
}

pub fn position(app: &AppHandle, popup: &WebviewWindow) -> tauri::Result<()> {
    let Some(pet) = app.get_webview_window("pet") else {
        return Ok(());
    };
    let Some(monitor) = pet.current_monitor()?.or(pet.primary_monitor()?) else {
        return Ok(());
    };
    let area = monitor.work_area();
    let p = pet.outer_position()?;
    let ps = pet.outer_size()?;
    let size = popup.outer_size()?;
    let scale = (monitor.scale_factor() / popup.scale_factor()?).clamp(0.25, 4.0);
    let (x, y) = side(
        (
            area.position.x.into(),
            area.position.y.into(),
            area.size.width.into(),
            area.size.height.into(),
        ),
        (p.x.into(), p.y.into(), ps.width.into(), ps.height.into()),
        (
            (f64::from(size.width) * scale).round() as i64,
            (f64::from(size.height) * scale).round() as i64,
        ),
        (12.0 * monitor.scale_factor()).round() as i64,
    );
    popup.set_position(PhysicalPosition::new(
        x.clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32,
        y.clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32,
    ))
}

pub fn show(app: &AppHandle, popup: &WebviewWindow) -> tauri::Result<()> {
    if popup.is_minimized().unwrap_or(false) { let _=popup.unminimize(); }
    if !popup.is_maximized().unwrap_or(false) && !popup.is_fullscreen().unwrap_or(false) {
        crate::desktop_appearance::restore_popup(popup);
        // A disappearing monitor should not prevent an otherwise usable window from opening.
        if let Err(error) = position(app, popup) { eprintln!("prototype popup position: {error}"); }
    }
    popup.show()?;
    popup.set_focus()
}

#[cfg(test)]
mod tests {
    use super::side;

    const AREA: (i64, i64, i64, i64) = (0, 0, 1200, 800);
    const POPUP: (i64, i64) = (300, 200);
    const GAP: i64 = 12;

    #[test]
    fn prefers_left_even_when_the_right_side_has_more_space() {
        assert_eq!(side(AREA, (400, 300, 80, 80), POPUP, GAP), (88, 240));
    }

    #[test]
    fn exact_fit_on_left_keeps_it_on_left() {
        assert_eq!(side(AREA, (312, 300, 80, 80), POPUP, GAP), (0, 240));
    }

    #[test]
    fn one_pixel_short_on_left_switches_to_right() {
        assert_eq!(side(AREA, (311, 300, 80, 80), POPUP, GAP), (403, 240));
    }

    #[test]
    fn secondary_monitor_keeps_popup_inside_its_own_work_area() {
        assert_eq!(
            side((-1600, 40, 1600, 860), (-600, 850, 100, 50), POPUP, GAP),
            (-912, 700)
        );
    }

    #[test]
    fn neither_side_fits_uses_larger_side_and_clamps_to_edges() {
        let area = (0, 0, 600, 450);
        assert_eq!(side(area, (170, 10, 180, 80), (400, 200), GAP), (200, 0));
        assert_eq!(side(area, (250, 380, 180, 70), (400, 200), GAP), (0, 250));
    }
}
