use crate::{accounts::Accounts, public_catalog, role_cache::{self,RolePackage}, roles::Roles};
use serde_json::{json,Value};
use std::{collections::{BTreeMap,BTreeSet},fs,path::Path,
    sync::{Mutex,atomic::{AtomicU64,Ordering}},time::{Duration,Instant}};
use tauri::{Emitter, Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

struct Draft {
    id: String,
    owner: String,
    token: String,
    made: Instant,
    package: RolePackage,
}
#[derive(Default)]
pub struct Imports {
    count: AtomicU64,
    draft: Mutex<Option<Draft>>,
}

impl Imports {
    fn stage(&self, owner: String, token: String, package: RolePackage) -> Value {
        let id=self.count.fetch_add(1,Ordering::Relaxed).to_string();
        let name=package.manifest["displayName"].as_str().unwrap_or("桌宠");
        let prompt=json!({"id":id,"title":"公开角色","message":format!("将「{name}」上传到公开角色库？"),
            "detail":"所有桌宠用户都可以查看和下载该角色。","confirmLabel":"公开角色"});
        *self.draft.lock().unwrap_or_else(|p|p.into_inner())=Some(Draft{id,owner,token,made:Instant::now(),package});
        prompt
    }
    fn take(&self,id:&str,owner:&str,token:&str) -> Result<Draft,String> {
        let mut draft=self.draft.lock().unwrap_or_else(|p|p.into_inner());
        if !draft.as_ref().is_some_and(|value| value.id==id && value.owner==owner &&
            value.token==token && value.made.elapsed() <= Duration::from_secs(120)) {
            return Err("角色导入已过期，请重新选择文件夹。".into());
        }
        Ok(draft.take().unwrap())
    }
}

fn read_folder(folder: &Path) -> Result<RolePackage,String> {
    if !fs::symlink_metadata(folder).is_ok_and(|m|m.is_dir()) { return Err("请选择普通角色文件夹。".into()); }
    let raw=role_cache::read_regular(&folder.join("pet.json"),64*1024)?;
    let manifest:Value=serde_json::from_slice(&raw).map_err(|_|"pet.json 不是有效的角色配置。")?;
    let id=manifest["id"].as_str().ok_or("角色 ID 无效。")?.to_owned();
    let motions=manifest["motions"].as_object().ok_or("角色缺少动作配置。")?;
    if motions.len()>18 { return Err("角色动作配置无效。".into()); }
    let mut files=BTreeMap::new();
    let mut names=BTreeSet::new();
    for motion in motions.values() {
        let sheet=motion["sheet"].as_str().filter(|name|role_cache::sheet_name(name)).ok_or("图集名称无效。")?;
        names.insert(sheet);
    }
    let mut total=0;
    for sheet in names {
        let bytes=role_cache::read_regular(&folder.join(sheet),role_cache::SHEET_LIMIT)?;
        total+=bytes.len();
        if total>role_cache::PACKAGE_LIMIT { return Err("角色素材包过大。".into()); }
        files.insert(sheet.to_owned(),bytes);
    }
    let package=role_cache::validate_package(&id,manifest,files)?;
    for bytes in package.sheets.values() { crate::role_reference::decode(bytes)?; }
    Ok(package)
}

fn who(window: &WebviewWindow) -> Result<(String,String),String> {
    if window.label()!="roles" { return Err("请在角色选择窗口操作。".into()); }
    let accounts=window.state::<Accounts>();
    let owner=accounts.role_identity().ok_or("请先登录桌宠。")?.0;
    let token=accounts.role_token(&owner).ok_or("请先登录桌宠。")?;
    Ok((owner,token))
}

#[tauri::command]
pub async fn stage_role_import(window: WebviewWindow) -> Result<Option<Value>,String> {
    let (owner,token)=who(&window)?;
    let roles=window.state::<Roles>();
    let _pending=roles.pending.try_lock().map_err(|_|"请等待当前角色操作完成。")?;
    let (send,receive)=tokio::sync::oneshot::channel();
    window.dialog().file().set_title("选择要上传并公开的角色文件夹").set_parent(&window)
        .pick_folder(move |folder|{let _=send.send(folder);});
    let Some(folder)=receive.await.map_err(|_|"无法选择角色文件夹。")? else {return Ok(None);};
    let folder=folder.into_path().map_err(|_|"无法读取角色文件夹。")?;
    let _=window.emit("prototype-role-import-progress","validating");
    let result=tauri::async_runtime::spawn_blocking(move||read_folder(&folder)).await
        .map_err(|_|"检查角色素材失败。")??;
    if !who(&window).is_ok_and(|current|current.0==owner && current.1==token) { return Ok(None); }
    Ok(Some(window.state::<Imports>().stage(owner,token,result)))
}

#[tauri::command]
pub async fn confirm_role_import(window: WebviewWindow,id: String, approved: bool) -> Result<Option<Value>,String> {
    let (owner,token)=who(&window)?;
    let roles=window.state::<Roles>();
    let _pending=roles.pending.try_lock().map_err(|_|"请等待当前角色操作完成。")?;
    let draft=window.state::<Imports>().take(&id,&owner,&token)?;
    if !approved { return Ok(None); }
    let accounts=window.state::<Accounts>();
    let current=|| window.app_handle().get_webview_window("roles").is_some() && 
        accounts.role_token(&owner).is_some_and(|latest|latest==token);
    let _=window.emit("prototype-role-import-progress","publishing");
    let (client,origin)=accounts.public_http();
    let (id,downloaded,marker)=public_catalog::publish_role(client,origin,&token,draft.package,current).await?;
    if !current() {return Ok(Some(json!({"publicCacheIncomplete":true}))); }
    let _=window.emit("prototype-role-import-progress","caching");
    let saved=downloaded.is_some_and(|pkg|roles.cache.install(&id,pkg,marker).is_ok());
    Ok(Some(if saved {json!({"id":id})} else {json!({"publicCacheIncomplete":true})}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn local_folder_requires_safe_sheets_and_approval_draft_is_single_use() {
        let root=tempfile::tempdir().unwrap();
        let frames=json!({"sheet":"spritesheet.webp","row":0,"frames":[0,1],"delayMs":90});
        let mut role=json!({"id":"local-jingjing","displayName":"婧婧","cellWidth":192,"cellHeight":208,
            "motions":{"idle":frames,"runLeft":frames,"runRight":frames}});
        let path=root.path().join("pet.json");
        fs::write(&path,role.to_string()).unwrap();
        fs::write(root.path().join("spritesheet.webp"),include_bytes!("../../assets/roles/jingjing/spritesheet.webp")).unwrap();
        let pack=read_folder(root.path()).unwrap();
        let state=Imports::default();
        let prompt=state.stage("owner".into(),"token".into(),pack);
        let id=prompt["id"].as_str().unwrap();
        assert!(state.take(id,"owner","changed").is_err());
        assert!(state.take(id,"owner","token").is_ok());
        assert!(state.take(id,"owner","token").is_err());
        role["motions"]["idle"]["sheet"]=json!("../escape.webp");
        fs::write(&path,role.to_string()).unwrap();
        assert!(read_folder(root.path()).is_err());
    }
}
