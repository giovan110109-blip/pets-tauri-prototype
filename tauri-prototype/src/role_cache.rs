use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::{BTreeMap, BTreeSet}, fs::{self, File}, io::Read, path::{Path, PathBuf}};

pub const SHEET_LIMIT: usize = 8 * 1024 * 1024;
pub const PACKAGE_LIMIT: usize = 16 * 1024 * 1024;
pub const MOTIONS: [&str;19] = ["idle", "runRight", "runLeft", "wave", "jump", "think", "lookAround",
    "typing", "lunch", "end-of-day", "water", "stretch", "look-away", "missYou", "loveYou", "hug", "cheer", "shy", "enjoyMusic"];

pub fn public_id(id: &str) -> bool {
    id.strip_prefix("public-").is_some_and(|rest| rest.len() == 32 && hex(rest))
}
pub fn local_id(id:&str)->bool{
    id.strip_prefix("local-").is_some_and(|suffix|suffix.len()==32&&hex(suffix))
}
pub fn stored_id(id:&str)->bool{public_id(id)||local_id(id)}
pub fn hex(value: &str) -> bool {
    value.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}
pub fn sheet_name(name: &str) -> bool {
    name.strip_suffix(".webp").is_some_and(|base| !base.is_empty() && base.len() <= 80 &&
        base.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-'))
}

pub fn read_regular(path: &Path, max: usize) -> Result<Vec<u8>, String> {
    let meta = fs::symlink_metadata(path).map_err(|_| "素材不存在。")?;
    if !meta.is_file() || meta.len() > max as u64 { return Err("素材文件无效或超出大小限制。".into()); }
    let mut bytes = Vec::new();
    File::open(path).map_err(|_| "素材不可读。")?.take(max as u64 + 1).read_to_end(&mut bytes)
        .map_err(|_| "素材读取失败。")?;
    if bytes.len() as u64 != meta.len() { return Err("素材发生变化，请重试。".into()); }
    Ok(bytes)
}

fn number(value: &Value, lower: u64, upper: u64) -> Option<usize> {
    value.as_u64().filter(|v| (lower..=upper).contains(v)).map(|v| v as usize)
}

pub struct RolePackage {
    pub manifest: Value,
    pub sheets: BTreeMap<String, Vec<u8>>,
}

pub fn validate_role(expected: &str, manifest: Value, sheets: BTreeMap<String, Vec<u8>>) -> Result<RolePackage, String> {
    if !public_id(expected) { return Err("公开角色 ID 无效。".into()); }
    validate_package(expected,manifest,sheets)
}

pub fn validate_package(expected: &str, manifest: Value, sheets: BTreeMap<String, Vec<u8>>) -> Result<RolePackage, String> {
    let bad = || "角色图集或帧规格无效。".to_owned();
    if expected.is_empty() || expected.len() > 50 ||
        !expected.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-') ||
        manifest["id"] != expected || manifest["effects"] == true { return Err(bad()); }
    let name = manifest["displayName"].as_str().map(str::trim).filter(|name| !name.is_empty() &&
        name.encode_utf16().count() <= 30 && !name.chars().any(char::is_control)).ok_or_else(bad)?;
    let width = number(&manifest["cellWidth"], 1, 512).ok_or_else(bad)?;
    let height = number(&manifest["cellHeight"], 1, 512).ok_or_else(bad)?;
    let motions = manifest["motions"].as_object().ok_or_else(bad)?;
    const REQUIRED: [&str;3] = ["idle", "runRight", "runLeft"];
    if !REQUIRED.iter().all(|key| motions.contains_key(*key)) || sheets.len() > MOTIONS.len() { return Err(bad()); }
    let mut dims = BTreeMap::new();
    let mut bytes_used = 0;
    let mut pixels = 0;
    for (name, bytes) in &sheets {
        if !sheet_name(name) || bytes.len() > SHEET_LIMIT { return Err(bad()); }
        let (w, h) = crate::webp::dimensions(bytes).ok_or_else(bad)?;
        bytes_used += bytes.len();
        pixels += w * h;
        if bytes_used > PACKAGE_LIMIT || pixels > 2 * 4096 * 4096 { return Err(bad()); }
        dims.insert(name.as_str(), (w, h));
    }
    let mut used = BTreeSet::new();
    let mut cleaned = serde_json::Map::new();
    for (key, motion) in motions {
        if !MOTIONS.contains(&key.as_str()) || motion.get("effectFrames").is_some() { return Err(bad()); }
        let sheet = motion["sheet"].as_str().ok_or_else(bad)?;
        let (w, h) = *dims.get(sheet).ok_or_else(bad)?;
        let row = number(&motion["row"],0,31).ok_or_else(bad)?;
        let frames = motion["frames"].as_array().filter(|frames| !frames.is_empty() && frames.len() <= 32).ok_or_else(bad)?;
        if w % width != 0 || h % height != 0 || (row + 1) * height > h ||
            !frames.iter().all(|f| number(f,0,31).is_some_and(|n| (n + 1) * width <= w)) { return Err(bad()); }
        let delay = &motion["delayMs"];
        if number(delay,20,5000).is_none() && !delay.as_array().is_some_and(|times|
            times.len() == frames.len() && times.iter().all(|t| number(t,20,5000).is_some())) {
            return Err(bad());
        }
        used.insert(sheet);
        cleaned.insert(key.clone(), json!({ "sheet":sheet, "row":row, "frames":frames, "delayMs":delay,
            "loop":motion["loop"] == true || REQUIRED.contains(&key.as_str()) }));
    }
    if used.len() != sheets.len() { return Err(bad()); }
    Ok(RolePackage { manifest: json!({"id": expected, "displayName": name, "cellWidth":width, "cellHeight":height,
        "motions":cleaned}), sheets })
}

#[derive(Clone, Serialize, Deserialize)]
pub struct CacheMarker {
    pub asset: String,
    pub version: Option<String>,
    #[serde(default = "downloaded_default")]
    pub downloaded: bool,
}
fn downloaded_default() -> bool { true }

pub struct RoleCache { root: PathBuf, _test_dir: Option<tempfile::TempDir> }
impl RoleCache {
    pub fn new(path: Option<PathBuf>) -> Result<Self, String> {
        if let Some(root) = path { return Ok(Self {root, _test_dir:None}); }
        let test = tempfile::tempdir().map_err(|_| "无法建立隔离素材目录。")?;
        Ok(Self {root:test.path().join("roles"), _test_dir:Some(test)})
    }

    fn root_ready(&self) -> bool {
        fs::symlink_metadata(&self.root).is_ok_and(|meta| meta.is_dir())
    }

    fn directory(&self,id: &str) -> Result<PathBuf,String> {
        if !stored_id(id) || !self.root_ready() { return Err("找不到本机角色素材。".into()); }
        let dir = self.root.join(id);
        if !fs::symlink_metadata(&dir).is_ok_and(|meta| meta.is_dir()) { return Err("找不到本机角色素材。".into()); }
        Ok(dir)
    }

    pub fn metadata(&self,id: &str) -> Result<(Value, CacheMarker),String> {
        let dir = self.directory(id)?;
        let manifest: Value = serde_json::from_slice(&read_regular(&dir.join("pet.json"), 64*1024)?)
            .map_err(|_| "角色配置损坏。")?;
        let marker: CacheMarker = serde_json::from_slice(&read_regular(&dir.join(".cache.json"),1024)?)
            .map_err(|_| "角色缓存标记无效。")?;
        if manifest["id"] != id || !manifest["displayName"].is_string() || !(public_id(id)&&crate::public_catalog::asset_id(&marker.asset)||
                local_id(id)&&marker.asset.is_empty()&&!marker.downloaded&&marker.version.is_none()) {
            return Err("角色配置与目录不一致。".into());
        }
        Ok((manifest,marker))
    }

    pub fn list(&self) -> Vec<Value> {
        if !self.root_ready() { return Vec::new(); }
        let Ok(entries) = fs::read_dir(&self.root) else { return Vec::new(); };
        entries.flatten().filter_map(|entry| {
            let id = entry.file_name().into_string().ok()?;
            let (data, marker) = self.metadata(&id).ok()?;
            let names: BTreeSet<&str> = data["motions"].as_object()?.values().filter_map(|m| m["sheet"].as_str()).collect();
            let dir = entry.path();
            let bytes = names.into_iter().filter(|name| sheet_name(name))
                .filter_map(|name| fs::symlink_metadata(dir.join(name)).ok())
                .filter(|entry| entry.is_file()).map(|entry| entry.len()).sum::<u64>();
            Some(json!({"id":id,"displayName":data["displayName"],"imported":true,"publicCache":public_id(&id),
                "cacheBytes":bytes,"cacheRemovable":marker.downloaded}))
        }).collect()
    }

    pub fn sheet(&self,id: &str,sheet: &str) -> Result<Vec<u8>,String> {
        if !sheet_name(sheet) { return Err("图集名称无效。".into()); }
        let dir = self.directory(id)?;
        read_regular(&dir.join(sheet),SHEET_LIMIT)
    }

    pub fn files(&self,id: &str) -> Result<BTreeMap<String,Vec<u8>>,String> {
        let (data, _) = self.metadata(id)?;
        let names: BTreeSet<&str> = data["motions"].as_object().ok_or("角色动作配置损坏。")?.values()
            .filter_map(|motion| motion["sheet"].as_str()).collect();
        let dir = self.directory(id)?;
        let mut total = 0;
        let mut files = BTreeMap::new();
        for name in names {
            if !sheet_name(name) { return Err("图集名称无效。".into()); }
            let bytes = read_regular(&dir.join(name),SHEET_LIMIT)?;
            total += bytes.len();
            if total > PACKAGE_LIMIT { return Err("角色文件过大。".into()); }
            files.insert(name.to_owned(), bytes);
        }
        Ok(files)
    }

    pub fn visual(&self,id: &str) -> Result<Value,String> {
        let (manifest, _) = self.metadata(id)?;
        let pack = validate_package(id,manifest,self.files(id)?)?;
        let assets = pack.sheets.into_iter().map(|(name, bytes)| {
            (name, Value::String(format!("data:image/webp;base64,{}", STANDARD.encode(bytes))))
        }).collect::<serde_json::Map<String,Value>>();
        let mut visual = pack.manifest;
        visual["assetUrls"] = Value::Object(assets);
        Ok(visual)
    }

    pub fn install(&self,id: &str,pack: RolePackage,marker: CacheMarker) -> Result<(),String> {
        if !public_id(id)||!crate::public_catalog::asset_id(&marker.asset){return Err("公开角色 ID 无效。".into());}
        self.write(id,pack,marker,false)
    }
    pub fn install_local(&self,id:&str,pack:RolePackage)->Result<(),String>{
        if !local_id(id){return Err("本机角色 ID 无效。".into());}
        self.write(id,pack,CacheMarker{asset:String::new(),version:None,downloaded:false},true)
    }
    fn write(&self,id:&str,pack:RolePackage,marker:CacheMarker,local:bool)->Result<(),String>{
        if pack.manifest["id"]!=id{return Err("角色 ID 无效。".into());}
        let error = |_| "无法保存公开角色。".to_owned();
        fs::create_dir_all(&self.root).map_err(error)?;
        if !self.root_ready() { return Err("角色缓存目录不可用。".into()); }
        let destination = self.root.join(id);
        let old = fs::symlink_metadata(&destination).ok();
        if old.is_some() && (local || !self.metadata(id).is_ok_and(|(_, old)| old.asset == marker.asset)) {
            return Err("本机已有不同角色，未覆盖。".into());
        }
        let temp = tempfile::Builder::new().prefix(".download-").tempdir_in(&self.root).map_err(error)?;
        let staged = temp.path().join("ready");
        let backup = temp.path().join("previous");
        fs::create_dir(&staged).map_err(error)?;
        let manifest = serde_json::to_vec(&pack.manifest).map_err(|_| "角色配置无效。")?;
        let marker = serde_json::to_vec(&marker).map_err(|_| "缓存标记无效。")?;
        for (file,bytes) in pack.sheets {
            if !sheet_name(&file) { return Err("素材文件名无效。".into()); }
            fs::write(staged.join(file),bytes).map_err(error)?;
        }
        fs::write(staged.join("pet.json"),manifest).map_err(error)?;
        fs::write(staged.join(".cache.json"),marker).map_err(error)?;
        if old.is_some() { fs::rename(&destination,&backup).map_err(error)?; }
        if fs::rename(staged,&destination).is_err() {
            if old.is_some() && fs::rename(&backup,&destination).is_err() { let _ = temp.keep(); }
            return Err("无法替换素材，未完成下载。".into());
        }
        Ok(())
    }

    pub fn remove(&self,id: &str) -> Result<(),String> {
        let dir = self.directory(id)?;
        self.metadata(id)?;
        let temp = tempfile::Builder::new().prefix(".cleanup-").tempdir_in(&self.root).map_err(|_| "无法清理角色。")?;
        fs::rename(dir,temp.path().join("role")).map_err(|_| "无法清理角色。")?;
        Ok(())
    }
}
