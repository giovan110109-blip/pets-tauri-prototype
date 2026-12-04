use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{atomic::{AtomicU64, Ordering}, Mutex},
};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::{accounts::Accounts, role_cache::{stored_id,RoleCache}};
const IDS: [&str; 3] = ["chibi-glasses", "jingjing", "xingjiuqi"];
const GUEST: &str = "xingjiuqi";
const MAX_SELECTION_FILE: u64 = 64 * 1024;

pub fn builtin(id: &str) -> Option<Value> {
    let manifest = match id {
        "chibi-glasses" => include_str!("../../assets/pet.json"),
        "jingjing" => include_str!("../../assets/roles/jingjing/pet.json"),
        "xingjiuqi" => include_str!("../../assets/roles/xingjiuqi/pet.json"),
        _ => return None,
    };
    let source: Value = serde_json::from_str(manifest).ok()?;
    if source["id"] != id || !source["displayName"].is_string() { return None; }
    let mut result = json!({ "id": id, "displayName": source["displayName"] });
    if id != "chibi-glasses" {
        for key in ["cellWidth", "cellHeight", "motions", "effects"] {
            if let Some(field) = source.get(key) { result[key] = field.clone(); }
        }
    }
    Some(result)
}

fn owner_id(owner: &str) -> bool {
    owner.len() == 24 && owner.bytes().all(|b| b.is_ascii_hexdigit())
}
fn read_saved(path: &Path) -> Option<BTreeMap<String, String>> {
    let stat = fs::symlink_metadata(path).ok()?;
    if !stat.is_file() || stat.len() > MAX_SELECTION_FILE { return None; }
    let mut raw = Vec::new();
    File::open(path).ok()?.take(MAX_SELECTION_FILE + 1).read_to_end(&mut raw).ok()?;
    if raw.len() as u64 > MAX_SELECTION_FILE { return None; }
    let mut saved: BTreeMap<String, String> = serde_json::from_slice(&raw).ok()?;
    saved.retain(|owner, role| owner_id(owner) && (IDS.contains(&role.as_str()) || stored_id(role)));
    Some(saved)
}

pub struct Roles {
    path: Option<PathBuf>,
    selections: Mutex<BTreeMap<String, String>>,
    revision: AtomicU64,
    pub pending: tokio::sync::Mutex<()>,
    pub cache: RoleCache,
}

impl Roles {
    pub fn new(path: Option<PathBuf>) -> Result<Self,String> {
        let selections = path.as_deref().and_then(read_saved).unwrap_or_default();
        let root = path.as_ref().and_then(|p| p.parent()).map(|dir| dir.join("public-role-cache"));
        Ok(Self { path, selections: Mutex::new(selections), revision: AtomicU64::new(1),
            pending: tokio::sync::Mutex::new(()), cache:RoleCache::new(root)? })
    }

    fn available(&self,id: &str) -> bool {
        IDS.contains(&id) || self.cache.metadata(id).is_ok()
    }

    pub(crate) fn visual(&self,id: &str) -> Result<Value,String> {
        builtin(id).map(Ok).unwrap_or_else(|| self.cache.visual(id))
    }

    pub(crate) fn active(&self, account: Option<(&str, Option<&str>)>) -> String {
        let Some((owner, assigned)) = account else { return GUEST.into(); };
        self.selections.lock().unwrap_or_else(|p| p.into_inner()).get(owner).filter(|id| self.available(id)).cloned()
            .or_else(|| assigned.filter(|id| self.available(id)).map(str::to_owned))
            .unwrap_or_else(|| IDS[0].into())
    }

    pub(crate) fn import_choice(&self,owner:&str,id:&str)->Result<bool,String>{
        self.save_choice(owner,id,true)
    }

    fn select(&self, owner: &str, id: &str) -> Result<(), String> {
        self.save_choice(owner,id,false).map(|_|())
    }
    fn save_choice(&self, owner: &str, id: &str, only_missing:bool) -> Result<bool, String> {
        if !owner_id(owner) || !self.available(id) { return Err("无效的角色或账号。".into()); }
        let mut old = self.selections.lock().unwrap_or_else(|p| p.into_inner());
        if only_missing&&old.contains_key(owner){return Ok(false);}
        let mut changed = old.clone();
        changed.insert(owner.into(), id.into());
        if let Some(path) = &self.path {
            fn save(path: &Path, values: &BTreeMap<String, String>) -> std::io::Result<()> {
                fs::create_dir_all(path.parent().ok_or_else(|| std::io::Error::other("no parent"))?)?;
                let bytes = serde_json::to_vec(values)?;
                if bytes.len() as u64 > MAX_SELECTION_FILE { return Err(std::io::Error::other("selection limit")); }
                // Use a unique, exclusive temp file inside the isolated Tauri data directory.
                let mut temp = tempfile::Builder::new().prefix(".roles-").tempfile_in(path.parent().unwrap())?;
                temp.write_all(&bytes)?;
                temp.as_file().sync_all()?;
                temp.persist(path).map_err(|err| err.error)?;
                Ok(())
            }
            save(path, &changed).map_err(|_| "无法保存本机角色选择。".to_owned())?;
        }
        *old = changed;
        Ok(true)
    }
}

fn snapshot(app: &AppHandle) -> Value {
    let roles = app.state::<Roles>();
    let identity = app.state::<Accounts>().role_identity();
    let epoch = roles.revision.fetch_add(1, Ordering::Relaxed);
    let id = roles.active(identity.as_ref().map(|(owner, role)| (owner.as_str(), role.as_deref())));
    json!({ "revision": epoch, "visual": roles.visual(&id).ok().or_else(|| builtin(IDS[0])) })
}

pub fn refresh(app: &AppHandle) {
    crate::desktop_menu::refresh(app);
    if let Some(pet) = app.get_webview_window("pet") {
        let _ = pet.emit("prototype-role", snapshot(app));
    }
    if let Some(roles) = app.get_webview_window("roles") {
        if app.state::<Accounts>().signed_in() { let _ = roles.emit("prototype-role-changed", ()); }
        else { let _ = roles.close(); }
    }
    if !app.state::<Accounts>().signed_in() {
        if let Some(actions) = app.get_webview_window("actions") { let _ = actions.close(); }
    }
}

pub fn open(app: &AppHandle) -> tauri::Result<()> {
    if !app.state::<Accounts>().signed_in() { return crate::account_windows::open_account(app, None); }
    if let Some(window) = app.get_webview_window("roles") { return crate::placement::show(app,&window); }
    let window=WebviewWindowBuilder::new(app, "roles", WebviewUrl::App("ui/role-picker.html".into()))
        .title("选择角色 · 醒酒器桌宠").inner_size(414., 500.).visible(false).focused(false)
        .decorations(false).transparent(true).shadow(false).resizable(false).skip_taskbar(true)
        .on_navigation(|url| matches!((url.scheme(), url.host_str()),
            ("tauri", Some("localhost")) | ("http" | "https", Some("tauri.localhost")))
            && url.port().is_none() && url.username().is_empty() && url.password().is_none()
            && url.path() == "/ui/role-picker.html")
        .build()?;
    crate::placement::show(app,&window)
}

#[tauri::command]
pub fn current_role(window: WebviewWindow) -> Result<Value, String> {
    if window.label() != "pet" { return Err("无权读取桌宠角色。".into()); }
    Ok(snapshot(window.app_handle()))
}

#[tauri::command]
pub fn list_roles(window: WebviewWindow) -> Result<Vec<Value>, String> {
    if window.label() != "roles" { return Err("请在角色选择窗口操作。".into()); }
    available_roles(window.app_handle())
}
pub fn available_roles(app:&AppHandle) -> Result<Vec<Value>,String> {
    let (owner, assigned) = app.state::<Accounts>().role_identity().ok_or("请先登录桌宠。")?;
    let active = app.state::<Roles>().active(Some((&owner, assigned.as_deref())));
    let mut items: Vec<_> = IDS.iter().filter_map(|id| {
        let role = builtin(id)?;
        Some(json!({"id":id,"displayName":role["displayName"],"selected":active == *id,"imported":false}))
    }).collect();
    items.extend(app.state::<Roles>().cache.list().into_iter().map(|mut row| {
        row["selected"] = json!(row["id"] == active);
        row
    }));
    Ok(items)
}

#[tauri::command]
pub fn preview_role(window: WebviewWindow, id: &str) -> Result<Value, String> {
    if window.label() != "roles" || !window.state::<Accounts>().signed_in() {
        return Err("请登录后在角色选择窗口操作。".into());
    }
    window.state::<Roles>().visual(id)
}

#[tauri::command]
pub async fn select_role(window: WebviewWindow, id: String) -> Result<(), String> {
    if window.label() != "roles" { return Err("请在角色选择窗口操作。".into()); }
    let accounts = window.state::<Accounts>();
    let roles = window.state::<Roles>();
    let _pending = roles.pending.try_lock().map_err(|_| "正在切换角色，请稍候。")?;
    let (owner, _) = accounts.role_identity().ok_or("请先登录桌宠。")?;
    roles.visual(&id)?;
    roles.select(&owner, &id)?;
    refresh(window.app_handle());
    if accounts.report_role(&owner, if crate::role_cache::local_id(&id){"local-custom"}else{&id}).await.is_err() &&
        accounts.role_identity().is_some_and(|(now, _)| now == owner) {
        return Err("本机角色已切换，但好友看到的角色未更新，请联网后重试。".into());
    }
    Ok(())
}

#[tauri::command]
pub fn remove_cached_role(window: WebviewWindow, id: &str) -> Result<Value,String> {
    let accounts = window.state::<Accounts>();
    if window.label() != "roles" { return Err("请在角色选择窗口操作。".into()); }
    let (owner, assigned) = accounts.role_identity().ok_or("请先登录。")?;
    let roles = window.state::<Roles>();
    let _pending = roles.pending.try_lock().map_err(|_| "请等待当前角色操作完成。")?;
    if roles.active(Some((&owner,assigned.as_deref()))) == id {
        return Err("该角色正在使用，请先切换。".into());
    }
    roles.cache.remove(id)?;
    refresh(window.app_handle());
    Ok(json!({"ok":true, "cleanupPending":false}))
}

#[tauri::command]
pub fn role_picker_window(window: WebviewWindow, action: &str) -> Result<(), String> {
    if window.label() != "roles" { return Err("当前窗口不支持这个操作。".into()); }
    match action {
        "close" => window.close().map_err(|e| e.to_string()),
        "drag" => window.start_dragging().map_err(|e| e.to_string()),
        _ => Err("当前窗口不支持这个操作。".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn builtins_reuse_original_art_and_names() {
        assert_eq!(builtin("chibi-glasses").unwrap()["displayName"], "阿强");
        assert_eq!(builtin("jingjing").unwrap()["displayName"], "婧婧");
        let guest = builtin(GUEST).unwrap();
        assert_eq!(guest["motions"]["idle"]["sheet"], "spritesheet.webp");
        assert!(guest["effects"].as_bool().unwrap_or(false));
        assert!(builtin("../secret").is_none());
    }

    #[test]
    fn active_role_persists_per_account_without_changing_guest_or_fallback() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("roles.json");
        let first = "aaaaaaaaaaaaaaaaaaaaaaaa";
        let second = "bbbbbbbbbbbbbbbbbbbbbbbb";
        let store = Roles::new(Some(path.clone())).unwrap();
        assert_eq!(store.active(None), GUEST);
        assert_eq!(store.active(Some((first, Some("jingjing")))), "jingjing");
        store.select(first, "xingjiuqi").unwrap();
        assert!(store.select("../../elsewhere", "jingjing").is_err());
        assert!(store.select(second, "not-a-role").is_err());
        let reloaded = Roles::new(Some(path)).unwrap();
        assert_eq!(reloaded.active(Some((first, Some("jingjing")))), GUEST);
        assert_eq!(reloaded.active(Some((second, Some("not-a-role")))), IDS[0]);
    }
}
