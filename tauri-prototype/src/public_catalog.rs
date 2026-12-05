use std::collections::{BTreeMap,BTreeSet};
use std::time::{SystemTime, UNIX_EPOCH};
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{Client, Url};
use serde::{Deserialize, Serialize};
use sha2::{Digest,Sha256};
use crate::{role_cache::{self,CacheMarker,RolePackage}, roles::Roles};
use tauri::{Manager, WebviewWindow};

use crate::accounts::{bounded, Accounts};

pub fn asset_id(value: &str) -> bool {
    value.len() == 24 && value.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    id: String,
    kind: String,
    role_id: String,
    name: String,
    frame_width: usize,
    frame_height: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    version: Option<String>,
    #[serde(skip_deserializing,skip_serializing_if = "Option::is_none")]
    cache_state: Option<&'static str>,
}

impl Summary {
    fn valid(&self) -> bool {
        asset_id(&self.id) && self.kind == "role" && !self.role_id.is_empty() && self.role_id.len() <= 50 &&
            self.role_id.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-') &&
            !self.name.is_empty() && self.name.encode_utf16().count() <= 30 &&
            (1..=512).contains(&self.frame_width) && (1..=512).contains(&self.frame_height) &&
            self.version.as_ref().is_none_or(|version| version.len() == 64 &&
                version.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)))
    }
}

#[derive(Deserialize, Serialize)]
pub struct Page {
    items: Vec<Summary>,
    #[serde(skip_serializing_if = "Option::is_none")]
    next: Option<String>,
}

#[derive(Deserialize)]
struct Envelope { success: bool, data: Page }

pub(crate) fn request(client: &Client, url: Url) -> reqwest::RequestBuilder {
    let time = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis();
    client.get(url).header("x-request-timestamp", time.to_string()).header("cache-control", "no-store")
}

pub async fn page(client: &Client, origin: &Url, before: Option<&str>) -> Result<Page, String> {
    if before.is_some_and(|id| !asset_id(id)) { return Err("列表页码无效。".into()); }
    let mut url = origin.join("/api/pets/assets").map_err(|_| "公开素材库地址无效。")?;
    url.query_pairs_mut().append_pair("kind", "role");
    if let Some(id) = before { url.query_pairs_mut().append_pair("before", id); }
    let response = request(client, url).send().await.map_err(|_| "无法连接公开素材库。")?;
    if !response.status().is_success() { return Err("无法连接公开素材库。".into()); }
    let bytes = bounded(response, 256 * 1024).await.map_err(|err| err.message)?;
    let value: Envelope = serde_json::from_slice(&bytes).map_err(|_| "公开素材列表无效。")?;
    if !value.success || value.data.items.len() > 24 || !value.data.items.iter().all(Summary::valid) ||
        value.data.next.as_ref().is_some_and(|cursor| !asset_id(cursor) || Some(cursor.as_str()) == before) {
        return Err("公开素材列表无效。".into());
    }
    Ok(value.data)
}

pub(crate) async fn action_role_labels(client:&Client,origin:&Url,mut missing:BTreeSet<String>)
    -> BTreeMap<String,(String,String)> {
    let mut result=BTreeMap::new();
    let mut before=None;
    // Public assets are paginated; only resolve roles needed by the displayed action page.
    for _ in 0..8 {
        if missing.is_empty(){break;}
        let Ok(current)=page(client,origin,before.as_deref()).await else {break;};
        for item in current.items {
            if missing.remove(&item.role_id) {result.insert(item.role_id,(item.name,item.id));}
        }
        before=current.next;
        if before.is_none(){break;}
    }
    result
}

pub async fn thumbnail(client: &Client, origin: &Url, id: &str) -> Result<Option<String>, String> {
    if !asset_id(id) { return Err("素材 ID 无效。".into()); }
    let url = origin.join(&format!("/api/pets/assets/{id}/thumbnail")).map_err(|_| "缩略图地址无效。")?;
    let response = request(client, url).send().await.map_err(|_| "无法读取缩略图。")?;
    if !response.status().is_success() ||
        response.headers().get(reqwest::header::CONTENT_TYPE).and_then(|v| v.to_str().ok())
            .and_then(|v| v.split(';').next()) != Some("image/webp") { return Ok(None); }
    let bytes = bounded(response, 64 * 1024).await.map_err(|err| err.message)?;
    if bytes.len() < 12 || &bytes[..4] != b"RIFF" || &bytes[8..12] != b"WEBP" { return Ok(None); }
    Ok(Some(format!("data:image/webp;base64,{}", STANDARD.encode(bytes))))
}

#[tauri::command]
pub async fn public_roles(window: WebviewWindow, before: Option<String>) -> Result<Page, String> {
    let accounts = window.state::<Accounts>();
    if window.label() != "roles" { return Err("请在角色选择窗口操作。".into()); }
    let owner = accounts.role_identity().ok_or("请先登录。")?.0;
    let (client, origin) = accounts.public_http();
    let mut result = page(client, origin, before.as_deref()).await?;
    if accounts.role_identity().is_none_or(|now| now.0 != owner) { return Err("账号已切换。".into()); }
    let roles = window.state::<Roles>();
    for row in &mut result.items {
        row.cache_state = Some(match roles.cache.metadata(&row.role_id).ok() {
            Some((_, marker)) if marker.asset == row.id => {
                if row.version.is_some() && row.version != marker.version { "outdated" } else { "offline" }
            },
            _ => "missing"
        });
    }
    Ok(result)
}

#[tauri::command]
pub async fn public_role_thumbnail(window: WebviewWindow, id: String) -> Result<Option<String>, String> {
    let accounts = window.state::<Accounts>();
    if window.label() != "roles" { return Err("请在角色选择窗口操作。".into()); }
    let owner = accounts.role_identity().ok_or("请先登录。")?.0;
    let (client, origin) = accounts.public_http();
    let result = thumbnail(client, origin, &id).await?;
    if accounts.role_identity().is_none_or(|now| now.0 != owner) { return Err("账号已切换。".into()); }
    Ok(result)
}

#[derive(Deserialize)]
pub(crate) struct Media {
    pub name: String,
    pub path: String,
    pub bytes: usize,
    pub sha256: String,
}
#[derive(Deserialize)]
struct Detail {
    #[serde(flatten)]
    summary: Summary,
    files: Vec<Media>,
    manifest: serde_json::Value,
}
#[derive(Deserialize)]
struct DetailEnvelope { success: bool, data: Detail }

async fn read_detail(client: &Client, origin: &Url,id: &str) -> Result<Detail,String> {
    if !asset_id(id) { return Err("素材 ID 无效。".into()); }
    let url = origin.join(&format!("/api/pets/assets/{id}")).map_err(|_| "素材地址无效。")?;
    let response = request(client,url).send().await.map_err(|_| "无法读取角色详情。")?;
    if !response.status().is_success() { return Err("角色已下架或不可用。".into()); }
    let buf = bounded(response,256 * 1024).await.map_err(|err| err.message)?;
    let detail=parse_published(&buf)?;
    if detail.summary.id != id { return Err("角色详情与素材不匹配。".into()); }
    Ok(detail)
}

fn parse_published(buffer: &[u8]) -> Result<Detail,String> {
    let envelope:DetailEnvelope = serde_json::from_slice(buffer).map_err(|_| "公开素材返回结果无效。")?;
    let detail=envelope.data;
    if !envelope.success || !detail.summary.valid() || !role_cache::public_id(&detail.summary.role_id) ||
        detail.manifest["id"] != detail.summary.role_id || detail.files.is_empty() || detail.files.len()>18 {
        return Err("公开角色返回结果不匹配。".into());
    }
    let mut total = 0;
    let mut names = BTreeSet::new();
    for item in &detail.files {
        if !role_cache::sheet_name(&item.name) || !names.insert(&item.name) ||
            !(1..=role_cache::SHEET_LIMIT).contains(&item.bytes) || item.sha256.len()!=64 || !role_cache::hex(&item.sha256) {
            return Err("公开角色文件列表无效。".into());
        }
        total += item.bytes;
        if total>role_cache::PACKAGE_LIMIT { return Err("角色素材包过大。".into()); }
    }
    Ok(detail)
}

pub(crate) async fn publish_role(client: &Client, origin: &Url, token: &str,
    package: RolePackage, still_current: impl Fn() -> bool) -> Result<(String,Option<RolePackage>,CacheMarker),String> {
    // Confirm the new catalog exists before sending any multipart data to a legacy /api/upload.
    page(client,origin,None).await?;
    if !still_current() { return Err("账号或角色窗口已切换，未上传。".into()); }
    let mut parts=reqwest::multipart::Form::new().text("metadata",
        serde_json::json!({"kind":"role","manifest":package.manifest}).to_string());
    for (name,bytes) in &package.sheets {
        let part=reqwest::multipart::Part::bytes(bytes.clone()).file_name(name.clone())
            .mime_str("image/webp").map_err(|_|"角色素材格式无效。")?;
        parts=parts.part("file",part);
    }
    let url=origin.join("/api/upload").map_err(|_|"公开素材库地址无效。")?;
    let stamp=SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis();
    let response=client.post(url).bearer_auth(token).header("x-request-timestamp",stamp.to_string())
        .header("x-pets-public-asset","1").header("cache-control","no-store").multipart(parts)
        .timeout(std::time::Duration::from_secs(90)).send().await.map_err(|_|"上传未确认，请先在公开角色库查看。")?;
    let ok=response.status().is_success();
    let data=bounded(response,256 * 1024).await.map_err(|err|err.message)?;
    if !ok { return Err("角色未能公开，请检查网络后重试。".into()); }
    let detail=parse_published(&data)?;
    let id=detail.summary.role_id.clone();
    let marker=CacheMarker{asset:detail.summary.id.clone(),version:detail.summary.version.clone(),downloaded:false};
    let downloaded=if still_current() { fetch_role(client,origin,detail,package.sheets).await.ok() } else { None };
    Ok((id,downloaded,marker))
}

fn media_url(origin: &Url,id: &str,path: &str) -> Result<Url,String> {
    let bad = || "素材下载地址无效。".to_owned();
    if !path.starts_with('/') || path.starts_with("//") { return Err(bad()); }
    let url = origin.join(path).map_err(|_| bad())?;
    let name = url.path_segments().and_then(|parts| parts.last()).ok_or_else(bad)?;
    let prefix = format!("pet-community-{id}-");
    let valid = name.strip_prefix(&prefix).and_then(|suffix| suffix.strip_suffix(".webp")).is_some_and(|seq|
        (1..=2).contains(&seq.len()) && seq.bytes().all(|c| c.is_ascii_digit()));
    if !valid || url.origin() != origin.origin() || !url.username().is_empty() || url.password().is_some() ||
        url.query().is_some() || url.fragment().is_some() { return Err(bad()); }
    Ok(url)
}

fn same_bytes(file: &Media, bytes: &[u8]) -> bool {
    if bytes.len() != file.bytes { return false; }
    let actual: String = Sha256::digest(bytes).iter().map(|byte| format!("{byte:02x}")).collect();
    actual == file.sha256
}

pub(crate) async fn fetch_media(client: &Client, origin: &Url, id: &str, item: &Media,
    local: Option<Vec<u8>>) -> Result<Vec<u8>,String> {
    let url = media_url(origin,id,&item.path)?;
    if let Some(bytes) = local.filter(|bytes| same_bytes(item,bytes)) { return Ok(bytes); }
    let response = client.get(url).timeout(std::time::Duration::from_secs(25)).send().await
        .map_err(|_|"角色素材下载失败。")?;
    if !response.status().is_success() { return Err("角色素材已下架或下载失败。".into()); }
    let bytes = bounded(response,item.bytes).await.map_err(|err|err.message)?;
    if !same_bytes(item,&bytes) { return Err("角色素材校验不通过。".into()); }
    Ok(bytes)
}

pub async fn reference_material(client: &Client, origin: &Url, id: &str)
    -> Result<(String, crate::role_reference::Frame, Vec<u8>),String> {
    let detail = read_detail(client,origin,id).await?;
    let frame = crate::role_reference::frame(&detail.manifest)?;
    if frame.width != detail.summary.frame_width || frame.height != detail.summary.frame_height {
        return Err("公开角色素材配置不匹配。".into());
    }
    let idle = detail.files.iter().find(|file| file.name==frame.sheet).ok_or("找不到公开角色的待机图集。")?;
    let bytes = fetch_media(client,origin,id,idle,None).await?;
    Ok((detail.summary.name,frame,bytes))
}

async fn fetch_role(client: &Client, origin: &Url, detail: Detail,
    mut cached: BTreeMap<String,Vec<u8>>) -> Result<RolePackage,String> {
    let mut sheets = BTreeMap::new();
    for item in detail.files {
        let local = cached.remove(&item.name);
        let bytes = fetch_media(client,origin,&detail.summary.id,&item,local).await?;
        sheets.insert(item.name,bytes);
    }
    role_cache::validate_role(&detail.summary.role_id,detail.manifest,sheets)
}

#[tauri::command]
pub async fn install_public_role(window: WebviewWindow,id: String) -> Result<(),String> {
    if window.label() != "roles" { return Err("请在角色选择窗口操作。".into()); }
    let accounts = window.state::<Accounts>();
    let roles = window.state::<Roles>();
    let owner = accounts.role_identity().ok_or("请先登录。")?.0;
    let _pending = roles.pending.try_lock().map_err(|_| "请等待当前角色操作完成。")?;
    let (client, origin) = accounts.public_http();
    let detail = read_detail(client,origin,&id).await?;
    let role = detail.summary.role_id.clone();
    let version = detail.summary.version.clone();
    let previous=roles.cache.metadata(&role).ok().filter(|(_,marker)|marker.asset==id);
    let downloaded=previous.as_ref().is_none_or(|(_,marker)|marker.downloaded);
    let cached=previous.map(|_|roles.cache.files(&role).unwrap_or_default()).unwrap_or_default();
    let pack=fetch_role(client,origin,detail,cached).await?;
    let pack=tauri::async_runtime::spawn_blocking(move||{
        for data in pack.sheets.values() { crate::role_reference::decode(data)?; }
        Ok::<_,String>(pack)
    }).await.map_err(|_|"检查公开角色失败。")??;
    if accounts.role_identity().is_none_or(|now| now.0 != owner) {
        return Err("账号已切换，未保存素材。".into());
    }
    roles.cache.install(&role,pack,CacheMarker {asset:id,version,downloaded})?;
    // New downloads stay in the library; do not automatically switch the pet.
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::role_cache::RoleCache;

    const ROLE: &str = "public-00000000000000000000000000000000";
    const ID: &str = "1234567890abcdef12345678";

    #[test]
    fn downloaded_copy_is_verified_and_reused_without_second_http_request() {
        use std::{io::{Read,Write},net::TcpListener,thread};
        let bytes = include_bytes!("../../assets/roles/jingjing/spritesheet.webp").to_vec();
        let digest: String = Sha256::digest(&bytes).iter().map(|byte| format!("{byte:02x}")).collect();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = Url::parse(&format!("http://{}",listener.local_addr().unwrap())).unwrap();
        let len=bytes.len();
        let worker=thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            socket.set_read_timeout(Some(std::time::Duration::from_secs(3))).unwrap();
            let mut request = Vec::new();
            let mut chunk = [0;1024];
            while !request.ends_with(b"\r\n\r\n") {
                let n = socket.read(&mut chunk).unwrap();
                assert!(n>0);
                request.extend_from_slice(&chunk[..n]);
            }
            let headers = String::from_utf8(request).unwrap();
            assert!(headers.starts_with(&format!("GET /uploads/pet-community-{ID}-0.webp HTTP/1.1")));
            assert!(!headers.to_ascii_lowercase().contains("authorization:"));
            write!(socket,"HTTP/1.1 200 OK\r\nContent-Length: {len}\r\nConnection: close\r\n\r\n").unwrap();
            socket.write_all(&bytes).unwrap();
        });
        let detail = || {
            let frame = serde_json::json!({"sheet":"spritesheet.webp","row":0,"frames":[0,1],"delayMs":120});
            Detail {
                summary:Summary{id:ID.into(),kind:"role".into(),role_id:ROLE.into(),name:"测试角色".into(),
                    frame_width:192,frame_height:208,version:None,cache_state:None},
                files:vec![Media{name:"spritesheet.webp".into(),path:format!("/uploads/pet-community-{ID}-0.webp"),
                    bytes:len,sha256:digest.clone()}],
                manifest:serde_json::json!({"id":ROLE,"displayName":"测试角色","cellWidth":192,"cellHeight":208,
                    "motions":{"idle":frame,"runRight":frame,"runLeft":frame}}),
            }
        };
        tauri::async_runtime::block_on(async {
            let client = Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none()).build().unwrap();
            let first=fetch_role(&client,&origin,detail(),BTreeMap::new()).await.unwrap();
            // The listener handles one request and is dropped. Reuse must work offline.
            worker.join().unwrap();
            let repeated=fetch_role(&client,&origin,detail(),first.sheets).await.unwrap();
            assert_eq!(repeated.sheets["spritesheet.webp"].len(),len);
        });
    }

    #[test]
    fn verified_role_is_cached_and_wrong_content_does_not_replace_it() {
        let sample = include_bytes!("../../assets/roles/jingjing/spritesheet.webp").to_vec();
        let actual: String = Sha256::digest(&sample).iter().map(|byte| format!("{byte:02x}")).collect();
        let file = Media { name:"spritesheet.webp".into(),path:format!("/uploads/pet-community-{ID}-0.webp"),
            bytes:sample.len(),sha256:actual };
        assert!(same_bytes(&file,&sample));
        let mut corrupt = sample.clone();
        corrupt[0] = 7;
        assert!(!same_bytes(&file,&corrupt));
        let url = Url::parse("https://fixture.invalid").unwrap();
        assert!(media_url(&url,ID,&file.path).is_ok());
        assert!(media_url(&url,ID,&format!("//other.invalid/pet-community-{ID}-0.webp")).is_err());
        let frame = serde_json::json!({"sheet":"spritesheet.webp","row":0,"frames":[0,1],"delayMs":120});
        let mut manifest = serde_json::json!({"id":ROLE,"displayName":"测试角色","cellWidth":192,"cellHeight":208,
            "motions":{"idle":frame,"runRight":frame,"runLeft":frame}});
        let files = BTreeMap::from([(file.name.clone(),sample)]);
        let pack = role_cache::validate_role(ROLE,manifest.clone(),files.clone()).unwrap();
        let cache = RoleCache::new(None).unwrap();
        cache.install(ROLE,pack,CacheMarker {asset:ID.into(),version:Some("a".repeat(64)),downloaded:true}).unwrap();
        assert_eq!(cache.list().len(),1);
        manifest["motions"]["idle"]["frames"] = serde_json::json!([31]);
        assert!(role_cache::validate_role(ROLE,manifest,files).is_err());
        assert!(cache.visual(ROLE).unwrap()["assetUrls"]["spritesheet.webp"].is_string());
        assert!(cache.remove("xingjiuqi").is_err());
        cache.remove(ROLE).unwrap();
        assert!(cache.list().is_empty());
    }
}
