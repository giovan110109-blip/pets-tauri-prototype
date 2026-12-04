// Read only known settings and validated artifacts after explicit confirmation in the experimental app.
use crate::{accounts::Accounts,action_assets::{self,Actions},action_preferences::LocalPreferences,mcp_local,
    public_catalog::asset_id,quick_settings::QuickSettings,role_cache,roles::{self,Roles},timers::Timers};
use chrono::{Local,TimeZone,Utc};
use serde_json::{json,Value};
use sha2::{Digest,Sha256};
use std::{collections::{BTreeMap,BTreeSet},fs,io::Write,path::{Path,PathBuf},sync::atomic::{AtomicBool,Ordering}};
use tauri::{AppHandle,Manager,PhysicalPosition,WebviewWindow,WindowEvent};
const OLD:&str="小眼镜桌宠";
const MIN:i64=60_000;
const WINDOW_MS:i64=7*24*60*MIN;
const LIMIT_BYTES:usize=64*1024*1024;

pub struct Migration{
    position:Option<PathBuf>,armed:AtomicBool,gate:tokio::sync::Mutex<()>,
}
impl Migration{
    pub fn new(position:Option<PathBuf>)->Self{Self{position,armed:AtomicBool::new(false),gate:tokio::sync::Mutex::new(())}}
}
fn digest(text:&str)->String{Sha256::digest(text).iter().map(|b|format!("{b:02x}")).collect()}
fn legacy_root()->Option<PathBuf>{
    #[cfg(target_os="macos")]
    let folder=std::env::var_os("HOME").map(PathBuf::from)?.join("Library/Application Support").join(OLD);
    #[cfg(windows)]
    let folder=std::env::var_os("APPDATA").map(PathBuf::from)?.join(OLD);
    mcp_local::source_directory(&folder).ok()?;
    Some(folder)
}
fn json_file(root:&Path,name:&str,max:usize)->Option<Value>{
    serde_json::from_slice(&mcp_local::safe_read(&root.join(name),max,false).ok()?).ok()
}
fn account_data(data:&Value,owner:&str)->Option<(Value,Value,i64)>{
    if !asset_id(owner){return None;}
    let item=data["accounts"].get(owner)?;
    let rules=item["localReminderRules"].as_array()?;
    let effective=item["reminderEffectiveAt"].as_i64().filter(|v|*v>=0).unwrap_or(0);
    Some((json!(rules),item["shown"].clone(),effective))
}
fn coordinates(raw:&Value)->Option<(i32,i32)>{
    let convert=|n:&Value|n.as_i64().filter(|n|(-32000..=32000).contains(n)).map(|v|v as i32);
    Some((convert(&raw["x"])?,convert(&raw["y"])?))
}
fn persist(path:&Path,data:&Value)->Option<()>{
    let parent=path.parent()?;
    fs::create_dir_all(parent).ok()?;
    let mut temp=tempfile::Builder::new().prefix(".pet-position-").tempfile_in(parent).ok()?;
    temp.write_all(data.to_string().as_bytes()).ok()?;temp.as_file().sync_all().ok()?;
    temp.persist(path).ok()?;Some(())
}
fn placement(window:&WebviewWindow,position:(i32,i32),logical:bool)->Option<(i32,i32)>{
    let monitor=window.monitor_from_point(position.0 as f64,position.1 as f64).ok().flatten()
        .or_else(||window.primary_monitor().ok().flatten())?;
    let scale=if logical{monitor.scale_factor()}else{1.};
    let work=monitor.work_area();let current=window.outer_size().ok()?;
    let xmax=work.position.x+work.size.width.saturating_sub(current.width) as i32;
    let ymax=work.position.y+work.size.height.saturating_sub(current.height) as i32;
    Some((((position.0 as f64*scale).round() as i32).clamp(work.position.x,xmax),
        ((position.1 as f64*scale).round() as i32).clamp(work.position.y,ymax)))
}
pub fn restore(window:&WebviewWindow){
    let app=window.app_handle();
    let migration=app.state::<Migration>();
    if let Some(file)=&migration.position{
        if let Some(position)=json_file(file.parent().unwrap_or(file),file.file_name().and_then(|s|s.to_str()).unwrap_or(""),1024)
            .and_then(|raw|coordinates(&raw)).and_then(|position|placement(window,position,false)){
            let _=window.set_position(PhysicalPosition::new(position.0,position.1));
        }
    }
    let app=app.clone();
    window.on_window_event(move|event|{
        if let WindowEvent::Moved(pos)=event{
            let migration=app.state::<Migration>();
            if migration.armed.load(Ordering::Relaxed){
                if let Some(path)=&migration.position{let _=persist(path,&json!({"x":pos.x,"y":pos.y}));}
            }
        }
    });
}
pub fn user_drag(app:&AppHandle){app.state::<Migration>().armed.store(true,Ordering::Relaxed);}
fn saved_key(role:&str)->String{
    if action_assets::role_ok(role){role.into()}
    else{format!("local-{}",&digest(role)[..32])}
}
fn user(app:&AppHandle)->Option<(String,String)>{
    let accounts=app.state::<Accounts>();
    if accounts.is_isolated(){return None;}
    let (owner,_)=accounts.role_identity()?;
    let token=accounts.role_token(&owner)?;
    Some((owner,token))
}
fn past_key(raw:&str,now:i64)->Option<(String,i64)>{
    if raw.len()>140{return None;}
    if let Some(once)=raw.strip_prefix("once/"){
        let (_,timestamp)=once.split_once('/')?;
        let at=chrono::DateTime::parse_from_rfc3339(timestamp).ok()?.timestamp_millis();
        return (at>=now-WINDOW_MS&&at<=now).then(||(raw.into(),at));
    }
    let (day,rest)=raw.split_once('/')?;
    let date=chrono::NaiveDate::parse_from_str(day,"%Y-%m-%d").ok()?;
    let at=Local.from_local_datetime(&date.and_hms_opt(0,0,0)?).earliest()?.timestamp_millis();
    if at<now-WINDOW_MS||at>now{return None;}
    let rest=rest.strip_prefix("remote/").unwrap_or(rest);
    if rest.contains('/'){return Some((format!("{day}/{rest}"),at));}
    let times:&[&str]=match rest{
        "good-morning"=>&["09:30"],"lunch"=>&["11:30"],"end-of-day"=>&["17:00"],
        "water"=>&["09:00","10:00","11:00","13:00","14:00","15:00","16:00"],_=>return None,
    };
    // Legacy water had just one unqualified key. Do not mark all future hours read.
    (times.len()==1).then(||(format!("{day}/{rest}/{}",times[0]),at))
}
fn transferable_rules(data:&Value,now:i64)->BTreeMap<String,i64>{
    data.as_array().into_iter().flatten().take(4096).filter_map(|row|past_key(row.as_str()?,now)).collect()
}
#[derive(Default)]
struct Counts{roles:usize,actions:usize,settings:usize,skipped:usize}
fn stage_public(root:&Path,id:&str)->Result<(role_cache::RolePackage,role_cache::CacheMarker),String>{
    mcp_local::source_directory(root).map_err(|_|"缓存目录不安全。")?;
    let marker=json_file(root,".public-cache.json",1024).ok_or("公开角色身份缺失。")?;
    let source=marker["id"].as_str().filter(|id|asset_id(id)).ok_or("公开编号无效。")?;
    let version=marker["version"].as_str().filter(|v|v.len()==64&&role_cache::hex(v)).map(str::to_owned);
    let manifest=json_file(root,"pet.json",64*1024).ok_or("角色配置不可读。")?;
    let mut files=BTreeMap::new();let mut bytes=0;
    for motion in manifest["motions"].as_object().filter(|m|m.len()<=18).ok_or("角色动作不可读。")?.values(){
        let sheet=motion["sheet"].as_str().filter(|name|role_cache::sheet_name(name)).ok_or("图集名称无效。")?;
        if !files.contains_key(sheet){
            let content=mcp_local::safe_read(&root.join(sheet),role_cache::SHEET_LIMIT,false).map_err(|_|"角色图集不可读。")?;
            bytes+=content.len();if bytes>role_cache::PACKAGE_LIMIT{return Err("角色包过大。".into());}
            crate::role_reference::decode(&content)?;
            files.insert(sheet.into(),content);
        }
    }
    let data=role_cache::validate_role(id,manifest,files)?;
    Ok((data,role_cache::CacheMarker{asset:source.into(),version,downloaded:marker["downloaded"]==true}))
}
fn role_size(role:&Value)->(usize,usize){
    (role["cellWidth"].as_u64().unwrap_or(192) as usize,role["cellHeight"].as_u64().unwrap_or(208) as usize)
}
fn action_bytes(root:&Path,owner:&str,old:&str,id:&str,dims:(usize,usize),limit:usize)->Option<(String,usize,usize,Vec<u8>)>{
    if !action_assets::id_ok(id){return None;}
    mcp_local::source_directory(root).ok()?;
    let meta=json_file(root,"action.json",8192)?;
    // An unscoped legacy action cannot be attributed reliably, so never migrate it as private.
    if meta["ownerId"]!=owner||meta["id"]!=id||meta["roleId"]!=old||!meta["publicAssetId"].is_null()||
        (!meta["sourceRoleId"].is_null()&&meta["sourceRoleId"]!=old){return None;}
    let name=meta["name"].as_str()?.trim();
    if !(1..=24).contains(&name.encode_utf16().count())||name.chars().any(char::is_control){return None;}
    if meta["frameWidth"].as_u64()!=Some(dims.0 as u64)||meta["frameHeight"].as_u64()!=Some(dims.1 as u64){return None;}
    let ms=meta["frameMs"].as_u64().filter(|v|(40..=1000).contains(v))? as usize;
    let bytes=mcp_local::safe_read(&root.join("sheet.webp"),limit.min(role_cache::SHEET_LIMIT),false).ok()?;
    let count=crate::mcp_import::inspect_action(&bytes,dims.0,dims.1).ok()?;
    if meta["frameCount"].as_u64()!=Some(count as u64){return None;}
    Some((name.into(),ms,count,bytes))
}
fn migrate(app:&AppHandle,old:&Path,auth:&(String,String))->Counts{
    let mut counts=Counts::default();
    let allowed=||user(app).as_ref()==Some(auth);
    let owner=&auth.0;
    if !allowed(){return counts;}
    let roles=app.state::<Roles>();let assets=app.state::<Actions>();
    let Ok(_role_lock)=roles.pending.try_lock()else{return counts;};
    let Ok(_action_lock)=assets.pending.try_lock()else{return counts;};
    let selected=json_file(old,"role-selections.json",256*1024).and_then(|raw|raw[format!("account-{}",digest(owner))].as_str()
        .filter(|id|crate::mcp_import::folder_name(id)).map(str::to_owned));
    let mut known=BTreeSet::from(["chibi-glasses".to_owned(),"jingjing".to_owned(),"xingjiuqi".to_owned()]);
    let roles_folder=old.join("imported-roles");
    if mcp_local::source_directory(&roles_folder).is_ok(){
        if let Ok(entries)=fs::read_dir(&roles_folder){
            known.extend(entries.flatten().take(30).filter_map(|entry|entry.file_name().into_string().ok())
                .filter(|name|crate::mcp_import::folder_name(name)));
        }
    }
    if let Some(id)=&selected{known.insert(id.clone());}
    let mut role_bytes=LIMIT_BYTES;
    let mut action_limit=LIMIT_BYTES;
    for old_id in known{
        if !allowed(){return counts;}
        let id=saved_key(&old_id);
        if roles.visual(&id).is_err()&&role_bytes>0&&mcp_local::source_directory(&roles_folder).is_ok(){
            let source=roles_folder.join(&old_id);
            let result=if role_cache::public_id(&id){stage_public(&source,&id).map(|(pack,marker)|(pack,Some(marker)))}
                else{crate::mcp_import::read_role(&source).map(|pack|(pack,None))};
            if let Ok((pack,marker))=result {
                let size=pack.sheets.values().map(Vec::len).sum::<usize>();
                if size>role_bytes||pack.manifest["id"]!=id||!allowed(){counts.skipped+=1;continue;}
                let installed=match marker{
                    Some(marker)=>roles.cache.install(&id,pack,marker),
                    None=>roles.cache.install_local(&id,pack),
                };
                if installed.is_ok(){counts.roles+=1;role_bytes-=size;}else{counts.skipped+=1;}
            }
        }
        let Ok(data)=roles.visual(&id)else{counts.skipped+=1;continue;};
        let dirs=old.join("local-actions");let role_dir=dirs.join(&old_id);
        let dims=role_size(&data);
        if mcp_local::source_directory(&dirs).is_ok()&&mcp_local::source_directory(&role_dir).is_ok(){
            if let Ok(entries)=fs::read_dir(role_dir){
                for entry in entries.flatten().take(24){
                    let Ok(action)=entry.file_name().into_string()else{continue;};
                    if !allowed()||action_limit==0{break;}
                    if let Some((name,ms,count,bytes))=action_bytes(&entry.path(),owner,&old_id,&action,dims,action_limit){
                        if assets.owned_row(owner,&id,&action).is_ok(){continue;}
                        let bytes_len=bytes.len();
                        if assets.install_private(owner,&id,&action,&name,ms,dims.0,dims.1,count,bytes,allowed).is_ok(){
                            counts.actions+=1;action_limit-=bytes_len;
                        }else{counts.skipped+=1;}
                    }
                }
            }
        }
        let assembly=old.join("local-action-assemblies");
        if allowed()&&mcp_local::source_directory(&assembly).is_ok(){
            let file=format!("{}.json",digest(&format!("{owner}:{old_id}")));
            if let Some(items)=json_file(&assembly,&file,4096){
                if app.state::<LocalPreferences>().import_legacy(owner,&id,items,|action|assets.owned_row(owner,&id,action).is_ok())==Ok(true){
                    counts.settings+=1;
                }
            }
        }
    }
    if let Some(role)=selected.filter(|_|allowed()){
        if roles.import_choice(owner,&saved_key(&role))==Ok(true){counts.settings+=1;}
    }
    if !allowed(){return counts;}
    let quick=old.join("chat-quick-reminders");
    if mcp_local::source_directory(&quick).is_ok(){
        if let Some(value)=json_file(&quick,&format!("{}.json",digest(owner)),48*1024){
            if app.state::<QuickSettings>().import_legacy(owner,value)==Ok(true){counts.settings+=1;}
        }
    }
    if let Some(state)=json_file(old,"state.json",512*1024){
        if let Some((mut rules,shown,effective))=account_data(&state,owner){
            if let Some(rows)=rules.as_array_mut(){
                for row in rows {
                    if let Some(id)=row["localAction"]["roleId"].as_str(){
                        row["localAction"]["roleId"]=json!(saved_key(id));
                    }
                }
            }
            let now=Utc::now().timestamp_millis();
            let shown=transferable_rules(&shown,now);
            if app.state::<Timers>().import_legacy(owner,rules,effective,shown)==Ok(true){counts.settings+=1;}
        }
        if let Some(path)=&app.state::<Migration>().position{
            if fs::symlink_metadata(path).is_err(){
                if let (Some(window),Some(pos))=(app.get_webview_window("pet"),coordinates(&state["position"])){
                    if let Some((x,y))=placement(&window,pos,true){
                        if persist(path,&json!({"x":x,"y":y})).is_some(){
                            let _=window.set_position(PhysicalPosition::new(x,y));
                            counts.settings+=1;
                        }
                    }
                }
            }
        }
    }
    counts
}
pub async fn open(app:AppHandle){
    let Some(auth)=user(&app)else{let _=crate::account_windows::open_account(&app,None);return;};
    let state=app.state::<Migration>();let Ok(_gate)=state.gate.try_lock()else{return;};
    let Some(source)=legacy_root()else{crate::updates::inform(&app,"未找到旧版资料","没有在这台电脑找到旧桌宠的资料目录。没有改动任何文件。").await;return;};
    let approved=crate::mcp_import::confirm(&app,"迁移旧版桌宠数据","把旧版的本机设置和可验证的素材复制到当前版本？".into(),
        "只复制可确认的数据，不覆盖当前版本已有设置，不读取登录凭据或聊天缓存，原版保持原样。".into()).await;
    if approved!=Ok(true)||user(&app).as_ref()!=Some(&auth){return;}
    let handle=app.clone();
    let report=tauri::async_runtime::spawn_blocking(move||migrate(&handle,&source,&auth)).await.unwrap_or_default();
    roles::refresh(&app);
    crate::updates::inform(&app,"旧版数据迁移结果",&format!("已复制 {} 个角色、{} 个本机动作、{} 项设置。另有 {} 项未能复制或不兼容。不会覆盖当前版本已有设置。",report.roles,report.actions,report.settings,report.skipped)).await;
}

#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn reads_only_requested_account_and_rekeys_old_roles_and_reminders(){
        let owner="aaaaaaaaaaaaaaaaaaaaaaaa";let other="bbbbbbbbbbbbbbbbbbbbbbbb";
        let values=json!({"accounts":{(owner):{"localReminderRules":[],"shown":[],"reminderEffectiveAt":1},(other):{"mcpEnabled":true}}});
        assert_eq!(account_data(&values,owner).unwrap().2,1);
        assert!(account_data(&values,other).is_none());
        assert_eq!(saved_key("jingjing"),"jingjing");
        assert!(role_cache::local_id(&saved_key("custom-cat")));
        let now=Local.with_ymd_and_hms(2026,6,15,12,0,0).single().unwrap().timestamp_millis();
        let records=transferable_rules(&json!(["2026-6-15/good-morning","2026-6-15/remote/my-rule/10:00",
            "2025-6-15/good-morning","../../"]),now);
        assert!(records.contains_key("2026-6-15/good-morning/09:30"));
        assert!(records.contains_key("2026-6-15/my-rule/10:00"));assert_eq!(records.len(),2);
    }
    #[test]
    fn unrelated_or_ownerless_action_is_not_migrated(){
        let root=tempfile::tempdir().unwrap();
        let id="00000000-0000-0000-0000-000000000001";
        let user="aaaaaaaaaaaaaaaaaaaaaaaa";
        for owner in [Value::Null,json!("bbbbbbbbbbbbbbbbbbbbbbbb")]{
            fs::write(root.path().join("action.json"),json!({"ownerId":owner,"id":id,"roleId":"jingjing"}).to_string()).unwrap();
            assert!(action_bytes(root.path(),user,"jingjing",id,(192,208),8192).is_none());
        }
    }
}
