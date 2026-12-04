use crate::{accounts::Accounts,action_assets,public_catalog::asset_id,role_cache};
use serde_json::{json,Value};
use sha2::{Digest,Sha256};
use std::{collections::{BTreeMap,BTreeSet},fs,io::Write,path::PathBuf,sync::Mutex};
use tauri::{Manager,WebviewWindow};

pub struct QuickSettings {
    root:Option<PathBuf>,
    memory:Mutex<BTreeMap<String,Vec<Value>>>,
}
impl QuickSettings{
    pub fn new(root:Option<PathBuf>)->Self {Self{root,memory:Mutex::default()}}
    fn file(&self,owner:&str)->Option<PathBuf>{
        let digest:String=Sha256::digest(owner).iter().map(|byte|format!("{byte:02x}")).collect();
        self.root.as_ref().map(|p|p.join(format!("{digest}.json")))
    }
    fn read(&self,owner:&str)->Vec<Value>{
        if !asset_id(owner){return defaults();}
        if let Some(path)=self.file(owner){
            role_cache::read_regular(&path,48*1024).ok()
                .and_then(|raw|serde_json::from_slice(&raw).ok()).and_then(|value|parse(&value))
                .unwrap_or_else(defaults)
        }else{
            self.memory.lock().unwrap_or_else(|p|p.into_inner()).get(owner).cloned().unwrap_or_else(defaults)
        }
    }
    pub(crate) fn import_legacy(&self,owner:&str,mut input:Value)->Result<bool,String>{
        if self.file(owner).is_some_and(|p|fs::symlink_metadata(p).is_ok())||self.memory.lock().unwrap().contains_key(owner){
            return Ok(false);
        }
        if let Some(rows)=input.as_array_mut(){
            rows.retain(|row|!row["id"].as_str().is_some_and(|id|["motion-","public-action-","official-reminder-"].iter().any(|prefix|id.starts_with(prefix))));
        }
        Ok(self.write(owner,input,true)?.is_some())
    }
    fn save(&self,owner:&str,input:Value)->Result<Vec<Value>,String>{
        self.write(owner,input,false)?.ok_or("提醒已存在。".into())
    }
    fn write(&self,owner:&str,input:Value,only_missing:bool)->Result<Option<Vec<Value>>,String>{
        if !asset_id(owner){return Err("桌宠账号无效。".into());}
        let rows=parse(&input).ok_or("检查提醒名称和内容后再保存。")?;
        let mut memory=self.memory.lock().unwrap_or_else(|p|p.into_inner());
        if let Some(path)=self.file(owner){
            let folder=path.parent().ok_or("本机提醒目录无效。")?;
            let error=|_|"未能保存本机提醒，请稍后重试。".to_owned();
            fs::create_dir_all(folder).map_err(error)?;
            if !fs::symlink_metadata(folder).is_ok_and(|meta|meta.is_dir()){return Err("本机提醒目录无效。".into());}
            let mut temp=tempfile::Builder::new().prefix(".quick-reminder-").tempfile_in(folder).map_err(error)?;
            let encoded=serde_json::to_vec(&rows).map_err(|_|"本机提醒内容无效。")?;
            temp.write_all(&encoded).map_err(error)?;
            temp.as_file().sync_all().map_err(error)?;
            if only_missing{
                match temp.persist_noclobber(path){Ok(_)=>{},Err(err) if err.error.kind()==std::io::ErrorKind::AlreadyExists=>return Ok(None),Err(err)=>return Err(error(err.error))}
            }else{temp.persist(path).map_err(|err|error(err.error))?;}
        }else{
            if only_missing&&memory.contains_key(owner){return Ok(None);}
            memory.insert(owner.to_owned(),rows.clone());
        }
        Ok(Some(rows))
    }
}
fn defaults()->Vec<Value>{
    serde_json::from_str(include_str!("../dist/build/quick-defaults.json")).expect("uses shared quick reminder definitions")
}
pub fn preset_text(id:&str)->Option<String>{defaults().into_iter().find(|item|item["id"]==id).and_then(|item|item["text"].as_str().map(str::to_owned))}
pub fn builtin(id:&str)->bool{defaults().iter().any(|item|item["id"]==id)}
fn plain(text:&str, max: usize)->bool{
    text.encode_utf16().count()<=max && !text.trim().is_empty() && !text.chars().any(|ch|ch.is_ascii_control())
}
fn parse(raw:&Value)->Option<Vec<Value>>{
    let list=raw.as_array().filter(|list|list.len()<=24)?;
    let builtin_ids=defaults();
    let mut seen=BTreeSet::new();
    list.iter().map(|item|{
        let id=item["id"].as_str().filter(|id|builtin_ids.iter().any(|row|row["id"]==*id) ||
            id.strip_prefix("custom-").is_some_and(action_assets::id_ok))?;
        if !seen.insert(id){return None;}
        let title=item["title"].as_str().filter(|text|plain(text,24))?.trim();
        let text=item["text"].as_str().filter(|text|plain(text,100))?.trim();
        Some(json!({"id":id,"title":title,"text":text,"enabled":item["enabled"].as_bool()?}))
    }).collect()
}
fn owner(window:&WebviewWindow)->Option<String>{
    if window.label()!="chat"{return None;}
    window.state::<Accounts>().role_identity().map(|record|record.0)
}
#[tauri::command]
pub fn quick_reminders(window:WebviewWindow)->Value{
    if let Some(owner)=owner(&window){json!({"ok":true,"data":window.state::<QuickSettings>().read(&owner)})}
    else{json!({"ok":false,"message":"请先登录桌宠。"})}
}
#[tauri::command]
pub fn save_quick_reminders(window:WebviewWindow,items:Value)->Value{
    let Some(owner)=owner(&window) else{return json!({"ok":false,"message":"请先登录桌宠。"});};
    match window.state::<QuickSettings>().save(&owner,items){
        Ok(rows)=>json!({"ok":true,"data":rows}),
        Err(message)=>json!({"ok":false,"message":message})
    }
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn quick_reminders_keep_default_text_and_custom_changes_local(){
        let folder=tempfile::tempdir().unwrap();
        let a="aaaaaaaaaaaaaaaaaaaaaaaa";
        let b="bbbbbbbbbbbbbbbbbbbbbbbb";
        let settings=QuickSettings::new(Some(folder.path().into()));
        assert_eq!(settings.read(a).len(),5);
        assert!(settings.save(a,json!([{"id":"motion-water","title":"无效","text":"无效","enabled":true}])).is_err());
        settings.save(a,json!([{"id":"water","title":"喝水","text":"自己的文字","enabled":false}])).unwrap();
        assert_eq!(settings.read(b).len(),5);
        assert_eq!(QuickSettings::new(Some(folder.path().into())).read(a)[0]["text"],"自己的文字");
    }
}
