// Rendering never waits for a network download. The idle pool mixes current-account local actions
// with background-verified public art for the exact current role.
use crate::{accounts::Accounts,action_assets::{self,Actions,Saved},public_catalog::asset_id,role_cache,roles::Roles};
use serde::{Serialize,Deserialize};
use serde_json::Value;
use sha2::{Digest,Sha256};
use std::{collections::{BTreeMap,BTreeSet},fs,io::Write,path::{Path,PathBuf},sync::Mutex,time::{Duration,Instant,SystemTime}};
use tauri::{AppHandle,Manager,WebviewWindow};
const ROLE_CAP:usize=128*1024*1024;
const INDEX_CAP:usize=1024*1024;
const MAX_PAGES:usize=100;
const REFRESH:Duration=Duration::from_secs(300);

#[derive(Clone,PartialEq,Eq)]
struct Scope{owner:String,token:String,role:String}
fn current(app:&AppHandle)->Option<Scope>{
    let accounts=app.state::<Accounts>();
    let (owner,hint)=accounts.role_identity()?;
    let token=accounts.role_token(&owner)?;
    let role=app.state::<Roles>().active(Some((&owner,hint.as_deref())));
    Some(Scope{owner,token,role})
}
fn allowed(window:&WebviewWindow,role:&str)->Option<Scope>{
    if window.label()!="pet"||!window.is_visible().unwrap_or(false)||!action_assets::role_ok(role){return None;}
    current(window.app_handle()).filter(|scope|scope.role==role)
}
#[derive(Clone,Serialize,Deserialize)]
struct Cached{id:String,row:Saved,digest:String,bytes:usize,version:Option<String>}
#[derive(Default,Serialize,Deserialize)]
struct Index{items:Vec<Cached>,available:Option<BTreeSet<String>>}
fn hash(bytes:&[u8])->String{Sha256::digest(bytes).iter().map(|b|format!("{b:02x}")).collect()}
fn location(entry:&Cached)->String{format!("{}-{}.webp",entry.id,entry.digest)}
fn dir(assets:&Actions,role:&str)->PathBuf{assets.warm_root().join(role)}
fn folder_ok(parent:&Path)->bool{
    [Some(parent),parent.parent(),parent.parent().and_then(Path::parent)].into_iter().flatten()
        .all(|path|fs::symlink_metadata(path).is_ok_and(|m|m.is_dir()))
}
fn index(root:&Path,role:&str)->Index{load_index(root,role).0}
fn load_index(root:&Path,role:&str)->(Index,Vec<u8>){
    if !folder_ok(root){return (Index::default(),vec![]);}
    let Ok(raw)=role_cache::read_regular(&root.join("index.json"),INDEX_CAP) else{return (Index::default(),vec![]);};
    let Ok(mut index)=serde_json::from_slice::<Index>(&raw) else{return (Index::default(),raw);};
    let mut sum=0;
    let mut seen=BTreeSet::new();
    index.items.retain(|row|{
        if !asset_id(&row.id)||row.digest.len()!=64||!role_cache::hex(&row.digest)||
            !(1..=role_cache::SHEET_LIMIT).contains(&row.bytes)||!seen.insert(row.id.clone()) {return false;}
        let val=serde_json::to_value(&row.row).unwrap_or(Value::Null);
        if val["publicAssetId"]!=row.id||val["roleId"]!=role||val["sourceRoleId"]!=role||val["cacheBytes"]!=row.bytes{return false;}
        sum+=row.bytes;sum<=ROLE_CAP
    });
    (index,raw)
}
fn verified(root:&Path,entry:&Cached)->Option<Vec<u8>>{
    let bytes=role_cache::read_regular(&root.join(location(entry)),entry.bytes).ok()?;
    if bytes.len()!=entry.bytes||hash(&bytes)!=entry.digest{return None;}
    let val=serde_json::to_value(&entry.row).ok()?;
    let width=val["frameWidth"].as_u64().filter(|v|(1..=512).contains(v))? as usize;
    let height=val["frameHeight"].as_u64().filter(|v|(1..=512).contains(v))? as usize;
    let count=val["frameCount"].as_u64().filter(|v|(1..=60).contains(v))? as usize;
    if !val["frameMs"].as_u64().is_some_and(|v|(40..=1000).contains(&v))||
        crate::webp::dimensions(&bytes)!=Some((width*count,height)){return None;}
    Some(bytes)
}
fn atomic(path:&Path,body:&[u8])->Result<(),String>{
    let error=|_|"后台动作缓存不可写。".to_owned();
    let mut temp=tempfile::Builder::new().prefix(".warm-").tempfile_in(path.parent().ok_or("后台缓存目录无效。")?).map_err(error)?;
    temp.write_all(body).map_err(error)?;temp.persist(path).map_err(|err|error(err.error))?;Ok(())
}
fn eligible(available:Option<&BTreeSet<String>>,public:Option<&str>)->bool{
    match (available,public){(Some(catalog),Some(id))=>catalog.contains(id),_=>true}
}
// This stamp only skips repeat hashing in background refresh, never playback validation.
#[derive(Clone,Debug,PartialEq,Eq)]
struct Stamp{
    bytes:u64, modified:SystemTime, created:Option<SystemTime>,
    #[cfg(unix)]
    unix:(u64,u64,i64,i64),
}
fn stamp(path:&Path)->Option<Stamp>{
    let m=fs::symlink_metadata(path).ok()?;
    if !m.is_file(){return None;}
    #[cfg(unix)]
    use std::os::unix::fs::MetadataExt;
    Some(Stamp{bytes:m.len(),modified:m.modified().ok()?,created:m.created().ok(),
        #[cfg(unix)]
        unix:(m.dev(),m.ino(),m.ctime(),m.ctime_nsec()),
    })
}
fn unchanged<T:PartialEq>(previous:Option<&T>,observed:Option<&T>)->bool{
    previous.zip(observed).is_some_and(|(p,o)|p==o)
}
#[derive(Default)]
pub struct Warm{
    last:Mutex<Option<(Scope,Instant)>>,
    stamps:Mutex<BTreeMap<PathBuf,Stamp>>,
}
async fn refresh(app:&AppHandle,scope:&Scope)->Result<(),String>{
    let still=||current(app).as_ref()==Some(scope)&&app.get_webview_window("pet").is_some_and(|pet|pet.is_visible().unwrap_or(false));
    if !still(){return Ok(());}
    let accounts=app.state::<Accounts>();
    let (client,origin)=accounts.public_http();
    let roles=app.state::<Roles>();
    let selected=roles.visual(&scope.role)?;
    let assets=app.state::<Actions>();
    let mut before=None::<String>;
    let mut seen=BTreeSet::new();
    let mut catalog=BTreeMap::new();
    // A partial catalogue must never discard a valid offline copy.
    loop{
        if !still()||seen.len()>=MAX_PAGES{return Ok(());}
        let (items,next)=action_assets::catalogue_page(client,origin,&selected,before.as_deref()).await?;
        for item in items{catalog.insert(item.id.clone(),item);}
        if let Some(id)=next{
            if !seen.insert(id.clone()){return Ok(());}
            before=Some(id);
        }else{break;}
    }
    if !still(){return Ok(());}
    let folder=dir(&assets,&scope.role);
    fs::create_dir_all(&folder).map_err(|_|"后台素材目录不可用。")?;
    if !folder_ok(&folder){return Err("后台素材目录不安全。".into());}
    let (old_index, old_encoded)=load_index(&folder,&scope.role);
    let previous=old_index.items.into_iter().map(|row|(row.id.clone(),row)).collect::<BTreeMap<_,_>>();
    let store=app.state::<Warm>();
    let mut new_stamps=BTreeMap::new();
    let mut output=Index{available:Some(catalog.keys().cloned().collect()),items:vec![]};
    let mut total=0;
    for (id,data) in catalog{
        if !still(){return Ok(());}
        if total>=ROLE_CAP{break;}
        let old=previous.get(&id);
        let old_path=old.map(|entry|folder.join(location(entry)));
        let current_stamp=old_path.as_deref().and_then(stamp);
        let known=old_path.as_ref().is_some_and(|p|unchanged(store.stamps.lock().unwrap().get(p),current_stamp.as_ref()));
        let mut old_bytes=None;
        if !known {old_bytes=old.and_then(|entry|verified(&folder,entry));}
        let verified_old=known || old_bytes.is_some();
        if verified_old {
            if let Some((path,observed))=old_path.as_ref().zip(current_stamp.as_ref()) {
                if known || unchanged(Some(observed),stamp(path).as_ref()) {new_stamps.insert(path.clone(),observed.clone());}
            }
        }
        let mut entry=old.filter(|_|verified_old).cloned();
        if let Some(cached)=entry.as_ref().filter(|entry|entry.version==data.version){
            let row=serde_json::to_value(&cached.row).unwrap_or(Value::Null);
            if row["frameCount"]==data.frame_count&&row["frameMs"]==data.frame_ms&&row["name"]==data.name{
                if total+cached.bytes<=ROLE_CAP{total+=cached.bytes;output.items.push(cached.clone());}
                continue;
            }
        }
        // A changed catalogue version may still reference identical bytes.
        if known {old_bytes=old.and_then(|entry|verified(&folder,entry));}
        if let Ok((row,bytes,digest))=action_assets::fetch_for_play(client,origin,&assets,&selected,&id,old_bytes).await{
            if !still(){return Ok(());}
            let candidate=Cached{id,row,digest,bytes:bytes.len(),version:data.version};
            if total+candidate.bytes<=ROLE_CAP&&atomic(&folder.join(location(&candidate)),&bytes).is_ok(){
                let path=folder.join(location(&candidate));
                if let Some(observed)=stamp(&path){new_stamps.insert(path,observed);}
                entry=Some(candidate);
            }
        }
        if let Some(cached)=entry.filter(|item|total+item.bytes<=ROLE_CAP){total+=cached.bytes;output.items.push(cached);}
    }
    if !still(){return Ok(());}
    let encoded=serde_json::to_vec(&output).map_err(|_|"索引不可写。")?;
    if encoded.len()>INDEX_CAP{return Err("索引过大。".into());}
    let dirty=encoded!=old_encoded;
    if dirty {atomic(&folder.join("index.json"),&encoded)?;}
    // Only keep verification stamps for the active role's retained index entries.
    let mut stamps=store.stamps.lock().unwrap();
    stamps.clear();
    for entry in &output.items{
        let path=folder.join(location(entry));
        if let Some(observed)=new_stamps.remove(&path){stamps.insert(path,observed);}
    }
    drop(stamps);
    if !dirty{return Ok(());}
    let keep=output.items.iter().map(location).collect::<BTreeSet<_>>();
    if let Ok(entries)=fs::read_dir(&folder){
        for entry in entries.flatten(){
            if let Some(name)=entry.file_name().to_str(){
                if !keep.contains(name)&&name.strip_suffix(".webp").and_then(|name|name.split_once('-')).is_some_and(|(id,digest)|
                    asset_id(id)&&digest.len()==64&&role_cache::hex(digest)){let _=fs::remove_file(entry.path());}
            }
        }
    }
    Ok(())
}
pub async fn run(app:AppHandle){
    let store=app.state::<Warm>();
    loop{
        if let Some(scope)=current(&app).filter(|_|app.get_webview_window("pet").is_some_and(|pet|pet.is_visible().unwrap_or(false))){
            let permitted={
                let mut last=store.last.lock().unwrap();
                let permitted=last.as_ref().is_none_or(|(prior,now)|prior!=&scope||now.elapsed()>=REFRESH);
                if permitted{*last=Some((scope.clone(),Instant::now()));}
                permitted
            };
            if permitted{let _=refresh(&app,&scope).await;}
        }
        tokio::time::sleep(Duration::from_secs(10)).await;
    }
}
#[tauri::command]
pub async fn ambient_ids(window:WebviewWindow,role:String)->Vec<String>{
    let Some(scope)=allowed(&window,&role)else{return vec![];};
    let assets=window.state::<Actions>();
    let folder=dir(&assets,&role);let saved=index(&folder,&role);
    let pool=assets.cached_pool(&scope.owner,&role);
    let Ok(flags)=window.state::<crate::action_preferences::LocalPreferences>().read(&scope.owner,&role) else{return vec![];};
    let disabled=pool.iter().filter(|(id,_)|flags.iter().any(|f|f.id==*id&&f.no_idle)).map(|(id,p)|p.as_ref().map_or_else(||id.clone(),|k|format!("public:{k}"))).collect::<BTreeSet<_>>();
    let mut keys=pool.into_iter().filter(|(_,public)|eligible(saved.available.as_ref(),public.as_deref()))
        .map(|(id,public)|public.map_or(id,|key|format!("public:{key}"))).collect::<BTreeSet<_>>();
    keys.extend(saved.items.iter().filter(|item|eligible(saved.available.as_ref(),Some(&item.id)))
        .map(|item|format!("public:{}",item.id)));
    if allowed(&window,&role).as_ref()!=Some(&scope){return vec![];}
    keys.into_iter().filter(|id|!disabled.contains(id)).collect()
}
#[tauri::command]
pub async fn ambient_visual(window:WebviewWindow,role:String,id:String)->Option<Value>{
    let scope=allowed(&window,&role)?;
    let assets=window.state::<Actions>();
    let result=if let Some(public)=id.strip_prefix("public:").filter(|public|asset_id(public)){
        let folder=dir(&assets,&role);let saved=index(&folder,&role);
        if !eligible(saved.available.as_ref(),Some(public)){return None;}
        action_assets::offline_public_photo(&assets,&role,public).ok().or_else(||{
            let entry=saved.items.iter().find(|item|item.id==public)?;
            Some(action_assets::visual(&entry.row,&verified(&folder,entry)?))
        })
    }else{
        if !action_assets::id_ok(&id)||!assets.cached_pool(&scope.owner,&role).iter().any(|(key,public)|key==&id&&public.is_none()){return None;}
        assets.owned_visual(&scope.owner,&role,&id).ok()
    };
    if allowed(&window,&role).as_ref()!=Some(&scope){return None;}
    result
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn background_verification_skips_only_matching_file_stamps(){
        let dir=tempfile::tempdir().unwrap();
        let file=dir.path().join("test.webp");
        assert!(!unchanged(stamp(&file).as_ref(),stamp(&file).as_ref()));
        fs::write(&file,b"old bytes").unwrap();
        let original=stamp(&file).unwrap();
        assert!(unchanged(Some(&original),stamp(&file).as_ref()));
        atomic(&file,b"different").unwrap();
        assert!(!unchanged(Some(&original),stamp(&file).as_ref()));
        fs::remove_file(&file).unwrap();
        assert!(!unchanged(Some(&original),stamp(&file).as_ref()));
    }
    #[test]
    fn a_complete_catalogue_disables_delisted_cached_actions_but_offline_does_not_hide_them(){
        let catalog=BTreeSet::from(["listed".to_owned()]);
        assert!(eligible(None,Some("old")));
        assert!(!eligible(Some(&catalog),Some("old")));
        assert!(eligible(Some(&catalog),Some("listed")));
        assert!(eligible(Some(&catalog),None));
    }
}
