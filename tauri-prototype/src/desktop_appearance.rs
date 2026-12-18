use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, fs, io::Write, path::{Path, PathBuf}, sync::Mutex};
use tauri::{Emitter, LogicalSize, Manager, PhysicalPosition, WebviewWindow};

const PET_WIDTH: f64 = 176.0;
const PET_HEIGHT: f64 = 216.0;
const CHAT_DEFAULT: (f64, f64) = (424.0, 536.0);
const CHAT_MIN: (f64, f64) = (350.0, 406.0);
const CHAT_MAX: (f64, f64) = (980.0, 1000.0);

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
struct Preferences {
    controls_visible: bool,
    cross_app_keycaps: bool,
    music_reaction:bool,
    prefer_economy:bool,
    pet_scale: f64,
    chat_size: (f64, f64),
    popup_sizes: BTreeMap<String,(f64,f64)>,
}

impl Default for Preferences {
    fn default() -> Self { Self { controls_visible: true, cross_app_keycaps: true, music_reaction:true, prefer_economy:false, pet_scale: 1.0, chat_size: CHAT_DEFAULT, popup_sizes: BTreeMap::new() } }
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

#[cfg(test)]
mod settings_hub_pref_tests {
    use super::*;
    #[test] fn choices_are_independent_and_survive_reopen(){
        let tmp=tempfile::tempdir().unwrap();let file=tmp.path().join("prefs.json");
        let pref=Appearance::new(Some(file.clone())); assert!(pref.music_reaction()); assert!(!pref.prefer_economy());
        pref.set_music_reaction(false).unwrap();pref.set_economy(true).unwrap();
        let loaded=Appearance::new(Some(file));assert!(!loaded.music_reaction());assert!(loaded.prefer_economy());
        #[cfg(any(target_os="macos",target_os="windows"))] assert!(loaded.cross_app_keycaps());
    }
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

// Interactive native popups only, never fullscreen effects or short toasts.
pub(crate) fn popup_min(label: &str) -> Option<(f64,f64)> {
    Some(match label {
        "chat" => CHAT_MIN,
        "account" => (320.,280.),
        "profile" | "roles" | "timers" => (320.,360.),
        "actions" => (350.,390.),
        "settings-hub" => (320.,360.),
        "mcp-settings" | "update-prompt" => (320.,260.),
        "mcp-confirm" => (280.,210.),
        "bubble" => (250.,100.),
        _ => return None,
    })
}
fn popup_max(label: &str) -> (f64,f64) {
    match label { "bubble" => (560.,460.), "mcp-confirm" | "update-prompt" => (720.,680.), _ => CHAT_MAX }
}

impl Appearance {
    pub fn new(file: Option<PathBuf>) -> Self {
        Self { value: Mutex::new(file.as_deref().and_then(load).unwrap_or_default()), file }
    }
    fn set(&self, change: impl FnOnce(&mut Preferences)) -> Result<(), String> {
        let mut value = self.value.lock().map_err(|_| "外观设置暂不可用。")?;
        let mut next = value.clone();
        change(&mut next);
        if let Some(path) = &self.file { save(path, &next).map_err(|_| "无法保存外观设置。")?; }
        *value = next;
        Ok(())
    }
    pub(crate) fn music_reaction(&self)->bool{self.value.lock().map(|p|p.music_reaction).unwrap_or(false)}
    pub(crate) fn prefer_economy(&self)->bool{self.value.lock().map(|p|p.prefer_economy).unwrap_or(false)}
    pub(crate) fn set_music_reaction(&self,on:bool)->Result<(),String>{self.set(|p|p.music_reaction=on)}
    pub(crate) fn set_economy(&self,on:bool)->Result<(),String>{self.set(|p|p.prefer_economy=on)}
    pub fn controls_visible(&self) -> bool { self.value.lock().map(|p|p.controls_visible).unwrap_or(true) }
    pub fn toggle_controls(&self, window: &WebviewWindow) -> Result<(), String> {
        self.set(|p|p.controls_visible = !p.controls_visible)?;
        window.emit("prototype-controls-visible", self.controls_visible()).map_err(|e|e.to_string())
    }
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    pub fn cross_app_keycaps(&self) -> bool {
        self.value.lock().map(|p| p.cross_app_keycaps).unwrap_or(false)
    }
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    pub fn set_cross_app_keycaps(&self, enabled: bool) -> Result<(), String> {
        self.set(|p| p.cross_app_keycaps = enabled)
    }
    fn popup_size(&self, label: &str) -> Option<(f64,f64)> {
        let state=self.value.lock().ok()?;
        if label=="chat" { Some(state.chat_size) } else { state.popup_sizes.get(label).copied() }
    }
    pub(crate) fn layout_size(&self,key:&str)->Option<(f64,f64)>{self.popup_size(key)}
    pub(crate) fn remember_layout(&self,key:&str,size:(f64,f64))->Result<(),String>{
        if self.popup_size(key)==Some(size){return Ok(());}
        self.set(|p|{
            p.popup_sizes.insert(key.to_string(),size);
            if key.starts_with("chat-"){p.chat_size=size;}
        })
    }
    pub fn chat_size(&self) -> (f64, f64) { self.value.lock().map(|p|p.chat_size).unwrap_or(CHAT_DEFAULT) }
}

fn dimensions(label: &str, w: f64, h: f64, screen: (f64, f64)) -> (f64, f64) {
    if label=="pet" {
        let s = (w/PET_WIDTH).clamp(0.75, 2.0).min(screen.0/PET_WIDTH).min(screen.1/PET_HEIGHT);
        (PET_WIDTH*s, PET_HEIGHT*s)
    } else {
        let (min_w,min_h)=popup_min(label).unwrap_or(CHAT_MIN);
        let (max_w,max_h)=popup_max(label);
        (w.clamp(min_w, max_w).min(screen.0), h.clamp(min_h, max_h).min(screen.1))
    }
}

#[derive(Clone, Copy, Debug, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Corner { Nw, Ne, Sw, #[default] Se }

fn anchored_origin(corner: Corner, position: (i32,i32), old: (u32,u32), new: (u32,u32)) -> (i32,i32) {
    let offset = |p: i32, old: u32, new: u32| {
        (i64::from(p) + i64::from(old) - i64::from(new))
            .clamp(i64::from(i32::MIN),i64::from(i32::MAX)) as i32
    };
    (if matches!(corner,Corner::Nw|Corner::Sw) { offset(position.0,old.0,new.0) } else { position.0 },
     if matches!(corner,Corner::Nw|Corner::Ne) { offset(position.1,old.1,new.1) } else { position.1 })
}

fn resize(window: &WebviewWindow, width: f64, height: f64, corner: Corner) -> tauri::Result<(f64, f64)> {
    let dpi = window.scale_factor()?;
    let area = window.current_monitor()?.or(window.primary_monitor()?).map(|m| *m.work_area());
    let screen = area.map(|a| (a.size.width as f64/dpi, a.size.height as f64/dpi)).unwrap_or((4096.,4096.));
    let (w,h) = dimensions(window.label(), width, height, screen);
    let old = window.outer_position()?;
    let before = window.outer_size()?;
    let after = ((w*dpi).round() as u32,(h*dpi).round() as u32);
    let (mut x,mut y) = anchored_origin(corner,(old.x,old.y),(before.width,before.height),after);
    if let Some(work) = area {
        x = x.clamp(work.position.x,work.position.x+work.size.width.saturating_sub(after.0) as i32);
        y = y.clamp(work.position.y,work.position.y+work.size.height.saturating_sub(after.1) as i32);
    }
    window.set_size(LogicalSize::new(w,h))?;
    if window.outer_position().ok().is_none_or(|position| position.x!=x || position.y!=y) {
        window.set_position(PhysicalPosition::new(x,y))?;
    }
    Ok((w,h))
}

pub fn restore_pet(window: &WebviewWindow) {
    let size = window.state::<Appearance>().value.lock().map(|p|p.pet_scale).unwrap_or(1.0);
    if size != 1.0 { let _ = resize(window, PET_WIDTH*size, PET_HEIGHT*size, Corner::Se); }
}

pub fn preferred_popup_size(window: &WebviewWindow) -> Option<(f64,f64)> {
    popup_min(window.label())?;
    window.state::<Appearance>().popup_size(window.label())
}
pub fn restore_popup(window: &WebviewWindow) {
    if window.is_maximized().unwrap_or(false)||window.is_fullscreen().unwrap_or(false){return;}
    if let Some((w,h)) = preferred_popup_size(window) {
        let _ = resize(window,w,h,Corner::Se);
    }
}

#[tauri::command]
pub async fn desktop_drag_popup(window: WebviewWindow) -> Result<(), String> {
    if popup_min(window.label()).is_none() || !window.is_visible().unwrap_or(false) {
        return Err("当前窗口不可拖动。".into());
    }
    window.start_dragging().map_err(|_| "无法拖动窗口。".into())
}

#[tauri::command]
pub fn desktop_popup_resize_info(window: WebviewWindow) -> (bool,bool) {
    (popup_min(window.label()).is_some(), preferred_popup_size(&window).is_some())
}

fn panel_chrome(label:&str,view:Option<&str>)->bool{
    match label {
        "account"|"profile"|"roles"|"actions"|"chat"|"timers"|"mcp-settings"|"settings-hub"|"update-prompt"=>true,
        "desk-panel"=>matches!(view,Some("center"|"prefs")),
        _=>false, // Native games, the pet, actionable bubbles and transient feedback do not use this bridge.
    }
}
#[tauri::command]
pub async fn desktop_window_chrome(window:WebviewWindow,action:&str,view:Option<&str>)->Result<bool,String>{
    if cfg!(any(target_os="macos",target_os="windows")){return Err("此窗口使用系统标题栏。".into());}
    if !panel_chrome(window.label(),view){return Err("此浮层不支持最小化或放大。".into());}
    let maximized=window.is_maximized().map_err(|e|e.to_string())?;
    match action{
        "state"=>Ok(maximized),
        "minimize"=>{
            window.set_minimizable(true).and_then(|_|window.minimize()).map_err(|e|e.to_string())?;
            Ok(maximized)
        },
        "toggle-maximize"=>{
            if maximized{window.unmaximize()}else{
                window.set_resizable(true).and_then(|_|window.set_maximizable(true)).and_then(|_|window.maximize())
            }.map_err(|e|e.to_string())?;
            Ok(!maximized)
        },
        _=>Err("未知的窗口操作。".into()),
    }
}

#[tauri::command]
pub fn desktop_controls_visible(window: WebviewWindow) -> Option<bool> {
    (window.label()=="pet").then(||window.state::<Appearance>().controls_visible())
}

#[tauri::command]
pub async fn desktop_resize(window: WebviewWindow, width: f64, height: f64, save_size: bool, corner: Option<Corner>) -> Result<(), String> {
    if (window.label()!="pet" && popup_min(window.label()).is_none()) || !width.is_finite() || !height.is_finite() || !window.is_visible().unwrap_or(false) {
        return Err("不能调整这个窗口。".into());
    }
    let pet = window.label()=="pet";
    if !pet&&(window.is_maximized().unwrap_or(false)||window.is_fullscreen().unwrap_or(false)){return Err("请还原窗口后再调整大小。".into());}
    if pet { crate::window_position::user_drag(window.app_handle()); }
    let (w,h) = resize(&window,width,height,corner.unwrap_or_default()).map_err(|e|e.to_string())?;
    if save_size {
        window.state::<Appearance>().set(|p|if pet { p.pet_scale = w/PET_WIDTH; } else if window.label()=="chat" { p.chat_size = (w,h); } else { p.popup_sizes.insert(window.label().to_owned(),(w,h)); })?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pet_locks_aspect_and_chat_keeps_independent_dimensions_with_screen_bounds() {
        assert_eq!(dimensions("pet", 264., 900., (900.,900.)), (264.,324.));
        assert_eq!(dimensions("pet", 352., 432., (900.,324.)), (264.,324.));
        assert_eq!(dimensions("pet", 20., 20., (900.,900.)), (132.,162.));
        assert_eq!(dimensions("chat", 300., 500., (900.,900.)), (350.,500.));
        assert_eq!(dimensions("chat", 840., 760., (800.,700.)), (800.,700.));
    }
    #[test]
    fn interactive_windows_are_allowed_but_effects_and_toasts_are_not() {
        for label in ["chat","account","profile","roles","actions","mcp-settings","timers","update-prompt","mcp-confirm","bubble"] {
            assert!(popup_min(label).is_some(),"{label}");
        }
        assert!(popup_min("visitor").is_none());
        assert!(popup_min("desktop-feedback").is_none());
        assert_eq!(dimensions("bubble",800.,600.,(900.,900.)),(560.,460.));
    }
    #[test]
    fn shared_chrome_is_denied_to_compact_native_and_transient_windows() {
        for label in ["account","profile","roles","actions","chat","timers","mcp-settings","settings-hub","update-prompt"] {
            assert!(panel_chrome(label,None),"{label}");
        }
        for label in ["pet","games","bubble","visitor","mcp-confirm","desktop-feedback","unknown"] {
            assert!(!panel_chrome(label,Some("center")),"{label}");
        }
        for view in [None,Some("quick"),Some("attention")] { assert!(!panel_chrome("desk-panel",view)); }
        for view in ["center","prefs"] { assert!(panel_chrome("desk-panel",Some(view))); }
    }
    #[test]
    fn all_four_corners_keep_the_opposite_corner_stationary() {
        use Corner::*;
        let p=(-200,300);
        let before=(200,230);
        let after=(260,300);
        assert_eq!(anchored_origin(Nw,p,before,after),(-260,230));
        assert_eq!(anchored_origin(Ne,p,before,after),(-200,230));
        assert_eq!(anchored_origin(Sw,p,before,after),(-260,300));
        assert_eq!(anchored_origin(Se,p,before,after),p);
    }
    #[test]
    fn keycaps_default_to_on_for_old_settings_but_respect_a_saved_off_switch() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("appearance.json");
        fs::write(&path, r#"{"controls_visible":false}"#).unwrap();
        let old = Appearance::new(Some(path.clone()));
        assert!(old.value.lock().unwrap().cross_app_keycaps);
        old.set(|p| p.cross_app_keycaps = false).unwrap();
        let reopened = Appearance::new(Some(path));
        assert!(!reopened.value.lock().unwrap().cross_app_keycaps);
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
