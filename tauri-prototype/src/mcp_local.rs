use crate::{accounts::Accounts,action_assets, mcp_codec,role_cache,role_reference,roles::{self,Roles}};
use serde::{Serialize,Deserialize};
use serde_json::{json,Value};
use sha2::{Digest,Sha256};
use std::{fs,io,io::{Read,Write},path::{Path,PathBuf},sync::{Arc,Mutex,atomic::{AtomicBool,Ordering}},time::Duration};
use tokio::{io::{AsyncBufReadExt,AsyncRead,AsyncWrite,AsyncWriteExt,BufReader},sync::{Mutex as AsyncMutex,Notify,Semaphore},time::timeout};
use tauri::{AppHandle,Emitter,Manager,WebviewUrl,WebviewWindow,WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;
const ENTRY:&str="entry.json";
const NAME:&str="giovan-pets";
const ENDPOINT_FLAG:&str="--pets-mcp-stdio";

fn random<const N:usize>()->io::Result<String>{
    let mut bytes=[0_u8;N];
    getrandom::fill(&mut bytes).map_err(|_|io::Error::other("random unavailable"))?;
    Ok(bytes.iter().map(|b|format!("{b:02x}")).collect())
}
fn hex(s:&str,n:usize)->bool{s.len()==n&&role_cache::hex(s)}
fn root()->io::Result<PathBuf>{
    #[cfg(unix)]{
        Ok(PathBuf::from(format!("/tmp/giovan-tauri-mcp-{}",unsafe{libc::geteuid()})))
    }
    #[cfg(windows)]{
        use std::path::{Component,Prefix};
        let local=std::env::var_os("LOCALAPPDATA").map(PathBuf::from).ok_or_else(||io::Error::other("LOCALAPPDATA unavailable"))?;
        if !local.is_absolute()||!matches!(local.components().next(),Some(Component::Prefix(pref)) if matches!(pref.kind(),Prefix::Disk(_)|Prefix::VerbatimDisk(_))) {
            return Err(io::Error::other("not a local profile"));
        }
        for parent in local.ancestors().take(3){check_dir(parent)?;}
        Ok(local.join("GiovanPets-Tauri-MCP"))
    }
}
fn check_dir(path:&Path)->io::Result<()>{
    let info=fs::symlink_metadata(path)?;
    if !info.is_dir(){return Err(io::Error::other("invalid private directory"));}
    #[cfg(unix)]{
        use std::os::unix::fs::MetadataExt;
        if info.uid()!=unsafe{libc::geteuid()}||info.mode()&0o077!=0{return Err(io::Error::other("not private"));}
    }
    #[cfg(windows)]{
        use std::os::windows::fs::MetadataExt;
        if info.file_attributes()&0x400!=0{return Err(io::Error::other("not a regular directory"));}
    }
    Ok(())
}
fn create_dir(path:&Path)->io::Result<()>{
    let mut builder=fs::DirBuilder::new();
    #[cfg(unix)]{use std::os::unix::fs::DirBuilderExt;builder.mode(0o700);}
    match builder.create(path){Ok(())=>{},Err(e) if e.kind()==io::ErrorKind::AlreadyExists=>{},Err(e)=>return Err(e)}
    check_dir(path)
}
pub(crate) fn source_directory(path:&Path)->io::Result<()>{
    let info=fs::symlink_metadata(path)?;
    if !info.is_dir(){return Err(io::Error::other("invalid directory"));}
    #[cfg(unix)]{
        use std::os::unix::fs::MetadataExt;
        if info.uid()!=unsafe{libc::geteuid()}||info.mode()&0o022!=0{return Err(io::Error::other("directory owner invalid"));}
    }
    #[cfg(windows)]{
        use std::os::windows::fs::MetadataExt;
        if info.file_attributes()&0x400!=0{return Err(io::Error::other("unexpected directory link"));}
    }
    Ok(())
}
#[derive(Clone,Serialize,Deserialize)]
struct Entry{socket:String,token:String}
impl Entry{
    fn check(&self)->bool{hex(&self.socket,20)&&hex(&self.token,64)}
}
pub(crate) fn safe_read(path:&Path,max:usize,private:bool)->io::Result<Vec<u8>>{
    let pre=fs::symlink_metadata(path)?;
    if !pre.is_file()||pre.len()>max as u64{return Err(io::Error::other("invalid file"));}
    let mut flags=fs::OpenOptions::new();flags.read(true);
    #[cfg(unix)]{use std::os::unix::fs::OpenOptionsExt;flags.custom_flags(libc::O_NOFOLLOW|libc::O_NONBLOCK);}
    #[cfg(windows)]{use std::os::windows::fs::OpenOptionsExt;flags.custom_flags(0x00200000);}
    let file=flags.open(path)?;
    let after=file.metadata()?;
    if !after.is_file()||after.len()!=pre.len(){return Err(io::Error::other("file changed"));}
    #[cfg(unix)]{
        use std::os::unix::fs::MetadataExt;
        if after.nlink()!=1||pre.dev()!=after.dev()||pre.ino()!=after.ino()||
            (private&&(after.uid()!=unsafe{libc::geteuid()}||after.mode()&0o077!=0)){
            return Err(io::Error::other("file permissions invalid"));
        }
    }
    #[cfg(windows)]{
        use std::os::windows::fs::MetadataExt;
        let _=private;
        if after.file_attributes()&0x400!=0{return Err(io::Error::other("not a regular file"));}
    }
    let mut bytes=Vec::new();file.take(max as u64+1).read_to_end(&mut bytes)?;
    if bytes.len() as u64!=pre.len(){return Err(io::Error::other("file changed"));}
    Ok(bytes)
}
fn entry(dir:&Path)->io::Result<Entry>{
    check_dir(dir)?;
    let data:Entry=serde_json::from_slice(&safe_read(&dir.join(ENTRY),1024,true)?).map_err(io::Error::other)?;
    if !data.check(){return Err(io::Error::other("invalid MCP endpoint"));}
    Ok(data)
}
fn atomic(file:&Path,bytes:&[u8])->io::Result<()>{
    let mut stage=tempfile::Builder::new().prefix(".pets-mcp-").tempfile_in(file.parent().ok_or_else(||io::Error::other("bad directory"))?)?;
    stage.write_all(bytes)?;stage.as_file().sync_all()?;stage.persist(file).map_err(|e|e.error)?;
    Ok(())
}
fn socket(dir:&Path,tag:&str)->PathBuf{
    #[cfg(unix)]{dir.join(format!("mcp-{tag}.sock"))}
    #[cfg(windows)]{let _=dir;PathBuf::from(format!(r"\\.\pipe\giovan-tauri-{tag}"))}
}
async fn line<R:AsyncRead+Unpin>(stream:&mut R)->io::Result<Vec<u8>>{
    let mut reader=BufReader::new(stream);
    let mut out=Vec::new();
    loop{
        let bytes=reader.fill_buf().await?;
        if bytes.is_empty(){return Err(io::Error::other("empty or incomplete line"));}
        let n=bytes.iter().position(|b|*b==b'\n').map(|i|i+1).unwrap_or(bytes.len());
        if n+out.len()>mcp_codec::LIMIT{return Err(io::Error::other("line too long"));}
        out.extend_from_slice(&bytes[..n]);reader.consume(n);
        if out.last()==Some(&b'\n'){return Ok(out);}
    }
}
async fn exchange<S:AsyncRead+AsyncWrite+Unpin>(mut stream:S,request:Value)->Result<Value,String>{
    let message=format!("{request}\n");
    if message.len()>mcp_codec::LIMIT{return Err("MCP 请求太长。".into());}
    stream.write_all(message.as_bytes()).await.map_err(|_|"无法连接桌宠。")?;
    let raw=line(&mut stream).await.map_err(|_|"桌宠连接已关闭。")?;
    let reply:Value=serde_json::from_slice(&raw).map_err(|_|"桌宠返回无效。")?;
    if let Some(msg)=reply["error"].as_str(){return Err(msg.into());}
    reply["result"].is_object().then(||reply["result"].clone()).ok_or("桌宠返回无效。".into())
}
async fn desktop_call(dir:&Path,name:&str,args:&Value)->Result<Value,String>{
    let data=entry(dir).map_err(|_|"本机桌宠 MCP 未开启。")?;
    let path=socket(dir,&data.socket);
    #[cfg(unix)]
    let stream=tokio::net::UnixStream::connect(path).await.map_err(|_|"本机桌宠 MCP 未开启。")?;
    #[cfg(windows)]
    let stream={
        let mut opened=None;
        for _ in 0..20{
            match tokio::net::windows::named_pipe::ClientOptions::new().open(&path){
                Ok(stream)=>{opened=Some(stream);break;},
                Err(err) if err.raw_os_error()==Some(231)=>tokio::time::sleep(Duration::from_millis(40)).await,
                _=>break
            }
        }
        opened.ok_or("本机桌宠 MCP 未开启。")?
    };
    exchange(stream,json!({"token":data.token,"name":name,"args":args})).await
}
pub fn stdio(){
    let Ok(dir)=root()else{return;};
    let Ok(runtime)=tokio::runtime::Builder::new_current_thread().enable_all().build()else{return;};
    mcp_codec::stdio(|name,args|runtime.block_on(async{
        timeout(Duration::from_secs(120),desktop_call(&dir,name,args)).await.map_err(|_|"桌宠 MCP 等待超时。")?
    }));
}

#[derive(Clone,PartialEq)]
struct Auth{owner:String,session:String}
fn current(app:&AppHandle)->Option<Auth>{
    let accounts=app.state::<Accounts>();
    let (owner,_)=accounts.role_identity()?;
    let session=accounts.role_token(&owner)?;
    Some(Auth{owner,session})
}
fn valid_scope(app:&AppHandle,auth:&Auth,cancel:&AtomicBool)->bool{
    !cancel.load(Ordering::Relaxed)&&current(app).as_ref()==Some(auth)
}
fn constant_match(expected:&str,value:&str)->bool{
    if value.len()!=64{return false;}
    expected.bytes().zip(value.bytes()).fold(0,|diff,(a,b)|diff|(a^b))==0
}
async fn tools(app:&AppHandle,auth:&Auth,dir:&Path,cancel:&AtomicBool,request_cancel:&AtomicBool,name:&str,args:&Value)->Result<Value,String>{
    if request_cancel.load(Ordering::Relaxed)||!valid_scope(app,auth,cancel)||!mcp_codec::tool(name,args){return Err("本机 MCP 尚未授权。".into());}
    let allowed=||!request_cancel.load(Ordering::Relaxed)&&valid_scope(app,auth,cancel);
    if name=="pets_import_role"{
        let folder=args["folderName"].as_str().filter(|s|crate::mcp_import::folder_name(s)).ok_or("文件夹名称无效。")?;
        let inbox=dir.join("inbox");check_dir(&inbox).map_err(|_|"收件箱权限不正确。")?;
        let path=inbox.join(folder);
        let package=tauri::async_runtime::spawn_blocking(move||crate::mcp_import::read_role(&path)).await
            .map_err(|_|"无法读取角色。")??;
        if !allowed(){return Err("操作已取消。".into());}
        let id=package.manifest["id"].as_str().ok_or("角色 ID 无效。")?.to_owned();
        let name=package.manifest["displayName"].as_str().unwrap_or("桌宠");
        let roles=app.state::<Roles>();
        let _pending=roles.pending.try_lock().map_err(|_|"请先结束当前角色操作。")?;
        if roles.cache.metadata(&id).is_ok(){return Err("这个本机角色已存在，未覆盖。".into());}
        if !crate::mcp_import::confirm(app,"导入本机角色",format!("将「{name}」加入角色库？"),
            "只保存在本机，不会公开或上传。导入后可在角色选择中启用。".into()).await?{
            return Ok(json!({"imported":false}));
        }
        if !allowed(){return Err("操作已取消。".into());}
        roles.cache.install_local(&id,package)?;
        if let Some(window)=app.get_webview_window("roles"){let _=window.emit("prototype-role-changed",());}
        return Ok(json!({"imported":true,"roleId":id}));
    }
    let listed=roles::available_roles(app)?;
    let roles=app.state::<Roles>();
    if name=="pets_list_roles"{
        let rows=listed.iter().take(32).filter_map(|item|{
            let id=item["id"].as_str()?;
            let role=roles.visual(id).ok()?;
            let frame=role_reference::frame(&role).ok()?;
            Some(json!({"id":id,"name":item["displayName"],"selected":item["selected"],"frameWidth":frame.width,"frameHeight":frame.height}))
        }).collect::<Vec<_>>();
        return Ok(json!({"roles":rows}));
    }
    let role_id=args["roleId"].as_str().or_else(||listed.iter().find(|row|row["selected"]==true)
        .and_then(|row|row["id"].as_str())).ok_or("请先选择角色。")?;
    if !listed.iter().any(|row|row["id"]==role_id){return Err("未安装这个角色。".into());}
    let role=roles.visual(role_id)?;
    let frame=role_reference::frame(&role)?;
    match name {
        "pets_get_role_reference"=>{
            let mut data=json!({"roleId":role_id,"name":role["displayName"],"frameWidth":frame.width,
                "frameHeight":frame.height,"format":"PNG","exported":false});
            if args["exportPng"]==true{
                if request_cancel.load(Ordering::Relaxed)||!valid_scope(app,auth,cancel){return Err("登录状态已变更。".into());}
                let window=app.get_webview_window("pet").ok_or("桌宠窗口不存在。")?;
                let path=if role_id=="chibi-glasses"{format!("assets/{}",frame.sheet)}else{format!("assets/roles/{role_id}/{}",frame.sheet)};
                let bytes=if roles::builtin(role_id).is_some(){app.asset_resolver().get(path).ok_or("素材不可用。")?.bytes}
                    else{roles.cache.sheet(role_id,&frame.sheet)?};
                let png=tauri::async_runtime::spawn_blocking(move||role_reference::png(&frame,&bytes)).await.map_err(|_|"导出失败。")??;
                if request_cancel.load(Ordering::Relaxed)||!valid_scope(app,auth,cancel){return Err("登录状态已变更。".into());}
                let (tx,rx)=tokio::sync::oneshot::channel();
                window.dialog().file().set_parent(&window).set_title("保存桌宠参考图").set_file_name("桌宠角色参考图.png")
                    .add_filter("PNG 图片",&["png"]).save_file(move |path|{let _=tx.send(path);});
                if let Ok(Some(path))=rx.await{
                    if request_cancel.load(Ordering::Relaxed)||!valid_scope(app,auth,cancel){return Err("操作已取消。".into());}
                    atomic(&path.into_path().map_err(|_|"只支持本机路径。")?,&png).map_err(|_|"无法保存参考图。")?;
                    data["exported"]=json!(true);
                }
            }
            Ok(data)
        },
        "pets_validate_action"|"pets_import_action"=>{
            let file=args["fileName"].as_str().ok_or("文件名无效。")?;
            let inbox=dir.join("inbox");check_dir(&inbox).map_err(|_|"收件箱权限不正确。")?;
            let (width,height)=(frame.width,frame.height);
            let (bytes,count)=tauri::async_runtime::spawn_blocking({
                let path=inbox.join(file);
                move||{
                    let bytes=safe_read(&path,role_cache::SHEET_LIMIT,false).map_err(|_|"无法读取收件箱中的动作。")?;
                    let count=crate::mcp_import::inspect_action(&bytes,width,height)?;
                    Ok::<_,String>((bytes,count))
                }
            }).await.map_err(|_|"图集校验失败。")??;
            let ms=args["frameMs"].as_u64().unwrap_or(90) as usize;
            if name=="pets_validate_action"{
                return Ok(json!({"valid":true,"roleId":role_id,"frameWidth":width,"frameHeight":height,
                    "frameCount":count,"frameMs":ms}));
            }
            let name=args["name"].as_str().ok_or("动作名称无效。")?.trim();
            if !allowed(){return Err("操作已取消。".into());}
            let assets=app.state::<action_assets::Actions>();
            let _pending=assets.pending.try_lock().map_err(|_|"请先结束当前动作操作。")?;
            if !crate::mcp_import::confirm(app,"导入本机动作",format!("将「{name}」加入「{}」的动作库？",
                role["displayName"].as_str().unwrap_or("桌宠")),format!("{count} 帧，每帧 {ms} 毫秒。只在当前账号的本机动作库可用，不会上传。")).await? {
                return Ok(json!({"imported":false}));
            }
            let nonce=random::<16>().map_err(|_|"无法生成动作编号。")?;
            let id=format!("{}-{}-{}-{}-{}",&nonce[..8],&nonce[8..12],&nonce[12..16],&nonce[16..20],&nonce[20..32]);
            if !allowed(){return Err("操作已取消。".into());}
            let action=assets.install_private(&auth.owner,role_id,&id,name,ms,width,height,count,bytes,allowed)?;
            if let Some(window)=app.get_webview_window("actions"){let _=window.emit("prototype-actions-changed",role_id);}
            Ok(json!({"imported":true,"action":action}))
        },
        _=>Err("不支持此功能。".into())
    }
}
async fn serve<S:AsyncRead+AsyncWrite+Unpin>(mut stream:S,app:AppHandle,auth:Auth,dir:PathBuf,token:String,cancel:Arc<AtomicBool>){
    let Ok(Ok(bytes))=timeout(Duration::from_secs(5),line(&mut stream)).await else{return;};
    let Ok(request)=serde_json::from_slice::<Value>(&bytes)else{return;};
    let Some(name)=request["name"].as_str()else{return;};
    if !request["token"].as_str().is_some_and(|val|constant_match(&token,val))||!valid_scope(&app,&auth,&cancel){return;}
    // A cancelled local client revokes this request before it can commit a file.
    let request_cancel=Arc::new(AtomicBool::new(false));
    let guard=request_cancel.clone();
    let request_dir=dir.clone();
    let call=Box::pin(async{
        let guard=guard.clone();
        if !valid_scope(&app,&auth,&cancel){return Err("操作已取消。".into());}
        tools(&app,&auth,&request_dir,&cancel,&guard,name,&request["args"]).await
    });
    let mut extra=[0;1];
    let abort=Box::pin(tokio::io::AsyncReadExt::read(&mut stream,&mut extra));
    let outcome=futures_util::future::select(call,abort).await;
    let value=match outcome{
        futures_util::future::Either::Left((response,pending))=>{drop(pending);response},
        futures_util::future::Either::Right((_,job))=>{request_cancel.store(true,Ordering::Relaxed);drop(job);return;}
    };
    if !valid_scope(&app,&auth,&cancel){return;}
    let data=match value{Ok(result)=>json!({"result":result}),Err(message)=>json!({"error":message})};
    let wire=format!("{data}\n");
    if wire.len()<=mcp_codec::LIMIT{let _=timeout(Duration::from_secs(2),stream.write_all(wire.as_bytes())).await;}
}
struct Active{
    auth:Auth,dir:PathBuf,token:String,address:PathBuf,cancel:Arc<AtomicBool>,job:tauri::async_runtime::JoinHandle<()>,
}
impl Drop for Active{
    fn drop(&mut self){
        self.cancel.store(true,Ordering::Relaxed);self.job.abort();
        if entry(&self.dir).is_ok_and(|record|record.token==self.token){let _=fs::remove_file(self.dir.join(ENTRY));}
        #[cfg(unix)]let _=fs::remove_file(&self.address);
        #[cfg(windows)]let _=&self.address;
    }
}
fn start(app:&AppHandle,auth:Auth)->io::Result<Active>{
    let dir=root()?;create_dir(&dir)?;create_dir(&dir.join("inbox"))?;
    let metadata=Entry{socket:random::<10>()?,token:random::<32>()?};
    let address=socket(&dir,&metadata.socket);
    #[cfg(unix)]
    let listener={
        use std::os::unix::fs::PermissionsExt;
        let socket=tokio::net::UnixListener::bind(&address)?;
        if let Err(err)=fs::set_permissions(&address,fs::Permissions::from_mode(0o600)){let _=fs::remove_file(&address);return Err(err);}
        socket
    };
    #[cfg(windows)]
    let first=tokio::net::windows::named_pipe::ServerOptions::new().reject_remote_clients(true).first_pipe_instance(true).create(&address)?;
    if let Err(err)=atomic(&dir.join(ENTRY),&serde_json::to_vec(&metadata).map_err(io::Error::other)?){
        #[cfg(unix)]let _=fs::remove_file(&address);
        return Err(err);
    }
    let cancel=Arc::new(AtomicBool::new(false));
    let (application,scope,service_dir,service_token,revoked)=(app.clone(),auth.clone(),dir.clone(),metadata.token.clone(),cancel.clone());
    #[cfg(windows)]let pipe_path=address.clone();
    let job=tauri::async_runtime::spawn(async move{
        let slots=Arc::new(Semaphore::new(8));
        #[cfg(windows)]let mut listener=first;
        loop{
            #[cfg(unix)]
            let stream=match listener.accept().await{Ok((stream,_))=>stream,Err(_)=>break};
            #[cfg(windows)]
            let stream={
                if listener.connect().await.is_err(){break;}
                let next=match tokio::net::windows::named_pipe::ServerOptions::new().reject_remote_clients(true).create(&pipe_path){
                    Ok(next)=>next,Err(_)=>break,
                };
                std::mem::replace(&mut listener,next)
            };
            let Ok(permit)=slots.clone().try_acquire_owned()else{continue;};
            let op=serve(stream,application.clone(),scope.clone(),service_dir.clone(),service_token.clone(),revoked.clone());
            tauri::async_runtime::spawn(async move{let _permit=permit;let _=timeout(Duration::from_secs(125),op).await;});
        }
    });
    Ok(Active{auth,dir,token:metadata.token,address,cancel,job})
}

pub struct Mcp{
    settings:Option<PathBuf>,active:Mutex<Option<Active>>,memory:Mutex<std::collections::BTreeMap<String,bool>>,
    error:AtomicBool,wake:Notify,register:AsyncMutex<()>,
}
impl Mcp{
    pub fn new(settings:Option<PathBuf>)->Self{Self{settings,active:Mutex::new(None),memory:Mutex::default(),
        error:AtomicBool::new(false),wake:Notify::new(),register:AsyncMutex::new(())}}
    fn file(&self,owner:&str)->Option<PathBuf>{
        let hash=Sha256::digest(owner).iter().map(|b|format!("{b:02x}")).collect::<String>();
        self.settings.as_ref().map(|root|root.join(format!("{hash}.json")))
    }
    fn enabled(&self,owner:&str)->bool{
        if let Some(value)=self.memory.lock().unwrap().get(owner){return *value;}
        self.file(owner).and_then(|path|safe_read(&path,64,true).ok()).and_then(|bytes|serde_json::from_slice::<bool>(&bytes).ok()).unwrap_or(false)
    }
    fn set(&self,owner:&str,value:bool)->io::Result<()>{
        if let Some(path)=self.file(owner){
            fs::create_dir_all(self.settings.as_ref().unwrap())?;
            // The platform app-data parent owns the ACL; on Unix ensure the new private leaf is not group-readable.
            #[cfg(unix)]{
                use std::os::unix::fs::PermissionsExt;
                let dir=self.settings.as_ref().unwrap();
                if !fs::symlink_metadata(dir)?.is_dir(){return Err(io::Error::other("invalid settings directory"));}
                fs::set_permissions(dir,fs::Permissions::from_mode(0o700))?;
            }
            check_dir(self.settings.as_ref().unwrap())?;
            atomic(&path,if value{b"true"}else{b"false"})?;
        }
        self.memory.lock().unwrap().insert(owner.into(),value);
        if !value{*self.active.lock().unwrap()=None;}
        self.wake.notify_one();Ok(())
    }
}
pub(crate) fn view(app:&AppHandle)->Value{
    let store=app.state::<Mcp>();
    let auth=current(app);
    let enabled=auth.as_ref().is_some_and(|acc|store.enabled(&acc.owner));
    let ready=store.active.lock().unwrap().as_ref().is_some_and(|op|
        Some(&op.auth)==auth.as_ref()&&entry(&op.dir).is_ok_and(|record|record.token==op.token));
    let status=if !enabled{"off"}else if ready{"ready"}else if store.error.load(Ordering::Relaxed){"error"}else{"starting"};
    json!({"enabled":enabled,"status":status,"name":NAME,"shell":if cfg!(windows){"PowerShell"}else{"终端"}})
}
pub async fn watch(app:AppHandle){
    use futures_util::future::select;
    let mut session=app.state::<Accounts>().session_changes();
    let store=app.state::<Mcp>();let mut previous=Value::Null;let mut attempted=None;
    loop{
        let auth=current(&app).filter(|acc|store.enabled(&acc.owner));
        {
            let mut active=store.active.lock().unwrap();
            if auth.as_ref()!=active.as_ref().map(|op|&op.auth){*active=None;}
            if auth!=attempted || (auth.is_some()&&active.is_none()&&!store.error.load(Ordering::Relaxed)){
                attempted=auth.clone();
                store.error.store(false,Ordering::Relaxed);
                if let Some(subject)=auth{
                    match start(&app,subject){Ok(ready)=>*active=Some(ready),Err(_)=>store.error.store(true,Ordering::Relaxed)}
                }
            }
        }
        let wake=select(Box::pin(store.wake.notified()),Box::pin(session.changed()));
        if let Some(window)=app.get_webview_window("mcp-settings"){
            let status=view(&app);
            if status!=previous{let _=window.emit("prototype-mcp-state",&status);previous=status;}
            // Detect out-of-band endpoint or file changes only while the panel is open.
            let _=timeout(Duration::from_secs(5),wake).await;
        }else{
            previous=Value::Null;
            let _=wake.await;
        }
    }
}
pub fn clear(app:&AppHandle){
    let store=app.state::<Mcp>();
    *store.active.lock().unwrap()=None;
    if let Some(window)=app.get_webview_window("mcp-settings"){let _=window.close();}
    store.wake.notify_one();
}
pub fn open(app:&AppHandle)->tauri::Result<()>{
    if current(app).is_none(){return crate::account_windows::open_account(app,None);}
    if let Some(window)=app.get_webview_window("mcp-settings"){return crate::placement::show(app,&window);}
    let window=crate::placement::build_business_window(WebviewWindowBuilder::new(app,"mcp-settings",WebviewUrl::App("ui/mcp-settings.html".into()))
        .title("本机 MCP · 醒酒器桌宠").inner_size(398.,350.).decorations(false).transparent(true).visible(false).focused(false).shadow(false).resizable(false)
        .skip_taskbar(true).on_navigation(|url|matches!((url.scheme(),url.host_str()),
            ("tauri",Some("localhost"))|("http"|"https",Some("tauri.localhost")))&&
            url.port().is_none()&&url.username().is_empty()&&url.password().is_none()&&url.path()=="/ui/mcp-settings.html"), "mcp-settings")?;
    let result=crate::placement::show(app,&window);
    app.state::<Mcp>().wake.notify_one();
    result
}
fn config_command(path:&Path)->String{
    let path=path.to_string_lossy();
    let quoted=if cfg!(windows){format!("'{}'",path.replace(char::from(39),"''"))}else{format!("'{}'",path.replace(char::from(39),"'\\''"))};
    format!("codex mcp add {NAME} -- {quoted} {ENDPOINT_FLAG}")
}
async fn cli_output(cli:&Path,args:&[&str])->Option<String>{
    let mut call=tokio::process::Command::new(cli);
    call.args(args).env_remove("NODE_OPTIONS").env_remove("NODE_PATH").env_remove("ELECTRON_RUN_AS_NODE")
        .stdin(std::process::Stdio::null()).stderr(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).kill_on_drop(true);
    #[cfg(windows)]call.creation_flags(0x08000000);
    let mut process=call.spawn().ok()?;
    let stdout=process.stdout.take()?;
    let mut output=Vec::new();
    tokio::io::AsyncReadExt::read_to_end(&mut tokio::io::AsyncReadExt::take(stdout,128*1024+1),&mut output).await.ok()?;
    if output.len()>128*1024||!process.wait().await.ok()?.success(){return None;}
    String::from_utf8(output).ok()
}
fn codex_cli()->Option<PathBuf>{
    #[cfg(unix)]let paths={
        let mut paths=vec![PathBuf::from("/Applications/Codex.app/Contents/Resources/codex"),
            PathBuf::from("/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex"),
            PathBuf::from("/opt/homebrew/bin/codex"),PathBuf::from("/usr/local/bin/codex")];
        if let Some(home)=std::env::var_os("HOME").map(PathBuf::from){paths.push(home.join("Applications/Codex.app/Contents/Resources/codex"));paths.push(home.join(".local/bin/codex"));}
        paths
    };
    #[cfg(windows)]let paths=std::env::var_os("LOCALAPPDATA").map(PathBuf::from).into_iter().flat_map(|p|
        [p.join("Programs/Codex/resources/codex.exe"),p.join("Programs/OpenAI/Codex/resources/codex.exe")]).collect::<Vec<_>>();
    paths.into_iter().find(|path|path.is_absolute()&&fs::metadata(path).is_ok_and(|metadata|metadata.is_file()))
}
fn existing(text:&str,exe:&Path)->Option<Option<bool>>{
    let data=serde_json::from_str::<Vec<Value>>(text).ok()?;
    if data.iter().any(|item|!item["name"].is_string()){return None;}
    let mut matches=data.iter().filter(|item|item["name"]==NAME);
    let Some(entry)=matches.next()else{return Some(None);};
    if matches.next().is_some(){return None;}
    let item=&entry["transport"];
    let equal=if cfg!(windows){item["command"].as_str().is_some_and(|p|p.eq_ignore_ascii_case(&exe.to_string_lossy()))}
        else{item["command"].as_str().is_some_and(|p|Path::new(p)==exe)};
    Some(Some(entry["enabled"]==true&&item["type"]=="stdio"&&equal&&item["args"]==json!([ENDPOINT_FLAG])))
}
async fn connect(exe:&Path,app:&AppHandle,subject:&Auth)->&'static str{
    let Some(cli)=codex_cli()else{return "codex-not-found";};
    let Some(text)=timeout(Duration::from_secs(8),cli_output(&cli,&["mcp","list","--json"])).await.ok().flatten()else{return "failed";};
    match existing(&text,exe){Some(Some(true))=>return "already-configured",Some(Some(false))=>return "conflict",
        None=>return "failed",Some(None)=>{}}
    if current(app).as_ref()!=Some(subject)||view(app)["status"]!="ready"{return "failed";}
    let Some(path)=exe.to_str()else{return "failed";};
    let _=timeout(Duration::from_secs(8),cli_output(&cli,&["mcp","add",NAME,"--",path,ENDPOINT_FLAG])).await;
    match timeout(Duration::from_secs(8),cli_output(&cli,&["mcp","list","--json"])).await.ok().flatten().and_then(|t|existing(&t,exe)){
        Some(Some(true))=>"registered",Some(Some(false))=>"conflict",_=>"failed",
    }
}
#[tauri::command]
pub async fn mcp_control(window:WebviewWindow,action:String,enabled:Option<bool>)->Result<Value,String>{
    if window.label()!="mcp-settings"{return Err("请从本机 MCP 设置操作。".into());}
    let app=window.app_handle();let subject=current(app).ok_or("请先登录。")?;
    let store=window.state::<Mcp>();
    match action.as_str(){
        "get"=>Ok(view(app)),
        "set"=>{store.set(&subject.owner,enabled.ok_or("开关无效。")?).map_err(|_|"无法保存设置。")?;Ok(view(app))},
        "close"=>{let _=window.close();Ok(Value::Null)},
        "command"|"connect"=>{
            if view(app)["status"]!="ready"{return Err("请先开启 MCP。".into());}
            let exe=std::env::current_exe().map_err(|_|"找不到桌宠路径。")?;
            if action=="command"{return Ok(json!(config_command(&exe)));}
            let _busy=store.register.try_lock().map_err(|_|"正在接入 Codex。")?;
            Ok(json!(connect(&exe,app,&subject).await))
        },
        _=>Err("无效 MCP 操作。".into())
    }
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn matches_exact_experimental_config_without_overwriting_existing(){
        let exe=Path::new("/Applications/Desk Pet.app/Contents/MacOS/pet");
        let exact=json!([{"name":NAME,"enabled":true,"transport":{"type":"stdio","command":exe,"args":[ENDPOINT_FLAG]}}]);
        assert_eq!(existing(&exact.to_string(),exe),Some(Some(true)));
        assert_eq!(existing(&exact.to_string(),Path::new("/other")),Some(Some(false)));
        assert_eq!(existing("[]",exe),Some(None));assert_eq!(existing("{}",exe),None);
        assert!(config_command(exe).contains("'"));
        assert!(config_command(exe).starts_with("codex mcp add giovan-pets -- "));
        let electron=json!([{"name":"giovan-pets","enabled":true,"transport":{"type":"stdio","command":"/old/electron","args":["pets-mcp.js"]}}]);
        assert_eq!(existing(&electron.to_string(),exe),Some(Some(false)));
        let previous=json!([{"name":"giovan-pets-tauri","enabled":true,"transport":{"type":"stdio","command":exe,"args":[ENDPOINT_FLAG]}}]);
        assert_eq!(existing(&previous.to_string(),exe),Some(None));
    }
    #[cfg(unix)]
    #[test]
    fn bounded_socket_fixture_and_secret_file_mode(){
        let home=tempfile::tempdir_in("/tmp").unwrap();let private=home.path().join("sub");create_dir(&private).unwrap();
        let data=Entry{socket:"a".repeat(20),token:"b".repeat(64)};
        atomic(&private.join(ENTRY),&serde_json::to_vec(&data).unwrap()).unwrap();
        assert_eq!(entry(&private).unwrap().token,data.token);
        tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(async{
            let listener=tokio::net::UnixListener::bind(socket(&private,&data.socket)).unwrap();
            let worker=tokio::spawn(async move{
                let (mut stream,_)=listener.accept().await.unwrap();
                let raw=line(&mut stream).await.unwrap();
                let request:Value=serde_json::from_slice(&raw).unwrap();
                assert!(constant_match(&data.token,request["token"].as_str().unwrap()));
                assert_eq!(request["name"],"pets_list_roles");
                stream.write_all(b"{\"result\":{\"roles\":[]}}\n").await.unwrap();
            });
            assert_eq!(desktop_call(&private,"pets_list_roles",&json!({})).await.unwrap()["roles"],json!([]));
            worker.await.unwrap();
        });
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(private.join(ENTRY),fs::Permissions::from_mode(0o644)).unwrap();
        assert!(entry(&private).is_err());
    }
}
