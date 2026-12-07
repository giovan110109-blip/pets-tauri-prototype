use serde::{Deserialize, Serialize};
use std::{fs, io::Write, path::{Path, PathBuf}, sync::Mutex};
use tauri::{Emitter, LogicalSize, Manager, PhysicalPosition, WebviewWindow};

const PET_WIDTH: f64 = 176.0;
const PET_HEIGHT: f64 = 216.0;
const CHAT_DEFAULT: (f64, f64) = (424.0, 536.0);
const CHAT_MIN: (f64, f64) = (350.0, 406.0);
const CHAT_MAX: (f64, f64) = (980.0, 1000.0);

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(default)]
struct Preferences {
    controls_visible: bool,
    pet_scale: f64,
    chat_size: (f64, f64),
}

impl Default for Preferences {
    fn default() -> Self { Self { controls_visible: true, pet_scale: 1.0, chat_size: CHAT_DEFAULT } }
}

pub struct Appearance { file: Option<PathBuf>, value: Mutex<Preferences> }

fn load(path: &Path) -> Option<Preferences> {
    let bytes = crate::mcp_local::safe_read(path, 2048, false).ok()?;
    let mut prefs: Preferences = serde_json::from_slice(&bytes).ok()?;
    prefs.pet_scale = prefs.pet_scale.clamp(0.75, 2.0);
    prefs.chat_size.0 = prefs.chat_size.0.clamp(CHAT_MIN.0, CHAT_MAX.0);
    prefs.chat_size.1 = prefs.chat_size.1.clamp(CHAT_MIN.1, CHAT_MAX.1);
    Some(prefs)
}

fn save(path: &Path, value: &Preferences) -> std::io::Result<()> {
    let parent = path.parent().ok_or(std::io::ErrorKind::InvalidInput)?;
    fs::create_dir_all(parent)?;
    let mut tmp = tempfile::Builder::new().prefix(".appearance-").tempfile_in(parent)?;
    tmp.write_all(&serde_json::to_vec(value)?)?;
    tmp.as_file().sync_all()?;
    tmp.persist(path)?;
    Ok(())
}

impl Appearance {
    pub fn new(file: Option<PathBuf>) -> Self {
        Self { value: Mutex::new(file.as_deref().and_then(load).unwrap_or_default()), file }
    }
    fn set(&self, change: impl FnOnce(&mut Preferences)) -> Result<(), String> {
        let mut value = self.value.lock().map_err(|_| "外观设置暂不可用。")?;
        let mut next = *value;
        change(&mut next);
        if let Some(path) = &self.file { save(path, &next).map_err(|_| "无法保存外观设置。")?; }
        *value = next;
        Ok(())
    }
    pub fn controls_visible(&self) -> bool { self.value.lock().map(|p|p.controls_visible).unwrap_or(true) }
    pub fn toggle_controls(&self, window: &WebviewWindow) -> Result<(), String> {
        self.set(|p|p.controls_visible = !p.controls_visible)?;
        window.emit("prototype-controls-visible", self.controls_visible()).map_err(|e|e.to_string())
    }
    pub fn chat_size(&self) -> (f64, f64) { self.value.lock().map(|p|p.chat_size).unwrap_or(CHAT_DEFAULT) }
}

fn dimensions(pet: bool, w: f64, h: f64, screen: (f64, f64)) -> (f64, f64) {
    if pet {
        let s = (w/PET_WIDTH).clamp(0.75, 2.0).min(screen.0/PET_WIDTH).min(screen.1/PET_HEIGHT);
        (PET_WIDTH*s, PET_HEIGHT*s)
    } else {
        (w.clamp(CHAT_MIN.0, CHAT_MAX.0).min(screen.0), h.clamp(CHAT_MIN.1, CHAT_MAX.1).min(screen.1))
    }
}

fn resize(window: &WebviewWindow, width: f64, height: f64) -> tauri::Result<(f64, f64)> {
    let dpi = window.scale_factor()?;
    let area = window.current_monitor()?.or(window.primary_monitor()?).map(|m| *m.work_area());
    let screen = area.map(|a| (a.size.width as f64/dpi, a.size.height as f64/dpi)).unwrap_or((4096.,4096.));
    let (w,h) = dimensions(window.label()=="pet", width, height, screen);
    if let Some(work) = area {
        let old = window.outer_position()?;
        let x = old.x.clamp(work.position.x, work.position.x + work.size.width.saturating_sub((w*dpi).round() as u32) as i32);
        let y = old.y.clamp(work.position.y, work.position.y + work.size.height.saturating_sub((h*dpi).round() as u32) as i32);
        if x!=old.x || y!=old.y { window.set_position(PhysicalPosition::new(x,y))?; }
    }
    window.set_size(LogicalSize::new(w,h))?;
    Ok((w,h))
}

pub fn restore_pet(window: &WebviewWindow) {
    let size = window.state::<Appearance>().value.lock().map(|p|p.pet_scale).unwrap_or(1.0);
    if size != 1.0 { let _ = resize(window, PET_WIDTH*size, PET_HEIGHT*size); }
}

pub fn fit_chat(window: &WebviewWindow) {
    let (w,h) = window.state::<Appearance>().chat_size();
    let _ = resize(window,w,h);
}

#[tauri::command]
pub fn desktop_controls_visible(window: WebviewWindow) -> Option<bool> {
    (window.label()=="pet").then(||window.state::<Appearance>().controls_visible())
}

#[tauri::command]
pub async fn desktop_resize(window: WebviewWindow, width: f64, height: f64, save_size: bool) -> Result<(), String> {
    if !matches!(window.label(),"pet"|"chat") || !width.is_finite() || !height.is_finite() || !window.is_visible().unwrap_or(false) {
        return Err("不能调整这个窗口。".into());
    }
    let pet = window.label()=="pet";
    if pet { crate::window_position::user_drag(window.app_handle()); }
    let (w,h) = resize(&window,width,height).map_err(|e|e.to_string())?;
    if save_size {
        window.state::<Appearance>().set(|p|if pet { p.pet_scale = w/PET_WIDTH; } else { p.chat_size = (w,h); })?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pet_locks_aspect_and_chat_keeps_independent_dimensions_with_screen_bounds() {
        assert_eq!(dimensions(true, 264., 900., (900.,900.)), (264.,324.));
        assert_eq!(dimensions(true, 352., 432., (900.,324.)), (264.,324.));
        assert_eq!(dimensions(true, 20., 20., (900.,900.)), (132.,162.));
        assert_eq!(dimensions(false, 300., 500., (900.,900.)), (350.,500.));
        assert_eq!(dimensions(false, 840., 760., (800.,700.)), (800.,700.));
    }
    #[test]
    fn appearance_is_persistent_and_default_layout_keeps_the_controls() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("appearance.json");
        let set = Appearance::new(Some(path.clone()));
        assert!(set.controls_visible());
        set.set(|p|{p.controls_visible=false; p.chat_size=(640.,690.);}).unwrap();
        let reopened=Appearance::new(Some(path));
        assert!(!reopened.controls_visible());
        assert_eq!(reopened.chat_size(),(640.,690.));
    }
}
