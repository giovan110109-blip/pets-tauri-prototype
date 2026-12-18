use crate::{accounts::Accounts,action_assets::{self,Actions},public_catalog,role_cache,roles::Roles};
use reqwest::Method;
use serde::{Deserialize,Serialize};
use serde_json::{json,Value};
use sha2::{Digest,Sha256};
use std::{collections::{BTreeMap,BTreeSet},fs,io::Write,path::PathBuf,sync::Mutex};
use tauri::{Manager,WebviewWindow};

#[derive(Clone,Serialize,Deserialize)]
#[serde(rename_all="camelCase")]
pub struct LocalUse {
    pub(crate) id:String,
    pub(crate) for_timer:bool,
    #[serde(default)]
    pub(crate) for_music:bool,
    #[serde(default)]
    pub(crate) favorite:bool,
    #[serde(default)]
    pub(crate) no_idle:bool,
}

#[derive(Default)]
pub struct LocalPreferences {
    directory: Option<PathBuf>,
    memory: Mutex<BTreeMap<(String,String),Vec<LocalUse>>>,
}

impl LocalPreferences {
    pub fn new(directory:Option<PathBuf>)->Self{Self{directory,memory:Mutex::default()}}
    fn key(owner:&str,role:&str)->Result<(String,String),String>{
        if !public_catalog::asset_id(owner) || !action_assets::role_ok(role) {
            return Err("账号或角色无效。".into());
        }
        Ok((owner.to_owned(),role.to_owned()))
    }
    fn file(&self,key:&(String,String))->Option<PathBuf>{
        let hash:String=Sha256::digest(format!("{}:{}",key.0,key.1)).iter()
            .map(|b|format!("{b:02x}")).collect();
        self.directory.as_ref().map(|dir|dir.join(format!("{hash}.json")))
    }
    fn stored(&self,key:&(String,String),memory:&BTreeMap<(String,String),Vec<LocalUse>>)->Result<Vec<LocalUse>,String>{
        let Some(file)=self.file(key) else {return Ok(memory.get(key).cloned().unwrap_or_default());};
        match fs::symlink_metadata(&file) {
            Err(err) if err.kind()==std::io::ErrorKind::NotFound=>return Ok(vec![]),
            Ok(m) if m.is_file()=>{},
            _=>return Err("本机装配设置不可用。".into())
        }
        let mut seen=BTreeSet::new();
        let entries:Vec<LocalUse>=serde_json::from_slice(&role_cache::read_regular(&file,32768)?)
            .map_err(|_|"本机装配设置不正确。")?;
        if entries.iter().filter(|row|row.for_timer).count()>24 || entries.len()>128 ||
            entries.iter().filter(|row|row.for_music).count()>1 || !entries.iter().all(|row|(action_assets::id_ok(&row.id) || (row.id==crate::music_audio::MOTION && row.for_music && !row.for_timer)) && seen.insert(row.id.as_str())){
            return Err("本机装配设置不正确。".into());
        }
        Ok(entries)
    }
    pub fn read(&self,owner:&str,role:&str)->Result<Vec<LocalUse>,String>{
        let key=Self::key(owner,role)?;
        let map=self.memory.lock().unwrap_or_else(|p|p.into_inner());
        self.stored(&key,&map)
    }
    pub fn for_timer(&self,owner:&str,role:&str,id:&str)->bool{
        self.read(owner,role).is_ok_and(|rows|rows.iter().any(|row|row.id==id&&row.for_timer))
    }
    pub(crate) fn music(&self,owner:&str,role:&str)->Result<Option<String>,String>{
        Ok(self.read(owner,role)?.into_iter().find(|row|row.for_music).map(|row|row.id))
    }
    fn set(&self,owner:&str,role:&str,id:String,for_timer:Option<bool>)->Result<Vec<LocalUse>,String>{
        self.update(owner,role,id,Some(for_timer.is_some_and(|value|value)),None)
    }
    fn update(&self,owner:&str,role:&str,id:String,timer:Option<bool>,music:Option<bool>)->Result<Vec<LocalUse>,String>{
        self.apply(owner,role,id,timer,music,None)
    }
    fn apply(&self,owner:&str,role:&str,id:String,timer:Option<bool>,music:Option<bool>,flags:Option<(bool,bool)>)->Result<Vec<LocalUse>,String>{
        if !(action_assets::id_ok(&id) || (id==crate::music_audio::MOTION && flags.is_none() && timer.is_none() && music.is_some())){return Err("动作装配参数无效。".into());}
        let key=Self::key(owner,role)?;
        let mut map=self.memory.lock().unwrap_or_else(|p|p.into_inner());
        let mut entries=self.stored(&key,&map)?;
        if music==Some(true) {
            for row in &mut entries {row.for_music=false;}
        }
        let index=entries.iter().position(|row|row.id==id).unwrap_or_else(|| {
            entries.push(LocalUse{id,for_timer:false,for_music:false,favorite:false,no_idle:false});
            entries.len()-1
        });
        if let Some(value)=timer {entries[index].for_timer=value;}
        if let Some(value)=music {entries[index].for_music=value;}
        if let Some((favorite,idle))=flags {entries[index].favorite=favorite;entries[index].no_idle=!idle;}
        entries.retain(|row|row.for_timer||row.for_music||row.favorite||row.no_idle);
        if entries.len()>128{return Err("这个角色保存的动作设置已达上限。".into());}
        if entries.iter().filter(|row|row.for_timer).count()>24 {return Err("每个角色最多装配 24 项定时动作。".into());}
        if let Some(path)=self.file(&key){
            let folder=path.parent().ok_or("找不到本机装配目录。")?;
            let error=|_|"未能保存本机装配设置。".to_owned();
            fs::create_dir_all(folder).map_err(error)?;
            if !fs::symlink_metadata(folder).is_ok_and(|meta|meta.is_dir()){
                return Err("本机装配目录不可用。".into());
            }
            let data=serde_json::to_vec(&entries).map_err(|_|"本机装配设置不正确。")?;
            let mut temp=tempfile::Builder::new().prefix(".assembly-").tempfile_in(folder).map_err(error)?;
            temp.write_all(&data).map_err(error)?;
            temp.as_file().sync_all().map_err(error)?;
            temp.persist(path).map_err(|err|error(err.error))?;
        } else {map.insert(key,entries.clone());}
        Ok(entries)
    }
}

pub(crate) fn reminder_id(value:&str)->bool{
    matches!(value,"motion-water"|"motion-stretch"|"motion-look-away"|"motion-lunch"|"motion-end-of-day") ||
    value.strip_prefix("public-action-").is_some_and(public_catalog::asset_id) ||
    value.strip_prefix("official-reminder-").is_some_and(|name|!name.is_empty() && name.len()<=46 &&
        name.as_bytes()[0].is_ascii_alphanumeric() &&name.bytes().all(|c|c.is_ascii_lowercase()||c.is_ascii_digit()||c==b'-'))
}
fn normalized(raw:&Value)->Option<Vec<Value>>{
    let input=raw.as_array().filter(|rows|rows.len()<=53)?;
    let mut seen=BTreeSet::new();
    let mut out=Vec::new();
    for item in input {
        let row=item.as_object()?;
        let id=row.get("id")?.as_str().filter(|id|reminder_id(id) && seen.insert(*id))?;
        let mut output=json!({"id":id});
        if let Some(label)=row.get("label"){
            let label=label.as_str().filter(|label|!label.chars().any(|ch|ch.is_ascii_control()))?.trim();
            if !(1..=24).contains(&label.chars().count()){return None;}
            output["label"]=json!(label);
        }
        if let Some(hidden)=row.get("hidden"){output["hidden"]=json!(hidden.as_bool()?);}
        out.push(output);
    }
    Some(out)
}
pub(crate) fn defaults_valid(raw:&Value)->bool{
    let Some(rows)=raw.as_array().filter(|rows|rows.len()<=53) else {return false;};
    let mut seen=BTreeSet::new();
    rows.iter().all(|row|{
        row["id"].as_str().is_some_and(|id|reminder_id(id)&&seen.insert(id)) &&
        row["label"].as_str().is_some_and(|s|!s.trim().is_empty()&&s.chars().count()<=32) &&
        row["text"].as_str().is_some_and(|s|!s.trim().is_empty()&&s.encode_utf16().count()<=150) &&
        row["order"].as_u64().is_some_and(|n|n<=1000)
    })
}
fn revision_valid(revision:u64)->bool{revision<=9_007_199_254_740_991}

pub(crate) async fn preferences(accounts:&Accounts,token:&str,role:&str,update:Option<Value>)->Value {
    if !action_assets::role_ok(role){return json!({"ok":false,"message":"角色无效。"});}
    let method=if update.is_some(){Method::PUT}else{Method::GET};
    let path=format!("/api/pets/quick-reminders/role-preferences/{role}");
    match accounts.request(method,&path,Some(token),update,None).await {
        Ok(reply) if reply["roleKey"]==role && reply["revision"].as_u64().is_some_and(revision_valid) &&
            reply.get("defaults").is_none_or(defaults_valid)=>{
            if let Some(items)=normalized(&reply["items"]){
                let mut data=json!({"roleKey":role,"items":items,"revision":reply["revision"]});
                if let Some(defaults)=reply.get("defaults"){data["defaults"]=defaults.clone();}
                return json!({"ok":true,"data":data});
            }
            json!({"ok":false,"message":"角色提醒设置格式无效。"})
        }
        Ok(_)=>json!({"ok":false,"message":"角色提醒设置格式无效。"}),
        Err(error)=>json!({"ok":false,"message":error.message}),
    }
}

#[tauri::command]
pub async fn action_assembly(window:WebviewWindow,id:String)->Result<Value,String>{
    let (owner,token)=action_assets::target(&window,&id)?;
    let local=window.state::<LocalPreferences>().read(&owner,&id)?;
    let accounts=window.state::<Accounts>();
    let remote=preferences(&accounts,&token,&id,None).await;
    if action_assets::target(&window,&id)?!=(owner.clone(),token){return Err("账号或角色已切换。".into());}
    let assigned=accounts.role_identity().and_then(|role|role.1);
    let active=window.state::<Roles>().active(Some((&owner,assigned.as_deref())))==id;
    Ok(json!({"local":local,"preferences":remote,"active":active}))
}

#[tauri::command]
pub fn save_local_assembly(window:WebviewWindow,id:String,action_id:String,for_timer:Option<bool>,expected_owner:Option<String>)
    ->Result<Vec<LocalUse>,String>{
    let (owner,_)=action_assets::target(&window,&id)?;
    if expected_owner.is_some_and(|id|id!=owner){return Err("账号已切换。".into());}
    if for_timer.is_some(){
        let actions=window.state::<Actions>();
        actions.owned_visual(&owner,&id,&action_id)?;
    }
    let result=window.state::<LocalPreferences>().set(&owner,&id,action_id,for_timer)?;
    crate::desktop_menu::refresh(window.app_handle());
    Ok(result)
}

#[tauri::command]
pub fn save_action_flags(window:WebviewWindow,role_id:String,action_id:String,owner:String,favorite:bool,idle:bool)->Result<(),String>{
    let auth=action_assets::target(&window,&role_id)?;
    if owner!=auth.0{return Err("账号已切换。".into());}
    window.state::<Actions>().owned_row(&owner,&role_id,&action_id)?;
    window.state::<LocalPreferences>().apply(&owner,&role_id,action_id,None,None,Some((favorite,idle)))?;
    Ok(())
}

#[tauri::command]
pub fn action_music_setting(window:WebviewWindow,id:String)->Result<Option<String>,String>{
    let (owner,_)=action_assets::target(&window,&id)?;
    window.state::<LocalPreferences>().music(&owner,&id)
}

#[tauri::command]
pub fn save_music_action(window:WebviewWindow,id:String,action_id:String,enabled:bool,expected_owner:Option<String>)->Result<Option<String>,String>{
    let (owner,_)=action_assets::target(&window,&id)?;
    if expected_owner.is_some_and(|id|id!=owner){return Err("账号已切换。".into());}
    if enabled {
        if action_id==crate::music_audio::MOTION {
            if !window.state::<Roles>().visual(&id).is_ok_and(|value|crate::music_audio::has_motion(&value)){
                return Err("这个角色没有听音乐动作。".into());
            }
        } else {
            music_visual(window.app_handle(),&owner,&id,&action_id)?;
        }
    }
    let preferences=window.state::<LocalPreferences>();
    let rows=preferences.update(&owner,&id,action_id,None,Some(enabled))?;
    crate::music_audio::refresh_choice(window.app_handle(),&id);
    Ok(rows.into_iter().find(|row|row.for_music).map(|row|row.id))
}

pub(crate) fn music_visual(app:&tauri::AppHandle,owner:&str,role:&str,action:&str)->Result<Value,String>{
    let visual=app.state::<Actions>().owned_visual(owner,role,action)?;
    let shape=app.state::<Roles>().visual(role)?;
    if visual["frameWidth"].as_u64()!=Some(shape["cellWidth"].as_u64().unwrap_or(192)) ||
        visual["frameHeight"].as_u64()!=Some(shape["cellHeight"].as_u64().unwrap_or(208)) ||
        visual["frameCount"].as_u64().unwrap_or(0)<2 {
        return Err("听歌动作至少需要两帧，且每帧尺寸要和角色一致。".into());
    }
    Ok(visual)
}

#[tauri::command]
pub async fn save_friend_settings(window:WebviewWindow,id:String,items:Value,revision:u64)->Result<Value,String>{
    let (owner,token)=action_assets::target(&window,&id)?;
    let items=normalized(&items).filter(|_|revision_valid(revision)).ok_or("好友提醒设置无效。")?;
    let result=preferences(&window.state::<Accounts>(),&token,&id,Some(json!({"items":items,"revision":revision}))).await;
    if action_assets::target(&window,&id)?!=(owner,token){return Err("账号或角色已切换。".into());}
    Ok(result)
}

#[tauri::command]
pub async fn reminder_action_names(window:WebviewWindow,id:String,ids:Vec<String>)->Result<Vec<Value>,String>{
    let auth=action_assets::target(&window,&id)?;
    if ids.len()>53 || ids.iter().any(|value|!public_catalog::asset_id(value)){return Err("无效的动作编号。".into());}
    let visual=window.state::<Roles>().visual(&id)?;
    let width=visual["cellWidth"].as_u64().unwrap_or(192) as usize;
    let height=visual["cellHeight"].as_u64().unwrap_or(208) as usize;
    let accounts=window.state::<Accounts>();
    let (client,origin)=accounts.public_http();
    let unique:Vec<_>=ids.into_iter().collect::<BTreeSet<_>>().into_iter().collect();
    let mut entries=Vec::new();
    for batch in unique.chunks(4) {
        if !action_assets::target(&window,&id).is_ok_and(|record|record==auth){return Ok(vec![]);}
        let jobs:Vec<_>=batch.iter().map(|asset|{
            let role=id.clone();
            let asset=asset.clone();
            let client=client.clone();
            let origin=origin.clone();
            tauri::async_runtime::spawn(async move {
                action_assets::reminder_name(&client,&origin,&role,&asset,width,height).await
            })
        }).collect();
        for job in jobs { if let Ok(Some(value))=job.await {entries.push(value);} }
    }
    if !action_assets::target(&window,&id).is_ok_and(|record|record==auth){return Ok(vec![]);}
    Ok(entries)
}

#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn private_action_flags_survive_reload_without_changing_role_timer_or_music(){
        let root=tempfile::tempdir().unwrap();let path=root.path().join("prefs");
        let a="aaaaaaaaaaaaaaaaaaaaaaaa";let b="bbbbbbbbbbbbbbbbbbbbbbbb";let id="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
        let pref=LocalPreferences::new(Some(path.clone()));
        pref.update(a,"jingjing",id.into(),Some(true),Some(true)).unwrap();
        pref.apply(a,"jingjing",id.into(),None,None,Some((true,false))).unwrap();
        let new=LocalPreferences::new(Some(path));
        let result=new.read(a,"jingjing").unwrap();let r=&result[0];assert!(r.favorite && r.no_idle && r.for_timer && r.for_music);
        assert!(new.read(a,"xingjiuqi").unwrap().is_empty());assert!(new.read(b,"jingjing").unwrap().is_empty());
        let rows=new.apply(a,"jingjing",id.into(),Some(false),Some(false),Some((false,true))).unwrap();
        assert!(rows.is_empty());
    }
    #[test]
    fn local_assembly_is_atomic_and_isolated_by_owner_and_role(){
        let root=tempfile::tempdir().unwrap();
        let path=root.path().join("uses");
        let first="aaaaaaaaaaaaaaaaaaaaaaaa";
        let other="bbbbbbbbbbbbbbbbbbbbbbbb";
        let id="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa".to_owned();
        let database=LocalPreferences::new(Some(path.clone()));
        database.set(first,"jingjing",id.clone(),Some(true)).unwrap();
        assert!(database.read(other,"jingjing").unwrap().is_empty());
        assert!(database.read(first,"xingjiuqi").unwrap().is_empty());
        let reopened=LocalPreferences::new(Some(path));
        assert!(reopened.read(first,"jingjing").unwrap()[0].for_timer);
        assert!(reopened.set(first,"jingjing",id,None).unwrap().is_empty());
    }

    #[test]
    fn music_choice_is_exclusive_persistent_and_does_not_change_timers(){
        let root=tempfile::tempdir().unwrap();
        let path=root.path().join("uses");
        let account="aaaaaaaaaaaaaaaaaaaaaaaa";
        let another="bbbbbbbbbbbbbbbbbbbbbbbb";
        let a="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
        let b="bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
        let db=LocalPreferences::new(Some(path.clone()));
        // Simulate the old timer-only record.
        let key=LocalPreferences::key(account,"jingjing").unwrap();
        fs::create_dir_all(&path).unwrap();
        fs::write(db.file(&key).unwrap(),serde_json::to_vec(&json!([{"id":a,"forTimer":true}])).unwrap()).unwrap();
        assert!(db.for_timer(account,"jingjing",a));
        db.update(account,"jingjing",a.into(),None,Some(true)).unwrap();
        db.update(account,"jingjing",b.into(),None,Some(true)).unwrap();
        assert!(db.for_timer(account,"jingjing",a));
        assert_eq!(db.music(account,"jingjing").unwrap().as_deref(),Some(b));
        assert!(db.music(another,"jingjing").unwrap().is_none());
        assert!(db.music(account,"xingjiuqi").unwrap().is_none());
        let db=LocalPreferences::new(Some(path));
        db.set(account,"jingjing",b.into(),None).unwrap();
        assert_eq!(db.music(account,"jingjing").unwrap().as_deref(),Some(b));
        db.update(account,"jingjing",b.into(),None,Some(false)).unwrap();
        assert!(db.music(account,"jingjing").unwrap().is_none());
        assert!(db.for_timer(account,"jingjing",a));
    }

    #[test]
    fn friend_settings_validate_ids_labels_and_revision_without_local_defaults(){
        let valid=normalized(&json!([{"id":"motion-water","label":" 喝水 ","hidden":false}])).unwrap();
        assert_eq!(valid[0]["label"],"喝水");
        assert!(normalized(&json!([{"id":"motion-water"},{"id":"motion-water"}])).is_none());
        assert!(normalized(&json!([{"id":"motion-shy"}])).is_none());
        assert!(normalized(&json!([{"id":"motion-water","hidden":"true"}])).is_none());
        assert!(!revision_valid(u64::MAX));
    }
}
