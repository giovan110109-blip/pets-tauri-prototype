use tauri::{AppHandle, Manager, PhysicalPosition, WebviewWindow};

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
    let x = if right >= w + gap || (left < w + gap && right >= left) {
        px + pw + gap
    } else {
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
    // A disappearing monitor should not prevent an otherwise usable window from opening.
    if let Err(error) = position(app, popup) {
        eprintln!("prototype popup position: {error}");
    }
    popup.show()?;
    popup.set_focus()
}
