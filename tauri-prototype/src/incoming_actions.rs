use crate::{accounts::Accounts, action_assets::{self,Actions}, public_catalog, role_cache, roles::Roles};
use serde::{Deserialize,Serialize};
use serde_json::{json,Value};
use sha2::{Digest,Sha256};
use std::{collections::BTreeMap,fs,io::Write,path::PathBuf,sync::Mutex};
use tauri::{AppHandle,Manager,WebviewWindow};

#[derive(Clone,Copy,Debug,Deserialize,Serialize,PartialEq,Eq,PartialOrd,Ord)]
#[serde(rename_all="lowercase")]
pub enum Event { Text, Knock, Heart, Interaction, Click }

impl Event {
    fn default_motion(self)->&'static str {
        match self { Self::Text|Self::Knock|Self::Click=>"lookAround", Self::Heart=>"shy", Self::Interaction=>"wave" }
    }
}

#[derive(Clone,Debug,Deserialize,Serialize,PartialEq,Eq)]
#[serde(tag="source",content="id",rename_all="lowercase")]
pub enum Choice { Motion(String), Local(String) }

impl Choice {
    fn valid(&self)->bool {
        match self {
            Self::Motion(id)=>id=="enjoyMusic" || action_assets::ROLE_MOTIONS.contains(&id.as_str()),
            Self::Local(id)=>action_assets::id_ok(id)
        }
    }
}

type Choices=BTreeMap<Event,Choice>;
type Key=(String,String);
pub struct Preferences {
    directory:Option<PathBuf>,
    memory:Mutex<BTreeMap<Key,Choices>>,
}

impl Preferences {
    pub fn new(directory:Option<PathBuf>)->Self {
        Self{directory,memory:Mutex::default()}
    }
    fn key(owner:&str,role:&str)->Result<Key,String> {
        if !public_catalog::asset_id(owner) || !action_assets::role_ok(role) {return Err("账号或角色无效。".into());}
        Ok((owner.into(),role.into()))
    }
    fn path(&self,key:&Key)->Option<PathBuf> {
        let hash=Sha256::digest(format!("{}:{}",key.0,key.1)).iter().map(|b|format!("{b:02x}")).collect::<String>();
        self.directory.as_ref().map(|dir|dir.join(format!("{hash}.json")))
    }
    fn stored(&self,key:&Key,memory:&BTreeMap<Key,Choices>)->Result<Choices,String> {
        let Some(file)=self.path(key) else{return Ok(memory.get(key).cloned().unwrap_or_default());};
        match fs::symlink_metadata(&file) {
            Err(err) if err.kind()==std::io::ErrorKind::NotFound=>return Ok(Choices::new()),
            Ok(meta) if meta.is_file()=>{},
            _=>return Err("无法读取接收动作设置。".into())
        }
        let mut choices:Choices=serde_json::from_slice(&role_cache::read_regular(&file,2048)?)
            .map_err(|_|"接收动作设置无效。")?;
        choices.retain(|_,choice|choice.valid());
        Ok(choices)
    }
    fn read(&self,owner:&str,role:&str)->Result<Choices,String> {
        self.stored(&Self::key(owner,role)?,&self.memory.lock().unwrap_or_else(|p|p.into_inner()))
    }
    fn save(&self,owner:&str,role:&str,event:Event,choice:Option<Choice>)->Result<Choices,String> {
        if choice.as_ref().is_some_and(|choice|!choice.valid()){return Err("动作编号无效。".into());}
        let key=Self::key(owner,role)?;
        let mut memory=self.memory.lock().unwrap_or_else(|p|p.into_inner());
        let mut next=self.stored(&key,&memory)?;
        if let Some(choice)=choice {next.insert(event,choice);}else{next.remove(&event);}
        if let Some(path)=self.path(&key) {
            let folder=path.parent().ok_or("接收动作设置目录无效。")?;
            let err=|_|"无法保存接收动作设置。".to_owned();
            fs::create_dir_all(folder).map_err(err)?;
            if !fs::symlink_metadata(folder).is_ok_and(|m|m.is_dir()){return Err("接收动作设置目录无效。".into());}
            let mut temp=tempfile::Builder::new().prefix(".incoming-").tempfile_in(folder).map_err(err)?;
            temp.write_all(&serde_json::to_vec(&next).map_err(|_|"无法整理接收动作设置。")?).map_err(err)?;
            temp.as_file().sync_all().map_err(err)?;
            temp.persist(path).map_err(|e|err(e.error))?;
        } else {memory.insert(key,next.clone());}
        Ok(next)
    }
}
fn in_role(shape:&Value,role:&str,motion:&str)->bool {
    if role=="chibi-glasses"&&!shape["motions"].is_object(){
        action_assets::ROLE_MOTIONS.contains(&motion)
    } else {
        let value=&shape["motions"][motion];
        value["sheet"].is_string() && value["frames"].as_array().is_some_and(|frames|!frames.is_empty())
    }
}
fn resolve(app:&AppHandle,owner:&str,role:&str,choice:&Choice)->Result<Value,String> {
    if !choice.valid(){return Err("动作编号无效。".into());}
    let shape=action_assets::action_role_shape(&app.state::<Roles>(),role)?;
    match choice {
        Choice::Motion(id) if in_role(&shape,role,id)=>Ok(json!({"roleId":role,"id":id,"builtIn":true})),
        Choice::Motion(_)=>Err("这个角色没有该动作。".into()),
        Choice::Local(id)=>{
            let art=app.state::<Actions>().owned_visual(owner,role,id)?;
            if art["frameWidth"].as_u64()!=Some(shape["cellWidth"].as_u64().unwrap_or(192)) ||
                art["frameHeight"].as_u64()!=Some(shape["cellHeight"].as_u64().unwrap_or(208)) {
                return Err("动作与角色的帧尺寸不一致。".into());
            }
            Ok(art)
        }
    }
}
fn active(app:&AppHandle,owner:&str,role:&str)->bool {
    app.state::<Accounts>().role_identity().is_some_and(|(id,assigned)|id==owner &&
        app.state::<Roles>().active(Some((&id,assigned.as_deref())))==role)
}
#[tauri::command]
pub fn incoming_action_settings(window:WebviewWindow,role_id:String)->Result<Choices,String> {
    let (owner,_)=action_assets::target(&window,&role_id)?;
    window.state::<Preferences>().read(&owner,&role_id)
}
#[tauri::command]
pub async fn save_incoming_action(window:WebviewWindow,role_id:String,event:Event,choice:Option<Choice>,expected_owner:Option<String>)->Result<Choices,String> {
    let auth=action_assets::target(&window,&role_id)?;
    if expected_owner.is_some_and(|id|id!=auth.0){return Err("账号已切换。".into());}
    let (app,owner,role)=(window.app_handle().clone(),auth.0.clone(),role_id.clone());
    tauri::async_runtime::spawn_blocking(move||{
        if let Some(choice)=choice.as_ref(){resolve(&app,&owner,&role,choice)?;}
        if action_assets::target(&window,&role)?!=auth {return Err("账号或角色已切换。".into());}
        app.state::<Preferences>().save(&owner,&role,event,choice)
    }).await.map_err(|_|"无法保存接收动作。")?
}
#[tauri::command]
pub async fn active_incoming_action(window:WebviewWindow,role_id:String,event:Event)->Option<Value> {
    if window.label()!="pet"{return None;}
    let app=window.app_handle().clone();
    let owner=app.state::<Accounts>().role_identity()?.0;
    if !active(&app,&owner,&role_id){return None;}
    let token=app.state::<Accounts>().role_token(&owner)?;
    tauri::async_runtime::spawn_blocking(move||{
        let choices=app.state::<Preferences>().read(&owner,&role_id).ok()?;
        let art=resolve(&app,&owner,&role_id,choices.get(&event)?).ok()?;
        (active(&app,&owner,&role_id) && app.state::<Accounts>().role_token(&owner).as_deref()==Some(token.as_str())).then_some(art)
    }).await.ok().flatten()
}
#[tauri::command]
pub async fn preview_incoming_action(window:WebviewWindow,role_id:String,event:Event)->Result<(),String> {
    let auth=action_assets::target(&window,&role_id)?;
    let app=window.app_handle().clone();
    let pet=app.get_webview_window("pet").ok_or("请先显示桌宠。")?;
    if !active(&app,&auth.0,&role_id)||!pet.is_visible().unwrap_or(false){return Err("请先在桌面启用并显示这个角色。".into());}
    let (lookup,owner,role)=(app.clone(),auth.0.clone(),role_id.clone());
    let art=tauri::async_runtime::spawn_blocking(move||{
        let choices=lookup.state::<Preferences>().read(&owner,&role).unwrap_or_default();
        let fallback=||resolve(&lookup,&owner,&role,&Choice::Motion(event.default_motion().into()));
        choices.get(&event).and_then(|choice|resolve(&lookup,&owner,&role,choice).ok()).map_or_else(fallback,Ok)
    }).await.map_err(|_|"无法准备试播。")??;
    if action_assets::target(&window,&role_id)?!=auth || !active(&app,&auth.0,&role_id) {return Err("角色已切换。".into());}
    action_assets::preview_on_pet(&window,&pet,art).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn four_events_persist_and_reset_independently_per_account_and_role() {
        let root=tempfile::tempdir().unwrap();
        let store=Preferences::new(Some(root.path().join("receiving")));
        let a="aaaaaaaaaaaaaaaaaaaaaaaa";
        let b="bbbbbbbbbbbbbbbbbbbbbbbb";
        let local=Choice::Local("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa".into());
        let wave=Choice::Motion("wave".into());
        let shy=Choice::Motion("shy".into());
        assert!(store.read(a,"jingjing").unwrap().is_empty());
        store.save(a,"jingjing",Event::Text,Some(local.clone())).unwrap();
        store.save(a,"jingjing",Event::Knock,Some(wave.clone())).unwrap();
        store.save(a,"jingjing",Event::Heart,Some(shy.clone())).unwrap();
        store.save(a,"jingjing",Event::Interaction,Some(wave.clone())).unwrap();
        store.save(a,"jingjing",Event::Click,Some(local.clone())).unwrap();
        assert!(store.read(b,"jingjing").unwrap().is_empty());
        assert!(store.read(a,"xingjiuqi").unwrap().is_empty());
        let reopened=Preferences::new(Some(root.path().join("receiving")));
        assert_eq!(reopened.read(a,"jingjing").unwrap()[&Event::Text],local);
        let after=reopened.save(a,"jingjing",Event::Knock,None).unwrap();
        assert!(!after.contains_key(&Event::Knock));
        assert_eq!(after[&Event::Heart],shy);
        assert_eq!(after[&Event::Interaction],wave);
        assert_eq!(after[&Event::Text],local);
        assert_eq!(after[&Event::Click],local);
        assert!(reopened.save(a,"jingjing",Event::Text,Some(Choice::Local("../other".into()))).is_err());
        assert_eq!(Event::Knock.default_motion(),"lookAround");
        assert_eq!(Event::Heart.default_motion(),"shy");
    }
    #[test]
    fn motion_must_belong_to_the_role() {
        let custom=json!({"motions":{"wave":{"sheet":"wave.webp","frames":[0]}}});
        assert!(in_role(&custom,"custom","wave"));
        assert!(!in_role(&custom,"custom","shy"));
        assert!(in_role(&json!({}),"chibi-glasses","shy"));
        assert!(!in_role(&json!({}),"chibi-glasses","enjoyMusic"));
    }
}
