use crate::{accounts::{bounded,Accounts},public_catalog::{asset_id,fetch_media,Media,request},role_cache,roles::Roles};
use base64::{engine::general_purpose::STANDARD,Engine};
use reqwest::{Client,Method,Url};
use serde::{Deserialize,Serialize};
use serde_json::{json,Value};
use sha2::{Digest,Sha256};
use std::{collections::{BTreeMap,BTreeSet},fs,path::PathBuf,sync::{Mutex,atomic::{AtomicU64,Ordering}},time::{Duration,Instant,SystemTime,UNIX_EPOCH}};
use tauri_plugin_dialog::DialogExt;
use tauri::{AppHandle,Emitter,Manager,WebviewUrl,WebviewWindow,WebviewWindowBuilder};

#[derive(Clone,Deserialize,Serialize)]
#[serde(rename_all="camelCase")]
pub(crate) struct PublicAction {
    pub id:String,kind:String,pub role_id:String,pub name:String,pub frame_width:usize,pub frame_height:usize,
    pub frame_count:usize,pub frame_ms:usize,pub version:Option<String>,
}
impl PublicAction {
    fn valid(&self)->bool {
        self.kind=="action" && asset_id(&self.id) &&
        (role_ok(&self.role_id) || self.role_id=="unbound") &&
        !self.name.is_empty() && self.name.encode_utf16().count()<=30 &&
        (1..=512).contains(&self.frame_width) && (1..=512).contains(&self.frame_height) &&
        (1..=60).contains(&self.frame_count) && (40..=1000).contains(&self.frame_ms) &&
        self.version.as_ref().is_none_or(|v|v.len()==64 && role_cache::hex(v))
    }
    fn compatible(&self,role:&Value)->bool {
        role["id"]==self.role_id &&
        self.frame_width==role["cellWidth"].as_u64().unwrap_or(192) as usize &&
        self.frame_height==role["cellHeight"].as_u64().unwrap_or(208) as usize
    }
}
#[derive(Deserialize)]
struct Catalogue {items:Vec<PublicAction>,next:Option<String>}
#[derive(Deserialize)]
struct Detail {#[serde(flatten)] action:PublicAction,files:Vec<Media>}
#[derive(Deserialize)]
struct Reply<T> {success:bool,data:T}
#[derive(Deserialize)]
struct Visibility {id:String,hidden:bool}
#[derive(Deserialize)]
#[serde(rename_all="camelCase")]
struct OwnedActions {items:Vec<Visibility>,public_ids:Vec<String>,visibility_enabled:bool}

async fn owned_actions(accounts:&Accounts,token:&str,role:&str,ids:&[&str])->Result<OwnedActions,String>{
    // All inputs are validated IDs; commas are the only list separator.
    let data=accounts.request(Method::GET,&format!("/api/pets/assets/owned-actions?roleId={role}&ids={}",ids.join(",")),Some(token),None,None)
        .await.map_err(|err|if err.status()==404 || (err.status()==400 && err.message=="素材 ID 无效") {
            "服务端还不支持动作公开，请更新服务后再试。".into()
        } else { err.message })?;
    let result:OwnedActions=serde_json::from_value(data).map_err(|_|"动作公开状态无效。")?;
    if result.items.len()>ids.len() || result.public_ids.len()>ids.len() ||
        result.items.iter().any(|row|!ids.contains(&row.id.as_str())) || result.public_ids.iter().any(|id|!ids.contains(&id.as_str())) {
        return Err("动作公开状态无效。".into());
    }
    Ok(result)
}
fn visibility_row(row:Saved,visibility:Option<&OwnedActions>)->Value {
    let own=visibility.and_then(|state|state.items.iter().find(|item|item.id==row.public_asset_id));
    let unavailable=visibility.is_some_and(|state|!row.public_asset_id.is_empty()&&
        !state.public_ids.contains(&row.public_asset_id));
    let mut value=serde_json::to_value(row).unwrap();
    value["canManageVisibility"]=json!(own.is_some() && visibility.is_some_and(|state|state.visibility_enabled));
    if let Some(own)=own { value["publicHidden"]=json!(own.hidden); }
    else if unavailable {value["publicHidden"]=json!(true);}
    value
}

pub(crate) fn role_ok(id:&str)->bool {
    matches!(id,"chibi-glasses"|"jingjing"|"xingjiuqi") || role_cache::stored_id(id)
}

async fn query<T:serde::de::DeserializeOwned>(client:&Client,url:Url)->Result<T,String> {
    let response=request(client,url).send().await.map_err(|_|"无法连接公开动作库。")?;
    if !response.status().is_success(){return Err("公开动作不存在或不可用。".into());}
    let bytes=bounded(response,256*1024).await.map_err(|err|err.message)?;
    let reply:Reply<T>=serde_json::from_slice(&bytes).map_err(|_|"公开动作配置无效。")?;
    if !reply.success {return Err("无法读取公开动作。".into());}
    Ok(reply.data)
}

pub async fn reminder_name(client:&Client,origin:&Url,role:&str,asset:&str,width:usize,height:usize)->Option<Value>{
    if !asset_id(asset){return None;}
    let url=origin.join(&format!("/api/pets/assets/{asset}")).ok()?;
    let response=request(client,url).send().await.ok()?;
    if matches!(response.status().as_u16(),404|410){return Some(json!({"id":asset,"unavailable":true}));}
    if !response.status().is_success(){return None;}
    let bytes=bounded(response,256*1024).await.ok()?;
    let response:Reply<Detail>=serde_json::from_slice(&bytes).ok()?;
    if !response.success{return None;}
    let action=response.data.action;
    if !action.valid() || action.id!=asset{return None;}
    if action.role_id!=role{return Some(json!({"id":asset,"unavailable":true}));}
    Some(json!({"id":asset,"name":action.name,"downloadable":action.frame_width==width&&action.frame_height==height}))
}

fn local_id(asset:&str)->String {
    let hex:String=Sha256::digest(format!("public-action:{asset}")).iter()
        .map(|b|format!("{b:02x}")).collect();
    format!("{}-{}-{}-{}-{}",&hex[..8],&hex[8..12],&hex[12..16],&hex[16..20],&hex[20..32])
}
pub(crate) fn id_ok(id:&str)->bool {
    id.len()==36 && id.bytes().enumerate().all(|(i,b)| if [8,13,18,23].contains(&i) {b==b'-'}
        else {b.is_ascii_digit() || (b'a'..=b'f').contains(&b)})
}
#[derive(Clone,Serialize,Deserialize)]
#[serde(rename_all="camelCase")]
pub struct Saved {
    id:String,role_id:String,name:String,frame_width:usize,frame_height:usize,frame_count:usize,
    frame_ms:usize,public_asset_id:String,source_role_id:String,cache_version:Option<String>,
    cache_bytes:usize,cache_downloaded:bool,
}
pub(crate) fn visual(row:&Saved,bytes:&[u8])->Value {
    let mut result=serde_json::to_value(row).unwrap();
    result["imageUrl"]=json!(format!("data:image/webp;base64,{}",STANDARD.encode(bytes)));
    result
}
pub fn inspect(bytes:&[u8],width:usize,height:usize)->Result<usize,String> {
    let (actual_width,actual_height)=crate::webp::dimensions(bytes).ok_or("不是有效的静态 WebP 或文件已损坏。")?;
    if width==0 || height==0 || width>512 || height>512 || height!=actual_height || actual_width%width!=0 {
        return Err("图集尺寸不匹配：每帧须和角色同尺寸，单行横排。".into());
    }
    let count=actual_width/width;
    if count>60 || actual_width*actual_height>12*1024*1024 {return Err("图集超出 60 帧或像素总数限制。".into());}
    let decoded=crate::role_reference::decode(bytes)?;
    if !decoded.color().has_alpha(){return Err("图集没有 Alpha 透明通道。".into());}
    Ok(count)
}

struct Draft {
    id: String, role: String, token: String, bytes: Vec<u8>, created: Instant,
    width: usize, height: usize, frames: usize,
}
pub struct Actions {
    root:PathBuf,
    _temp:Option<tempfile::TempDir>,
    pub(crate) pending:tokio::sync::Mutex<()>,
    target:Mutex<Option<String>>,
    draft:Mutex<Option<Draft>>,
    serial:AtomicU64,
}
impl Actions {
    pub fn new(path:Option<PathBuf>)->Result<Self,String> {
        let temp=if path.is_none(){Some(tempfile::tempdir().map_err(|_|"无法建立隔离动作目录。")?)}else{None};
        let root=path.unwrap_or_else(||temp.as_ref().unwrap().path().join("actions"));
        Ok(Self{root,_temp:temp,pending:tokio::sync::Mutex::new(()),target:Mutex::new(None),draft:Mutex::new(None),serial:AtomicU64::new(0)})
    }
    fn directory(&self,role:&str)->Result<PathBuf,String> {
        if !role_ok(role){return Err("角色无效。".into());}
        Ok(self.root.join(role))
    }
    pub(crate) fn target(&self)->Option<String> {
        self.target.lock().unwrap_or_else(|p|p.into_inner()).clone()
    }
    fn set_target(&self,role:&str){
        *self.target.lock().unwrap_or_else(|p|p.into_inner())=Some(role.to_owned());
    }
    fn claim_draft(&self,id:&str,role:&str,token:&str) -> Result<Draft,String> {
        let mut draft=self.draft.lock().unwrap_or_else(|p|p.into_inner());
        if !draft.as_ref().is_some_and(|d|d.id==id && d.role==role && d.token==token &&
            d.created.elapsed()<=Duration::from_secs(3600)) {
            return Err("预览已过期，请重新选择图集。".into());
        }
        Ok(draft.take().unwrap())
    }
    pub(crate) fn row(&self,role:&str,id:&str)->Result<Saved,String> {
        if !id_ok(id){return Err("动作 ID 无效。".into());}
        let base=self.directory(role)?;
        let dir=base.join(id);
        if [&self.root,&base,&dir].iter().any(|p|!fs::symlink_metadata(p).is_ok_and(|m|m.is_dir())){
            return Err("找不到本机动作。".into());
        }
        let row:Saved=serde_json::from_slice(&role_cache::read_regular(&dir.join("action.json"),8192)?)
            .map_err(|_|"动作配置损坏。")?;
        if row.id!=id || row.role_id!=role || row.source_role_id!=role ||
            !asset_id(&row.public_asset_id) || local_id(&row.public_asset_id)!=id ||
            !(1..=60).contains(&row.frame_count) || !(40..=1000).contains(&row.frame_ms) ||
            !(1..=role_cache::SHEET_LIMIT).contains(&row.cache_bytes) {
            return Err("本机动作配置与角色不匹配。".into());
        }
        Ok(row)
    }
    fn list(&self,role:&str)->Vec<Saved> {
        let Ok(dir)=self.directory(role) else {return Vec::new();};
        let Ok(rows)=fs::read_dir(dir) else {return Vec::new();};
        let mut rows:Vec<_>=rows.flatten().take(100).filter_map(|file|self.row(role,file.file_name().to_str()?).ok()).collect();
        rows.sort_by(|a,b|a.name.cmp(&b.name));
        rows
    }
    fn private_base(&self,owner:&str,role:&str)->Result<PathBuf,String>{
        if !asset_id(owner)||!role_ok(role){return Err("无效的动作拥有者或角色。".into());}
        Ok(self.root.join(".local").join(owner).join(role))
    }
    fn private_row(&self,owner:&str,role:&str,id:&str)->Result<Saved,String>{
        if !id_ok(id){return Err("动作 ID 无效。".into());}
        let base=self.private_base(owner,role)?;
        let dir=base.join(id);
        if dir.ancestors().take(5).any(|p|!fs::symlink_metadata(p).is_ok_and(|m|m.is_dir())){
            return Err("本机动作不存在。".into());
        }
        let row:Saved=serde_json::from_slice(&role_cache::read_regular(&dir.join("action.json"),8192)?)
            .map_err(|_|"本机动作损坏。")?;
        if row.id!=id||row.role_id!=role||row.source_role_id!=role||
            (!row.public_asset_id.is_empty()&&!asset_id(&row.public_asset_id))||
            !(1..=60).contains(&row.frame_count)||!(1..=512).contains(&row.frame_width)||
            !(1..=512).contains(&row.frame_height)||!(40..=1000).contains(&row.frame_ms){
            return Err("本机动作配置无效。".into());
        }
        Ok(row)
    }
    fn private_list(&self,owner:&str,role:&str)->Vec<Saved>{
        let Ok(base)=self.private_base(owner,role)else{return vec![];};
        let Ok(entries)=fs::read_dir(base)else{return vec![];};
        entries.flatten().take(100).filter_map(|entry|self.private_row(owner,role,entry.file_name().to_str()?).ok()).collect()
    }
    pub fn owned_row(&self,owner:&str,role:&str,id:&str)->Result<Saved,String>{
        self.private_row(owner,role,id).or_else(|_|self.row(role,id))
    }
    pub fn owned_visual(&self,owner:&str,role:&str,id:&str)->Result<Value,String>{
        if let Ok(row)=self.private_row(owner,role,id){
            let bytes=role_cache::read_regular(&self.private_base(owner,role)?.join(id).join("sheet.webp"),role_cache::SHEET_LIMIT)?;
            if row.cache_bytes!=bytes.len()||crate::webp::dimensions(&bytes)!=Some((row.frame_width*row.frame_count,row.frame_height)){
                return Err("本机动作图集已损坏。".into());
            }
            return Ok(visual(&row,&bytes));
        }
        self.timer_visual(role,id)
    }
    pub fn install_private(&self,owner:&str,role:&str,id:&str,name:&str,ms:usize,width:usize,height:usize,frames:usize,
        bytes:Vec<u8>,valid:impl Fn()->bool)->Result<Saved,String>{
        let base=self.private_base(owner,role)?;
        if !id_ok(id)||!valid()||!(40..=1000).contains(&ms)||!(1..=60).contains(&frames)||name.is_empty(){
            return Err("导入请求已失效。".into());
        }
        let fail=|_|"无法保存本机动作。".to_owned();
        let mut path=self.root.clone();
        for part in ["", ".local",owner,role]{
            if !part.is_empty(){path.push(part);}
            if !path.exists(){if part.is_empty(){fs::create_dir_all(&path).map_err(fail)?;}else{fs::create_dir(&path).map_err(fail)?;}}
            if !fs::symlink_metadata(&path).is_ok_and(|m|m.is_dir()){return Err("本机动作目录无效。".into());}
        }
        let dest=base.join(id);
        if fs::symlink_metadata(&dest).is_ok()||self.private_list(owner,role).len()>=24{return Err("动作已存在或达到本地上限。".into());}
        let row=Saved{id:id.into(),role_id:role.into(),source_role_id:role.into(),name:name.into(),
            frame_ms:ms,frame_width:width,frame_height:height,frame_count:frames,public_asset_id:String::new(),
            cache_version:None,cache_bytes:bytes.len(),cache_downloaded:false};
        let temp=tempfile::Builder::new().prefix(".local-").tempdir_in(&base).map_err(fail)?;
        fs::write(temp.path().join("sheet.webp"),bytes).map_err(fail)?;
        fs::write(temp.path().join("action.json"),serde_json::to_vec(&row).map_err(|_|"本机动作数据无效。")?).map_err(fail)?;
        if !valid(){return Err("导入请求已失效。".into());}
        fs::rename(temp.path(),dest).map_err(fail)?;
        Ok(row)
    }
    pub fn timer_choices(&self,owner:&str,role:&str,allowed:impl Fn(&str)->bool)->Vec<Value>{
        self.list(role).into_iter().chain(self.private_list(owner,role)).filter(|row|allowed(&row.id)).map(|row|
            json!({"id":row.id,"roleId":row.role_id,"name":row.name})).collect()
    }
    pub fn timer_visual(&self,role:&str,id:&str)->Result<Value,String>{
        let row=self.row(role,id)?;
        let bytes=self.read_sheet(&row)?;
        Ok(visual(&row,&bytes))
    }
    pub(crate) fn read_sheet(&self,row:&Saved)->Result<Vec<u8>,String> {
        let bytes=role_cache::read_regular(&self.directory(&row.role_id)?.join(&row.id).join("sheet.webp"),role_cache::SHEET_LIMIT)?;
        let dims=crate::webp::dimensions(&bytes);
        if row.frame_width.checked_mul(row.frame_count).map(|w|(w,row.frame_height))!=dims || bytes.len()!=row.cache_bytes {
            return Err("缓存动作损坏，请重新下载。".into());
        }
        Ok(bytes)
    }
    fn install(&self,row:Saved,bytes:Vec<u8>)->Result<Saved,String> {
        let dir=self.directory(&row.role_id)?;
        let dest=dir.join(&row.id);
        let error=|_|"无法保存本机动作。".to_owned();
        fs::create_dir_all(&dir).map_err(error)?;
        if [&self.root,&dir].iter().any(|p|!fs::symlink_metadata(p).is_ok_and(|m|m.is_dir())){
            return Err("本机动作目录不可用。".into());
        }
        let present=fs::symlink_metadata(&dest).is_ok();
        if present { self.row(&row.role_id,&row.id)?; }
        else if self.list(&row.role_id).len()>=24 {return Err("每个角色最多缓存 24 个自定义动作。".into());}
        let temp=tempfile::Builder::new().prefix(".action-").tempdir_in(&dir).map_err(error)?;
        let ready=temp.path().join("ready");
        let previous=temp.path().join("previous");
        fs::create_dir(&ready).map_err(error)?;
        fs::write(ready.join("sheet.webp"),bytes).map_err(error)?;
        fs::write(ready.join("action.json"),serde_json::to_vec(&row).map_err(|_|"无法记录动作信息。")?).map_err(error)?;
        if present {fs::rename(&dest,&previous).map_err(error)?;}
        if fs::rename(&ready,&dest).is_err(){
            if present && fs::rename(&previous,&dest).is_err(){let _=temp.keep();}
            return Err("无法更新本机动作。".into());
        }
        Ok(row)
    }
}

fn account(window:&WebviewWindow)->Result<(String,String),String>{
    if window.label()!="actions" {return Err("请在动作库窗口操作。".into());}
    let svc=window.state::<Accounts>();
    let owner=svc.role_identity().ok_or("请先登录桌宠。")?.0;
    let token=svc.role_token(&owner).ok_or("请先登录桌宠。")?;
    Ok((owner,token))
}
pub(crate) fn target(window:&WebviewWindow,role:&str)->Result<(String,String),String>{
    let auth=account(window)?;
    if window.state::<Actions>().target().as_deref()!=Some(role){return Err("角色已切换，请重试。".into());}
    Ok(auth)
}

pub fn open(app:&AppHandle,id:String)->tauri::Result<()> {
    if !app.state::<Accounts>().signed_in() {return crate::account_windows::open_account(app,None);}
    let selector=if role_ok(&id){id}else{"chibi-glasses".into()};
    if let Some(window)=app.get_webview_window("actions") {
        if app.state::<Actions>().target().as_deref()!=Some(&selector) {
            let mut url=window.url()?;
            url.set_query(Some(&format!("roleId={selector}")));
            window.navigate(url)?;
        }
        return crate::placement::show(app,&window);
    }
    let path=format!("ui/local-actions.html?roleId={selector}");
    let window=crate::placement::build_business_window(WebviewWindowBuilder::new(app,"actions",WebviewUrl::App(path.into()))
        .title("动作库 · 醒酒器桌宠").inner_size(430.,554.).visible(false).focused(false).decorations(false)
        .transparent(true).shadow(false).resizable(false).skip_taskbar(true)
        .on_navigation(|url| matches!((url.scheme(),url.host_str()),
            ("tauri",Some("localhost")) | ("http"|"https",Some("tauri.localhost"))) &&
            url.port().is_none() && url.username().is_empty() && url.password().is_none() &&
            url.path()=="/ui/local-actions.html"), "actions")?;
    crate::placement::show(app,&window)
}

#[tauri::command]
pub async fn open_role_actions(window:WebviewWindow,id:String)->Result<(),String>{
    if window.label()!="roles" || !window.state::<Accounts>().signed_in() {return Err("请在角色选择窗口操作。".into());}
    window.state::<Roles>().visual(&id)?;
    open(window.app_handle(),id).map_err(|_|"无法打开动作库。".into())
}

#[tauri::command]
pub fn actions_roles(window:WebviewWindow)->Result<Vec<Value>,String>{
    account(&window)?;
    crate::roles::available_roles(window.app_handle())
}
#[tauri::command]
pub fn actions_role(window:WebviewWindow,id:String)->Result<Value,String>{
    account(&window)?;
    let roles=window.state::<Roles>();
    let actions=window.state::<Actions>();
    let _guard=actions.pending.try_lock().map_err(|_|"请等待动作操作完成。")?;
    let mut role=roles.visual(&id)?;
    if let Some(obj)=role.as_object_mut(){obj.remove("assetUrls");}
    actions.set_target(&id);
    Ok(role)
}
#[tauri::command]
pub fn actions_motion_asset(window:WebviewWindow,role_id:String,motion:String)->Result<Option<String>,String>{
    target(&window,&role_id)?;
    if crate::roles::builtin(&role_id).is_some() {return Ok(None);}
    let detail=window.state::<Roles>().visual(&role_id)?;
    let Some(sheet)=detail["motions"][motion]["sheet"].as_str() else {return Ok(None);};
    Ok(detail["assetUrls"][sheet].as_str().map(str::to_owned))
}
#[tauri::command]
pub async fn actions_list(window:WebviewWindow,role_id:String)->Result<Vec<Value>,String>{
    let (owner,token)=target(&window,&role_id)?;
    let actions=window.state::<Actions>();
    let own=actions.private_list(&owner,&role_id);
    let mut rows:Vec<_>=actions.list(&role_id).into_iter()
        .filter(|row|!own.iter().any(|local|local.public_asset_id==row.public_asset_id))
        .collect();
    rows.extend(own);
    let mut ids:Vec<_>=rows.iter().map(|row|row.public_asset_id.as_str()).filter(|id|asset_id(id)).collect();
    ids.sort_unstable(); ids.dedup();
    let accounts=window.state::<Accounts>();
    let info=if ids.is_empty(){None}else{owned_actions(&accounts,&token,&role_id,&ids).await.ok()};
    let flags=window.state::<crate::action_preferences::LocalPreferences>().read(&owner,&role_id)?;
    if !target(&window,&role_id).is_ok_and(|record|record==(owner,token)){return Err("账号或角色已切换。".into());}
    Ok(rows.into_iter().map(|row|{
        let pref=flags.iter().find(|p|p.id==row.id);let mut value=visibility_row(row,info.as_ref());
        value["favorite"]=json!(pref.is_some_and(|p|p.favorite));value["forIdle"]=json!(!pref.is_some_and(|p|p.no_idle));
        value["forTimer"]=json!(pref.is_some_and(|p|p.for_timer));value["forMusic"]=json!(pref.is_some_and(|p|p.for_music));value
    }).collect())
}
#[tauri::command]
pub fn actions_load(window:WebviewWindow,role_id:String,id:String)->Result<Value,String>{
    let (owner,_)=target(&window,&role_id)?;
    window.state::<Actions>().owned_visual(&owner,&role_id,&id)
}
pub(crate) fn action_role_shape(roles:&Roles,id:&str)->Result<Value,String>{
    crate::roles::builtin(id).map(Ok).unwrap_or_else(||roles.cache.metadata(id).map(|(manifest,_)|manifest))
}

#[tauri::command]
pub async fn actions_public(window:WebviewWindow,before:Option<String>)->Result<Value,String>{
    let roles=window.state::<Roles>();
    let actions=window.state::<Actions>();
    let id=actions.target().ok_or("请先选择角色。")?;
    let (owner,token)=target(&window,&id)?;
    let active=action_role_shape(&roles,&id)?;
    if before.as_ref().is_some_and(|cursor|!asset_id(cursor)){return Err("列表页码无效。".into());}
    let accounts=window.state::<Accounts>();
    let (client,origin)=accounts.public_http();
    let mut url=origin.join("/api/pets/assets").map_err(|_|"动作库地址无效。")?;
    url.query_pairs_mut().append_pair("kind","action");
    if let Some(start)=before.as_ref() {url.query_pairs_mut().append_pair("before",start);}
    let page: Catalogue=query(client,url).await?;
    if page.items.len()>24 || !page.items.iter().all(PublicAction::valid) ||
        page.next.as_ref().is_some_and(|n|!asset_id(n)||Some(n)==before.as_ref()){
        return Err("公开动作列表无效。".into());
    }
    if !target(&window,&id).is_ok_and(|(who,secret)|who==owner&&secret==token){return Err("账号或角色已切换。".into());}
    let desktop_id=accounts.role_identity().map(|(_,assigned)|roles.active(Some((&owner,assigned.as_deref()))))
        .ok_or("请先登录桌宠。")?;
    let desktop=if id==desktop_id {active.clone()}else{action_role_shape(&roles,&desktop_id)?};
    let mut labels=BTreeMap::new();
    let mut missing=BTreeSet::new();
    for item in &page.items {
        if labels.contains_key(&item.role_id){continue;}
        if let Some(row)=crate::roles::builtin(&item.role_id) {
            labels.insert(item.role_id.clone(), (row["displayName"].as_str().unwrap_or(&item.role_id).to_owned(),None,true));
        } else if let Ok((row,marker))=roles.cache.metadata(&item.role_id) {
            labels.insert(item.role_id.clone(),(row["displayName"].as_str().unwrap_or(&item.role_id).to_owned(),
                asset_id(&marker.asset).then_some(marker.asset),false));
        } else if role_cache::public_id(&item.role_id) {missing.insert(item.role_id.clone());}
    }
    if !missing.is_empty() {
        let resolved=tokio::time::timeout(Duration::from_secs(4),crate::public_catalog::action_role_labels(client,origin,missing)).await;
        for (key,(name,asset)) in resolved.unwrap_or_default() {labels.insert(key,(name,Some(asset),false));}
    }
    if !target(&window,&id).is_ok_and(|(who,secret)|who==owner&&secret==token){return Err("账号或角色已切换。".into());}
    let items:Vec<Value>=page.items.into_iter().map(|item|{
        let matched=item.compatible(&active);
        let cached=actions.row(&item.role_id,&local_id(&item.id)).ok();
        let mut value=serde_json::to_value(&item).unwrap();
        value["compatible"]=json!(matched);
        value["playable"]=json!(item.compatible(&desktop));
        if let Some((name,asset,builtin))=labels.get(&item.role_id) {
            value["roleName"]=json!(name);
            value["roleAvatarId"]=json!(asset);
            value["roleBuiltin"]=json!(builtin);
        }
        if item.role_id!=id {value["incompatibility"]=json!(if item.role_id=="unbound"{"未绑定角色"}else{"其他角色"});}
        value["cacheState"]=json!(match cached {
            Some(ref row) if item.version.is_some() && item.version!=row.cache_version=>"outdated",
            Some(_)=>"offline",
            None=>"missing",
        });
        if let Some(row)=cached {
            value["cachedId"]=json!(row.id);
            value["cacheBytes"]=json!(row.cache_bytes);
            value["cacheRemovable"]=json!(row.cache_downloaded);
        }
        value
    }).collect();
    Ok(json!({"items":items,"next":page.next,"activeRoleId":desktop_id,"activeRoleName":desktop["displayName"]}))
}

#[tauri::command]
pub async fn action_role_thumbnail(window:WebviewWindow,id:String)->Result<Option<String>,String>{
    let (owner,token)=account(&window)?;
    let accounts=window.state::<Accounts>();
    let (client,origin)=accounts.public_http();
    let result=crate::public_catalog::thumbnail(client,origin,&id).await?;
    if account(&window)?!=(owner,token){return Err("账号已切换。".into());}
    Ok(result)
}

const TRIAL_TTL:Duration=Duration::from_secs(90);

struct Trial{
    auth:(String,String),role:String,id:String,digest:String,
    bytes:Vec<u8>,expires:Instant,
}
#[derive(Default)]
struct TrialCache(Option<Trial>);
impl TrialCache{
    fn expire(&mut self,now:Instant){
        if self.0.as_ref().is_some_and(|item|item.expires<=now){self.0.take();}
    }
    fn take(&mut self,auth:&(String,String),role:&str,id:&str,digest:&str,len:usize,now:Instant)->Option<Vec<u8>>{
        self.expire(now);
        if self.0.as_ref().is_some_and(|item|&item.auth==auth&&item.role==role&&item.id==id&&
            item.digest==digest&&item.bytes.len()==len){
            self.0.take().map(|item|item.bytes)
        }else{None}
    }
}
#[derive(Default)]
pub struct PublicPreview {
    sequence:AtomicU64,
    trial:std::sync::Arc<Mutex<TrialCache>>,
    pending:Mutex<Option<(u64,tokio::sync::oneshot::Sender<bool>)>>,
}

#[tauri::command]
pub fn action_preview_result(window:WebviewWindow,ticket:u64,started:bool){
    if window.label()!="pet"{return;}
    let preview=window.state::<PublicPreview>();
    let mut pending=preview.pending.lock().unwrap_or_else(|p|p.into_inner());
    if pending.as_ref().is_some_and(|(id,_)|*id==ticket) {
        if let Some((_,reply))=pending.take(){let _=reply.send(started);}
    }
}

pub(crate) async fn preview_on_pet(window:&WebviewWindow,pet:&WebviewWindow,action:Value)->Result<(),String>{
    let preview=window.state::<PublicPreview>();
    let ticket=preview.sequence.fetch_add(1,Ordering::Relaxed)+1;
    let (send,receive)=tokio::sync::oneshot::channel();
    {
        let mut pending=preview.pending.lock().unwrap_or_else(|p|p.into_inner());
        if pending.is_some(){return Err("上一个动作正在准备试播，请稍后再试。".into());}
        *pending=Some((ticket,send));
    }
    let sent=pet.emit("prototype-preview-action",json!({"ticket":ticket,"action":action})).is_ok();
    let started=sent && matches!(tokio::time::timeout(Duration::from_secs(3),receive).await,Ok(Ok(true)));
    let mut pending=preview.pending.lock().unwrap_or_else(|p|p.into_inner());
    if pending.as_ref().is_some_and(|(id,_)|*id==ticket){pending.take();}
    if !started {return Err("桌宠正在忙，稍后再试。".into());}
    Ok(())
}

#[tauri::command]
pub async fn try_public_action(window:WebviewWindow,role_id:String,id:String,use_cached:bool)->Result<usize,String>{
    let auth=account(&window)?;
    let accounts=window.state::<Accounts>();
    let roles=window.state::<Roles>();
    let active=|| accounts.role_identity().is_some_and(|(owner,assigned)|owner==auth.0 &&
        roles.active(Some((&owner,assigned.as_deref())))==role_id);
    let pet=window.app_handle().get_webview_window("pet").ok_or("请先显示桌宠。")?;
    if !active() || !pet.is_visible().unwrap_or(false) {return Err("请先在桌面启用并显示这个角色。".into());}
    let library=window.state::<Actions>();
    let (client,origin)=accounts.public_http();
    if !asset_id(&id){return Err("无效的动作编号。".into());}
    let mut loaded=None;
    let action=if use_cached {
        let visual=offline_public_photo(&library,&role_id,&id)?;
        let selected=action_role_shape(&roles,&role_id)?;
        if visual["frameWidth"].as_u64()!=Some(selected["cellWidth"].as_u64().unwrap_or(192)) ||
            visual["frameHeight"].as_u64()!=Some(selected["cellHeight"].as_u64().unwrap_or(208)) {
            return Err("动作与当前角色不匹配。".into());
        }
        visual
    }else{
        let (row,bytes,digest)=fetch_for_play(client,origin,&library,&action_role_shape(&roles,&role_id)?,&id,None).await?;
        let art=visual(&row,&bytes);
        loaded=Some((bytes,digest));
        art
    };
    if account(&window)?!=auth || !active() || !pet.is_visible().unwrap_or(false){return Err("桌面角色已切换。".into());}
    let preview=window.state::<PublicPreview>();
    let duration=action["frameCount"].as_u64().unwrap_or(1)*action["frameMs"].as_u64().unwrap_or(90);
    preview_on_pet(&window,&pet,action).await?;
    if let Some((bytes,digest))=loaded.filter(|(bytes,_)|bytes.len()<=role_cache::SHEET_LIMIT) {
        if account(&window)?!=auth || !active(){return Err("桌面角色已切换。".into());}
        let cache=preview.trial.clone();
        cache.lock().unwrap().0=Some(Trial{auth,role:role_id,id,digest,bytes,expires:Instant::now()+TRIAL_TTL});
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(TRIAL_TTL).await;
            cache.lock().unwrap().expire(Instant::now());
        });
    }
    Ok(duration as usize)
}
#[tauri::command]
pub async fn stage_action(window:WebviewWindow,role_id:String)->Result<Option<Value>,String>{
    let (_,token)=target(&window,&role_id)?;
    let library=window.state::<Actions>();
    let _guard=library.pending.try_lock().map_err(|_|"请等待动作操作完成。")?;
    let role=window.state::<Roles>().visual(&role_id)?;
    let width=role["cellWidth"].as_u64().unwrap_or(192) as usize;
    let height=role["cellHeight"].as_u64().unwrap_or(208) as usize;
    let (send,receive)=tokio::sync::oneshot::channel();
    window.dialog().file().set_parent(&window).set_title("选择横向 WebP 动作图集")
        .add_filter("WebP 图集",&["webp"]).pick_file(move|file|{let _=send.send(file);});
    let Some(file)=receive.await.map_err(|_|"无法选择动作图集。")? else {return Ok(None);};
    let path=file.into_path().map_err(|_|"无法读取动作图集。")?;
    if !path.extension().and_then(|ext|ext.to_str()).is_some_and(|ext|ext.eq_ignore_ascii_case("webp")){
        return Err("请选择 .webp 格式的图集。".into());
    }
    let (bytes,frames)=tauri::async_runtime::spawn_blocking(move||{
        let bytes=role_cache::read_regular(&path,role_cache::SHEET_LIMIT)?;
        let frames=inspect(&bytes,width,height)?;
        Ok::<_,String>((bytes,frames))
    }).await.map_err(|_|"图集校验失败。")??;
    if !target(&window,&role_id).is_ok_and(|record|record.1==token){return Ok(None);}
    let id=library.serial.fetch_add(1,Ordering::Relaxed).to_string();
    let display=json!({"draftId":id,"roleId":role_id,"frameWidth":width,"frameHeight":height,
        "frameCount":frames,"frameMs":90,"imageUrl":format!("data:image/webp;base64,{}",STANDARD.encode(&bytes))});
    *library.draft.lock().unwrap_or_else(|p|p.into_inner())=
        Some(Draft{id,role:role_id,token,bytes,created:Instant::now(),width,height,frames});
    Ok(Some(display))
}

// No path or upload command crosses this boundary. The native sheet validation is
// intentionally repeated at save time; the preview is neither authority nor state.
#[tauri::command]
pub fn action_scope(window:WebviewWindow)->Result<String,String>{Ok(account(&window)?.0)}
fn fit_name(raw:&str,tail:&str)->String{
    let mut s=String::new();
    let mut n=tail.encode_utf16().count();
    for c in raw.chars(){ n+=c.len_utf16(); if n>24{break;} s.push(c); }
    format!("{}{tail}",s.trim_end())
}
fn unique_name(raw:&str, mut exists:impl FnMut(&str)->bool)->String{
    let mut next=fit_name(raw,"");
    let mut index=1;
    while exists(&next){index+=1; next=fit_name(raw,&format!(" {index}"));}
    next
}
impl Actions{
    fn private_import_row(&self,owner:&str,role:&str,raw:&str,ms:usize,width:usize,height:usize,bytes:Vec<u8>,
        preview:bool,valid:impl Fn()->bool)->Result<Value,String>{
        if !valid() || raw.trim().is_empty() || raw.chars().count()>120 || raw.chars().any(char::is_control) ||
           !(40..=1000).contains(&ms) || bytes.is_empty() || bytes.len()>role_cache::SHEET_LIMIT{return Err("无效的名称、文件或帧间隔。".into());}
        self.private_base(owner,role)?;
        let frames=inspect(&bytes,width,height)?;
        let hex:String=Sha256::digest(&bytes).iter().map(|b|format!("{b:02x}")).collect();
        let id=local_id(&format!("private:{hex}"));
        let local=self.private_list(owner,role);
        // Old private actions have random ids. Compare their actual contents if sizes match.
        for row in &local{
            if row.id==id || (row.cache_bytes==bytes.len() && self.private_base(owner,role).ok()
                .and_then(|dir|role_cache::read_regular(&dir.join(&row.id).join("sheet.webp"),role_cache::SHEET_LIMIT).ok()).is_some_and(|b|b==bytes)){
                return Ok(json!({"state":"duplicate","id":row.id,"name":row.name,"frames":frames,"fingerprint":hex}));
            }
        }
        let public=self.list(role);
        let name=unique_name(raw.trim(),|candidate|local.iter().chain(public.iter()).any(|r|r.name==candidate));
        let conflict=name!=fit_name(raw.trim(),"");
        if !preview{self.install_private(owner,role,&id,&name,ms,width,height,frames,bytes,valid)?;}
        Ok(json!({"state":if preview{"ready"}else{"saved"},"id":id,"name":name,"frames":frames,"fingerprint":hex,"conflict":conflict}))
    }
}
#[tauri::command]
pub async fn private_import(window:WebviewWindow,role_id:String,owner:String,name:String,frame_ms:usize,data:String,preview:bool)->Result<Value,String>{
    let auth=account(&window)?;
    if owner!=auth.0 || !role_ok(&role_id) || data.len()>role_cache::SHEET_LIMIT.div_ceil(3)*4{return Err("账号、角色或文件大小无效。".into());}
    let shape=action_role_shape(&window.state::<Roles>(),&role_id)?;
    let (w,h)=(shape["cellWidth"].as_u64().unwrap_or(192) as usize,shape["cellHeight"].as_u64().unwrap_or(208) as usize);
    let app=window.app_handle().clone();
    let result=tauri::async_runtime::spawn_blocking(move||{
        let library=app.state::<Actions>();
        let _guard=library.pending.blocking_lock();
        let valid=||account(&window).is_ok_and(|session|session==auth);
        let bytes=STANDARD.decode(data).map_err(|_|"无法读取动作图集。")?;
        let out=library.private_import_row(&owner,&role_id,&name,frame_ms,w,h,bytes,preview,valid)?;
        if !valid(){return Err("账号已切换。".into());}
        if out["state"]=="saved"{let _=window.emit("prototype-actions-changed",&role_id);crate::desktop_menu::refresh(&app);}
        Ok(out)
    }).await.map_err(|_|"校验动作失败。")?;
    result
}

async fn publish_action(client:&Client,origin:&Url,token:&str,draft:&Draft,name:&str,frame_ms:usize,
    current:impl Fn()->bool)->Result<Detail,String>{
    let url=origin.join("/api/pets/assets?kind=action").map_err(|_|"动作库地址无效。")?;
    let seed:Catalogue=query(client,url).await?;
    if seed.items.len()>24 || !seed.items.iter().all(PublicAction::valid){
        return Err("公开动作库不可用，未上传动作。".into());
    }
    if !current(){return Err("账号或角色已切换，未上传。".into());}
    let metadata=json!({"kind":"action","roleId":draft.role,"name":name,"frameWidth":draft.width,
        "frameHeight":draft.height,"frameCount":draft.frames,"frameMs":frame_ms});
    let part=reqwest::multipart::Part::bytes(draft.bytes.clone()).file_name("sheet.webp")
        .mime_str("image/webp").map_err(|_|"图片格式不正确。")?;
    let form=reqwest::multipart::Form::new().text("metadata",metadata.to_string()).part("file",part);
    let url=origin.join("/api/upload").map_err(|_|"公开动作库地址无效。")?;
    let time=SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis();
    let response=client.post(url).bearer_auth(token).header("x-pets-public-asset","1")
        .header("x-request-timestamp",time.to_string()).header("cache-control","no-store")
        .timeout(Duration::from_secs(90)).multipart(form).send().await
        .map_err(|_|"上传未确认，请先在公开动作库查看。")?;
    if !response.status().is_success(){return Err("公开动作失败，请稍后重试。".into());}
    let bytes=bounded(response,256*1024).await.map_err(|err|err.message)?;
    let parsed:Reply<Detail>=serde_json::from_slice(&bytes).map_err(|_|"公开动作返回结果无效。")?;
    if !parsed.success {return Err("公开动作失败，请稍后重试。".into());}
    Ok(parsed.data)
}

#[tauri::command]
pub async fn save_action(window:WebviewWindow,role_id:String,draft_id:String,name:String,frame_ms:usize)->Result<Value,String>{
    let name=name.trim();
    if name.is_empty() || name.encode_utf16().count()>24 || name.chars().any(char::is_control) ||
       !(40..=1000).contains(&frame_ms) {return Err("请输入 1–24 个字符的名称和 40–1000 毫秒的帧间隔。".into());}
    let (owner,token)=target(&window,&role_id)?;
    let library=window.state::<Actions>();
    let _guard=library.pending.try_lock().map_err(|_|"请等待动作操作完成。")?;
    let draft=library.claim_draft(&draft_id,&role_id,&token)?;
    let accounts=window.state::<Accounts>();
    let (client,origin)=accounts.public_http();
    let current=||window.app_handle().get_webview_window("actions").is_some() &&
        target(&window,&role_id).is_ok_and(|record|record.0==owner && record.1==token);
    let detail=match publish_action(client,origin,&token,&draft,name,frame_ms,current).await {
        Ok(detail)=>detail,
        Err(error)=>{
            if current(){*library.draft.lock().unwrap_or_else(|p|p.into_inner())=Some(draft);}
            return Err(error);
        }
    };
    let saved=async {
        let Detail{action,mut files}=detail;
        if !action.valid() || action.role_id!=role_id || action.frame_width!=draft.width ||
            action.frame_height!=draft.height || action.frame_count!=draft.frames || files.len()!=1 ||
            files[0].name!="sheet.webp" || files[0].bytes==0 || files[0].bytes>role_cache::SHEET_LIMIT ||
            files[0].sha256.len()!=64 || !role_cache::hex(&files[0].sha256) || !current() {return None;}
        let file=files.pop()?;
        let bytes=fetch_media(client,origin,&action.id,&file,Some(draft.bytes)).await.ok()?;
        if !current() || inspect(&bytes,action.frame_width,action.frame_height).ok()!=Some(action.frame_count){return None;}
        let row=Saved{id:local_id(&action.id),role_id:role_id.clone(),source_role_id:role_id.clone(),name:action.name,
            frame_width:action.frame_width,frame_height:action.frame_height,frame_count:action.frame_count,
            frame_ms:action.frame_ms,public_asset_id:action.id,cache_version:action.version,cache_bytes:bytes.len(),cache_downloaded:false};
        library.install(row,bytes).ok()
    }.await;
    match saved {
        Some(row)=>{
            let _=window.emit("prototype-actions-changed",&role_id);
            crate::desktop_menu::refresh(window.app_handle());
            serde_json::to_value(row).map_err(|_|"保存动作结果失败。".into())
        },
        None=>Ok(json!({"publicCacheIncomplete":true})),
    }
}

#[tauri::command]
pub async fn publish_local_action(window:WebviewWindow,role_id:String,id:String)->Result<Value,String>{
    let (owner,token)=target(&window,&role_id)?;
    let library=window.state::<Actions>();
    let _guard=library.pending.try_lock().map_err(|_|"请等待动作操作完成。")?;
    let mut row=library.private_row(&owner,&role_id,&id)?;
    if !row.public_asset_id.is_empty(){return Err("该动作已有公开记录，请直接切换可见状态。".into());}
    if row.name.trim().is_empty()||row.name.encode_utf16().count()>24||row.name.chars().any(char::is_control){
        return Err("名称无效：请使用 1–24 个字符。".into());
    }
    let accounts=window.state::<Accounts>();
    owned_actions(&accounts,&token,&role_id,&[]).await?;
    let directory=library.private_base(&owner,&role_id)?.join(&id);
    let bytes=role_cache::read_regular(&directory.join("sheet.webp"),role_cache::SHEET_LIMIT)?;
    if inspect(&bytes,row.frame_width,row.frame_height)?!=row.frame_count{return Err("本机动作帧数不匹配。".into());}
    let draft=Draft{id,role:role_id.clone(),token:token.clone(),bytes,created:Instant::now(),
        width:row.frame_width,height:row.frame_height,frames:row.frame_count};
    let current=||target(&window,&role_id).is_ok_and(|record|record.0==owner && record.1==token);
    let (client,origin)=accounts.public_http();
    let result=publish_action(client,origin,&token,&draft,&row.name,row.frame_ms,current).await?.action;
    if !result.valid()||result.role_id!=role_id||result.frame_width!=row.frame_width||
        result.frame_height!=row.frame_height||result.frame_count!=row.frame_count||result.frame_ms!=row.frame_ms {
        return Err("无法确认公开动作。".into());
    }
    let info=owned_actions(&accounts,&token,&role_id,&[&result.id]).await?;
    if !info.items.iter().any(|item|item.id==result.id&&!item.hidden){
        return Err("该动作已有公开副本，但它不是当前账号发布的。".into());
    }
    if !current(){return Err("账号或角色已切换。".into());}
    row.public_asset_id=result.id;
    let mut tmp=tempfile::NamedTempFile::new_in(&directory).map_err(|_|"动作已公开，本机状态保存失败。")?;
    use std::io::Write;
    tmp.write_all(&serde_json::to_vec(&row).map_err(|_|"本机动作信息无效。")?)
        .map_err(|_|"动作已公开，本机状态保存失败。")?;
    tmp.persist(directory.join("action.json")).map_err(|_|"动作已公开，本机状态保存失败。")?;
    let _=window.emit("prototype-actions-changed",&role_id);
    Ok(visibility_row(row,Some(&info)))
}

#[tauri::command]
pub async fn set_action_visibility(window:WebviewWindow,role_id:String,id:String,hidden:bool)->Result<Value,String>{
    let (owner,token)=target(&window,&role_id)?;
    let library=window.state::<Actions>();
    let _guard=library.pending.try_lock().map_err(|_|"请等待动作操作完成。")?;
    let row=library.owned_row(&owner,&role_id,&id)?;
    if !asset_id(&row.public_asset_id){return Err("该动作还没有公开记录。".into());}
    let accounts=window.state::<Accounts>();
    let data=accounts.request(Method::PATCH,&format!("/api/pets/assets/{}/visibility",row.public_asset_id),
        Some(&token),Some(json!({"hidden":hidden})),None).await.map_err(|err|err.message)?;
    let remote:Visibility=serde_json::from_value(data).map_err(|_|"未确认公开状态，请刷新后重试。")?;
    if remote.id!=row.public_asset_id||remote.hidden!=hidden||!target(&window,&role_id).is_ok_and(|record|record==(owner,token)){
        return Err("公开状态未确认，请刷新后重试。".into());
    }
    let _=window.emit("prototype-actions-changed",&role_id);
    Ok(visibility_row(row,Some(&OwnedActions{items:vec![remote],public_ids:vec![],visibility_enabled:true})))
}

pub async fn photo_choices(client:&Client,origin:&Url,library:&Actions,owner:&str,selected:&Value)->Vec<Value>{
    let Some(role)=selected["id"].as_str()else{return vec![];};
    let mut result=std::collections::BTreeMap::new();
    let mut before=None::<String>;
    let mut visited=std::collections::BTreeSet::new();
    for _ in 0..8{
        let Ok(mut url)=origin.join("/api/pets/assets")else{break;};
        url.query_pairs_mut().append_pair("kind","action");
        if let Some(id)=before.as_ref(){url.query_pairs_mut().append_pair("before",id);}
        let Ok(page)=query::<Catalogue>(client,url).await else{
            // When offline, valid previously downloaded actions are still available for preview.
            for row in library.list(role){
                let id=format!("public:{}",row.public_asset_id);
                result.entry(id.clone()).or_insert_with(||json!({"id":id,"name":row.name,"source":"public"}));
            }
            break;
        };
        for item in page.items.iter().take(24).filter(|item|item.valid()&&item.compatible(selected)){
            let id=format!("public:{}",item.id);
            result.insert(id.clone(),json!({"id":id,"name":item.name,"source":"public"}));
        }
        before=page.next.filter(|id|asset_id(id)&&visited.insert(id.clone()));
        if before.is_none(){break;}
    }
    for local in library.private_list(owner,role){
        if !local.public_asset_id.is_empty(){result.remove(&format!("public:{}",local.public_asset_id));}
        result.insert(local.id.clone(),json!({"id":local.id,"name":local.name,"source":"local"}));
    }
    result.into_values().collect()
}

pub(crate) const ROLE_MOTIONS:&[&str]=&["idle","runRight","runLeft","wave","jump","think","lookAround","typing","lunch","end-of-day","water","stretch","look-away","missYou","loveYou","hug","cheer","shy"];
// Reuse the same validated catalogue sheet and local cache identity as the action-library downloader.
pub(crate) fn offline_public_photo(library:&Actions,role:&str,id:&str)->Result<Value,String>{
    if !asset_id(id){return Err("动作编号无效。".into());}
    library.timer_visual(role,&local_id(id))
}
pub(crate) async fn catalogue_page(client:&Client,origin:&Url,selected:&Value,before:Option<&str>)->Result<(Vec<PublicAction>,Option<String>),String>{
    let mut url=origin.join("/api/pets/assets").map_err(|_|"动作库地址无效。")?;
    url.query_pairs_mut().append_pair("kind","action");
    if let Some(id)=before{url.query_pairs_mut().append_pair("before",id);}
    let page:Catalogue=query(client,url).await?;
    if page.items.len()>24||!page.items.iter().all(PublicAction::valid)||
        page.next.as_ref().is_some_and(|id|!asset_id(id)||Some(id.as_str())==before){return Err("公开动作列表无效。".into());}
    Ok((page.items.into_iter().filter(|row|row.compatible(selected)).collect(),page.next))
}
impl Actions{
    pub(crate) fn desktop_menu(&self, owner:&str, role:&str, equipped:&[crate::action_preferences::LocalUse])->Vec<(String,String)> {
        // As in the old desktop menu, a downloaded public cache isn't itself a menu item.
        self.private_list(owner,role).into_iter().chain(self.list(role))
            .filter(|row|row.public_asset_id.is_empty()||equipped.iter().any(|entry|entry.id==row.id))
            .take(80).map(|row|(row.id,row.name)).collect()
    }
    pub(crate) fn cached_pool(&self,owner:&str,role:&str)->Vec<(String,Option<String>)>{
        self.private_list(owner,role).into_iter().chain(self.list(role)).map(|row|{
            (row.id,(!row.public_asset_id.is_empty()).then_some(row.public_asset_id))
        }).collect()
    }
    pub(crate) fn warm_root(&self)->PathBuf{self.root.join(".background")}
}
pub async fn notice_asset(client:&Client,origin:&Url,library:&Actions,selected:&Value,id:&str)->Result<Value,String>{
    let (row,bytes,_)=fetch_for_play(client,origin,library,selected,id,None).await?;
    let mut data=visual(&row,&bytes);data["official"]=json!(true);
    Ok(data)
}
pub(crate) async fn fetch_for_play(client:&Client,origin:&Url,library:&Actions,selected:&Value,id:&str,
    prior:Option<Vec<u8>>)->Result<(Saved,Vec<u8>,String),String>{
    if !asset_id(id){return Err("无效的动作编号。".into());}
    let url=origin.join(&format!("/api/pets/assets/{id}")).map_err(|_|"动作地址无效。")?;
    let Detail{action,mut files}=query::<Detail>(client,url).await?;
    if !action.valid()||action.id!=id||!action.compatible(selected)||files.len()!=1||
        files[0].name!="sheet.webp"||files[0].bytes==0||files[0].bytes>role_cache::SHEET_LIMIT||
        files[0].sha256.len()!=64||!role_cache::hex(&files[0].sha256){return Err("动作与当前角色不匹配。".into());}
    let media=files.pop().unwrap();
    let bytes=fetch_media(client,origin,id,&media,prior.or_else(||library.row(&action.role_id,&local_id(id)).ok()
        .and_then(|row|library.read_sheet(&row).ok()))).await?;
    let (width,height,expected)=(action.frame_width,action.frame_height,action.frame_count);
    let bytes=tauri::async_runtime::spawn_blocking(move||{
        if inspect(&bytes,width,height)?!=expected{return Err("动作帧数不匹配。".to_owned());}
        Ok(bytes)
    }).await.map_err(|_|"动作无法验证。")??;
    let row=Saved{id:local_id(id),role_id:action.role_id.clone(),source_role_id:action.role_id,name:action.name,
        frame_width:width,frame_height:height,frame_count:expected,frame_ms:action.frame_ms,
        public_asset_id:id.into(),cache_version:action.version,cache_bytes:bytes.len(),cache_downloaded:false};
    Ok((row,bytes,media.sha256))
}

async fn checked_action_download(client:&Client,origin:&Url,selected:&Value,id:&str,
    local:impl FnOnce(&Media)->Result<Option<Vec<u8>>,String>)->Result<(PublicAction,Vec<u8>),String>{
    let url=origin.join(&format!("/api/pets/assets/{id}")).map_err(|_|"动作地址无效。")?;
    let Detail{action,mut files}=query::<Detail>(client,url).await?;
    if !action.valid() || action.id!=id || !action.compatible(selected) || files.len()!=1 ||
        files[0].name!="sheet.webp" || files[0].bytes==0 || files[0].bytes>role_cache::SHEET_LIMIT ||
        files[0].sha256.len()!=64 || !role_cache::hex(&files[0].sha256) {
        return Err("该动作不属于当前角色或帧规格不兼容。".into());
    }
    let media=files.pop().unwrap();
    let candidate=local(&media)?;
    let bytes=fetch_media(client,origin,id,&media,candidate).await?;
    Ok((action,bytes))
}

#[tauri::command]
pub async fn install_action(window:WebviewWindow,id:String)->Result<Saved,String>{
    if !asset_id(&id) {return Err("动作 ID 无效。".into());}
    let library=window.state::<Actions>();
    let _guard=library.pending.try_lock().map_err(|_|"请等待动作操作完成。")?;
    let role=library.target().ok_or("请先选择角色。")?;
    let auth=target(&window,&role)?;
    let selected=window.state::<Roles>().visual(&role)?;
    let accounts=window.state::<Accounts>();
    let (client,origin)=accounts.public_http();
    let cached=library.row(&role,&local_id(&id)).ok();
    let (action,bytes)=checked_action_download(client,origin,&selected,&id,|media|{
        // The server detail has been rechecked before considering a local copy.
        if target(&window,&role)?!=auth{return Err("账号或角色已切换，未保存。".into());}
        let trial=window.state::<PublicPreview>().trial.lock().unwrap()
            .take(&auth,&role,&id,&media.sha256,media.bytes,Instant::now());
        Ok(trial.or_else(||cached.as_ref().and_then(|row|library.read_sheet(row).ok())))
    }).await?;
    let expected=action.frame_count;
    let (width,height)=(action.frame_width,action.frame_height);
    let bytes=tauri::async_runtime::spawn_blocking(move||{
        if inspect(&bytes,width,height)?!=expected{return Err("公开动作帧数不匹配。".into());}
        Ok::<_,String>(bytes)
    }).await.map_err(|_|"无法验证动作图集。")??;
    if !target(&window,&role).is_ok_and(|record|record==auth){return Err("账号或角色已切换，未保存。".into());}
    let row=Saved{id:local_id(&id), role_id:role.clone(), name:action.name, public_asset_id:id,source_role_id:role,
        frame_width:width,frame_height:height,frame_count:expected,frame_ms:action.frame_ms, cache_version:action.version,
        cache_bytes:bytes.len(),cache_downloaded:cached.is_none_or(|r|r.cache_downloaded)};
    let saved=library.install(row,bytes)?;
    crate::desktop_menu::refresh(window.app_handle());
    crate::music_audio::refresh_choice(window.app_handle(),&saved.role_id);
    Ok(saved)
}
#[tauri::command]
pub fn clear_action(window:WebviewWindow,id:String,bytes:usize)->Result<Value,String>{
    if !asset_id(&id){return Err("动作 ID 无效。".into());}
    let library=window.state::<Actions>();
    let _guard=library.pending.try_lock().map_err(|_|"请等待动作操作完成。")?;
    let role=library.target().ok_or("请先选择角色。")?;
    target(&window,&role)?;
    let row=library.row(&role,&local_id(&id))?;
    if !row.cache_downloaded || row.cache_bytes!=bytes{return Err("该动作不是可清理的下载缓存。".into());}
    let dir=library.directory(&role)?;
    let tmp=tempfile::Builder::new().prefix(".remove-action-").tempdir_in(&dir).map_err(|_|"清理动作失败。")?;
    fs::rename(dir.join(&row.id),tmp.path().join("asset")).map_err(|_|"清理动作失败。")?;
    crate::desktop_menu::refresh(window.app_handle());
    crate::music_audio::refresh_choice(window.app_handle(),&role);
    Ok(json!({"ok":true,"localId":row.id,"cleanupPending":false}))
}

#[tauri::command]
pub fn try_action(window:WebviewWindow,role_id:String,id:String)->Result<(),String>{
    let (owner,_)=target(&window,&role_id)?;
    let accounts=window.state::<Accounts>();
    let roles=window.state::<Roles>();
    let identity=accounts.role_identity().filter(|auth|auth.0==owner).ok_or("请登录桌宠。")?;
    let active=roles.active(Some((&owner,identity.1.as_deref())));
    let pet=window.app_handle().get_webview_window("pet").ok_or("请先显示桌宠。")?;
    if active!=role_id || !pet.is_visible().unwrap_or(false){return Err("请先在桌面启用并显示这个角色。".into());}
    if let Some(motion)=id.strip_prefix("motion-") {
        let allowed=["water","stretch","lunch","look-away","end-of-day"];
        if !allowed.contains(&motion) || (role_id!="chibi-glasses" && roles.visual(&role_id)?["motions"][motion].is_null()){
            return Err("这个角色没有该动作素材。".into());
        }
        return pet.emit("prototype-motion",motion).map_err(|_|"无法试播动作。".into());
    }
    let library=window.state::<Actions>();
    pet.emit("prototype-play-action",library.owned_visual(&owner,&role_id,&id)?)
        .map_err(|_|"无法试播动作。".into())
}

#[tauri::command]
pub fn close_actions(window:WebviewWindow)->Result<(),String>{
    if window.label()!="actions"{return Err("请在动作库窗口操作。".into());}
    window.close().map_err(|_|"无法关闭窗口。".into())
}

#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn download_after_preview_refreshes_visibility_reuses_bytes_and_fetches_changed_art(){
        use std::{io::{BufRead,BufReader,Write},net::TcpListener,thread};
        const ID:&str="abcdefabcdefabcdefabcdef";
        let mut stream=Vec::new();
        let media_path=format!("/uploads/pet-community-{ID}-0.webp");
        let digest=|bytes:&[u8]|Sha256::digest(bytes).iter().map(|n|format!("{n:02x}")).collect::<String>();
        let detail=|bytes:&[u8]|serde_json::to_vec(&json!({"success":true,"data":{
            "id": ID,"kind":"action","roleId":"jingjing","name":"试播测试",
            "frameWidth":192,"frameHeight":208,"frameCount":1,"frameMs":80,
            "files":[{"name":"sheet.webp","path":media_path,"bytes":bytes.len(),"sha256":digest(bytes)}]
        }})).unwrap();
        let route=format!("/api/pets/assets/{ID}");
        stream.push((route.clone(),200,detail(b"first")));
        stream.push((route.clone(),404,vec![]));
        stream.push((route,200,detail(b"other")));
        stream.push((media_path,200,b"other".to_vec()));
        let listener=TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let origin=Url::parse(&format!("http://{}",listener.local_addr().unwrap())).unwrap();
        let worker=thread::spawn(move||{
            for (path,status,body) in stream{
                let began=Instant::now();
                let mut socket=loop{
                    match listener.accept(){
                        Ok((socket,_))=>break socket,
                        Err(err) if err.kind()==std::io::ErrorKind::WouldBlock && began.elapsed()<Duration::from_secs(3)=>{
                            thread::sleep(Duration::from_millis(10));
                        }
                        Err(err)=>panic!("request {path}: {err}"),
                    }
                };
                socket.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
                let mut reader=BufReader::new(&mut socket);
                let mut line=String::new();
                reader.read_line(&mut line).unwrap();
                assert!(line.starts_with(&format!("GET {path} HTTP/1.1")), "{line:?}");
                while !matches!(line.as_str(),"\r\n"|""){
                    line.clear();reader.read_line(&mut line).unwrap();
                }
                write!(socket,"HTTP/1.1 {status} Test\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",body.len()).unwrap();
                socket.write_all(&body).unwrap();
            }
        });
        let auth=("owner".into(),"session".into());
        let fresh=||TrialCache(Some(Trial{auth:auth.clone(),role:"jingjing".into(),id:ID.into(),
            digest:digest(b"first"),bytes:b"first".to_vec(),expires:Instant::now()+TRIAL_TTL}));
        let role=json!({"id":"jingjing","cellWidth":192,"cellHeight":208});
        tauri::async_runtime::block_on(async{
            let client=Client::builder().no_proxy().timeout(Duration::from_secs(3)).build().unwrap();
            let mut cache=fresh();
            let (_,bytes)=checked_action_download(&client,&origin,&role,ID,|file|
                Ok(cache.take(&auth,"jingjing",ID,&file.sha256,file.bytes,Instant::now()))).await.unwrap();
            assert_eq!(bytes,b"first");
            let hidden=checked_action_download(&client,&origin,&role,ID,|_|panic!("must not consult a trial for a hidden action")).await;
            assert!(hidden.is_err());
            let mut cache=fresh();
            let (_,bytes)=checked_action_download(&client,&origin,&role,ID,|file|
                Ok(cache.take(&auth,"jingjing",ID,&file.sha256,file.bytes,Instant::now()))).await.unwrap();
            assert_eq!(bytes,b"other");
        });
        worker.join().unwrap();
    }
    #[test]
    fn preview_cache_requires_matching_session_role_asset_digest_and_length(){
        let now=Instant::now();
        let auth=("owner".to_owned(),"session".to_owned());
        let mut cache=TrialCache(Some(Trial{auth:auth.clone(),role:"role".into(),id:"id".into(),digest:"same".into(),
            bytes:vec![1,2],expires:now+TRIAL_TTL}));
        assert!(cache.take(&("owner".into(),"other".into()),"role","id","same",2,now).is_none());
        assert!(cache.take(&auth,"other","id","same",2,now).is_none());
        assert!(cache.take(&auth,"role","other","same",2,now).is_none());
        assert!(cache.take(&auth,"role","id","changed",2,now).is_none());
        assert!(cache.take(&auth,"role","id","same",1,now).is_none());
        assert_eq!(cache.take(&auth,"role","id","same",2,now),Some(vec![1,2]));
        assert!(cache.take(&auth,"role","id","same",2,now).is_none());
    }
    #[test]
    fn preview_cache_releases_expired_bytes(){
        let now=Instant::now();
        let auth=("owner".to_owned(),"session".to_owned());
        let mut cache=TrialCache(Some(Trial{auth:auth.clone(),role:"role".into(),id:"id".into(),digest:"same".into(),
            bytes:vec![1],expires:now+TRIAL_TTL}));
        assert!(cache.take(&auth,"role","id","same",1,now+TRIAL_TTL).is_none());
        assert!(cache.0.is_none());
    }

    #[test]
    fn action_publication_stops_at_failed_catalog_probe() {
        use std::{io::{Read,Write},net::TcpListener,thread};
        let listener=TcpListener::bind("127.0.0.1:0").unwrap();
        let origin=Url::parse(&format!("http://{}",listener.local_addr().unwrap())).unwrap();
        let worker=thread::spawn(move||{
            let (mut socket,_)=listener.accept().unwrap();
            socket.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
            let mut header=vec![];
            let mut chunk=[0;512];
            while !header.ends_with(b"\r\n\r\n") {
                let size=socket.read(&mut chunk).unwrap();
                assert!(size>0);
                header.extend_from_slice(&chunk[..size]);
            }
            let text=String::from_utf8(header).unwrap();
            assert!(text.starts_with("GET /api/pets/assets?kind=action HTTP/1.1"));
            assert!(!text.to_ascii_lowercase().contains("authorization:"));
            socket.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap();
        });
        tauri::async_runtime::block_on(async{
            let client=Client::builder().no_proxy().build().unwrap();
            let draft=Draft{id:"one".into(),role:"jingjing".into(),token:"fixture".into(),
                bytes:vec![1,2,3],created:Instant::now(),width:192,height:208,frames:1};
            let result=publish_action(&client,&origin,"fixture",&draft,"测试",90,||true).await;
            assert!(result.is_err());
        });
        worker.join().unwrap();
    }

    #[test]
    fn private_batch_checks_no_overwrite_or_account_role_leak() {
        use image::{codecs::webp::WebPEncoder,ExtendedColorType};
        fn strip(c:u8)->Vec<u8>{let mut out=vec![];let pixels=(0..8).flat_map(|n|[c,23,21,if n%2==0{0}else{255}]).collect::<Vec<u8>>();
            WebPEncoder::new_lossless(&mut out).encode(&pixels,4,2,ExtendedColorType::Rgba8).unwrap();out}
        let tmp=tempfile::tempdir().unwrap();let path=tmp.path().join("library");
        let library=Actions::new(Some(path.clone())).unwrap();
        let owner="aaaaaaaaaaaaaaaaaaaaaaaa";let other="bbbbbbbbbbbbbbbbbbbbbbbb";
        let import=|r:&str,c:u8,preview|library.private_import_row(owner,r,"挥手",90,2,2,strip(c),preview,||true).unwrap();
        assert_eq!(import("jingjing",23,true)["state"],"ready");assert!(!path.exists());
        assert!(library.private_import_row(owner,"jingjing","挥手",90,2,2,b"bad".to_vec(),false,||true).is_err());
        let first=import("jingjing",23,false);
        assert_eq!(import("jingjing",23,false)["state"],"duplicate");assert_eq!(import("jingjing",70,true)["conflict"],true);
        assert_eq!(import("jingjing",70,false)["name"],"挥手 2");assert_eq!(import("xingjiuqi",70,false)["name"],"挥手");
        let reload=Actions::new(Some(path)).unwrap();assert_eq!(reload.private_list(owner,"jingjing").len(),2);
        assert_eq!(reload.private_list(owner,"xingjiuqi").len(),1);assert!(reload.private_list(other,"jingjing").is_empty());
        assert_eq!(reload.private_row(owner,"jingjing",first["id"].as_str().unwrap()).unwrap().name,"挥手");
        assert_eq!(reload.target(),None);
    }

    #[test]
    fn validates_transparent_strips_and_caches_by_role_and_id() {
        use image::{codecs::webp::WebPEncoder, ExtendedColorType};
        let mut alpha=Vec::new();
        let mut opaque=Vec::new();
        let rgba:Vec<u8>=(0..64).flat_map(|i|[90,120,50,if i%2==0 {0}else{255}]).collect();
        WebPEncoder::new_lossless(&mut alpha).encode(&rgba,16,4,ExtendedColorType::Rgba8).unwrap();
        WebPEncoder::new_lossless(&mut opaque).encode(&[50;192],16,4,ExtendedColorType::Rgb8).unwrap();
        assert_eq!(inspect(&alpha,4,4).unwrap(),4);
        assert!(inspect(&alpha,4,2).is_err());
        assert!(inspect(&opaque,4,4).is_err());
        let asset="aaaaaaaaaaaaaaaaaaaaaaaa";
        let id=local_id(asset);
        assert!(id_ok(&id));
        let library=Actions::new(None).unwrap();
        let saved=Saved{id:id.clone(),role_id:"jingjing".into(),name:"动作".into(),frame_width:4,frame_height:4,
            frame_count:4,frame_ms:90,public_asset_id:asset.into(),source_role_id:"jingjing".into(),
            cache_version:None,cache_bytes:alpha.len(),cache_downloaded:true};
        library.install(saved,alpha.clone()).unwrap();
        let same=library.row("jingjing",&id).unwrap();
        assert_eq!(library.read_sheet(&same).unwrap(),alpha);
        assert!(library.row("xingjiuqi",&id).is_err());
        assert!(library.row("jingjing","../../invalid").is_err());
    }
}
