// The official release catalog switched from Electron to Tauri at 0.2.13.
use base64::{engine::general_purpose::STANDARD,Engine};
use reqwest::{Client,Url};
use serde_json::{json,Value};
use sha2::{Digest,Sha512};
use std::{fs,io::{Read,Write},path::{Path,PathBuf},sync::{Arc,Mutex,atomic::{AtomicBool,AtomicU64,Ordering}},time::Duration};
use tauri::{AppHandle,Emitter,Manager,WebviewUrl,WebviewWindow,WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_updater::UpdaterExt;
use tokio::sync::{Mutex as AsyncMutex,Notify,oneshot};
const MAX_MANIFEST:usize=128*1024;
const MAX_INSTALLER:u64=250*1024*1024;
const CHANNEL:&str="tauri-prototype";

#[derive(Clone,Debug)]
struct Release{version:String,file:String,digest:[u8;64],size:u64,notes:String}
pub(crate) fn version(value:&str)->Option<[u32;3]>{
    let mut parts=value.split('.');
    let mut answer=[0;3];
    for part in &mut answer{
        let token=parts.next()?;
        if token.len()>6||token.is_empty()||!token.bytes().all(|b|b.is_ascii_digit())||
            (token.len()>1&&token.starts_with('0')){return None;}
        *part=token.parse().ok()?;
    }
    parts.next().is_none().then_some(answer)
}
fn system()->(&'static str,&'static str,&'static str){
    let os=if cfg!(windows){"windows"}else{"macos"};
    let arch=if cfg!(target_arch="aarch64"){"arm64"}else{"x64"};
    (os,arch,if cfg!(windows){"exe"}else{"dmg"})
}
fn manifest(data:&Value,os:&str,arch:&str,ext:&str)->Result<Release,String>{
    let bad=||"桌宠更新清单无效，未下载。".to_owned();
    if data["channel"]!=CHANNEL||data["platform"]!=os||data["arch"]!=arch{return Err(bad());}
    let v=data["version"].as_str().filter(|v|version(v).is_some()).ok_or_else(bad)?;
    let file=format!("Pets-Tauri-{v}-{os}-{arch}.{ext}");
    let entries=data["files"].as_array().filter(|files|files.len()==1).ok_or_else(bad)?;
    let first=&entries[0];
    if data["path"]!=file||first["url"]!=file||!data["packages"].is_null(){return Err(bad());}
    let sha=data["sha512"].as_str().filter(|v|v.len()==88&&first["sha512"]==**v).ok_or_else(bad)?;
    let digest=STANDARD.decode(sha).map_err(|_|bad())?;
    if STANDARD.encode(&digest)!=sha{return Err(bad());}
    let digest=digest.try_into().map_err(|_|bad())?;
    let size=first["size"].as_u64().filter(|n|(1..=MAX_INSTALLER).contains(n)).ok_or_else(bad)?;
    let notes=data["releaseNotes"].as_str().unwrap_or_default().chars().take(600).collect();
    Ok(Release{version:v.into(),file,digest,size,notes})
}
fn base(text:&str,fixture:bool)->Option<Url>{
    let url=Url::parse(text).ok()?;
    if !url.path().ends_with("/tauri-prototype/")||url.host_str().is_none()||
        !url.username().is_empty()||url.password().is_some()||url.query().is_some()||url.fragment().is_some(){return None;}
    (url.scheme()=="https"||fixture&&url.scheme()=="http"&&matches!(url.host_str(),Some("127.0.0.1"|"[::1]"))).then_some(url)
}
fn client()->Result<Client,String>{
    Client::builder().redirect(reqwest::redirect::Policy::none()).connect_timeout(Duration::from_secs(8))
        .build().map_err(|_|"无法初始化更新请求。".into())
}
const OFFICIAL_ROOT:&str="https://serve.giovan.cn/updates/pets/";
const FIRST_TAURI:[u32;3]=[0,2,13];

enum Feed {
    Official { owner:String, token:String },
    Independent(Url),
}
impl Feed {
    fn request(&self, client:&Client, method:reqwest::Method, file:&str, timeout:Duration)->Result<reqwest::RequestBuilder,String>{
        let (os,arch,_)=system();
        let path=format!("{os}/{arch}/{file}");
        let request=match self {
            Self::Official{token,..}=>client.request(method,format!("{OFFICIAL_ROOT}{path}"))
                .bearer_auth(token).header("x-request-timestamp",chrono::Utc::now().timestamp_millis().to_string()),
            Self::Independent(base)=>client.request(method,base.join(&path).map_err(|_|"更新地址无效。")?),
        };
        Ok(request.timeout(timeout).header("accept-encoding","identity").header("cache-control","no-store"))
    }

    fn current_account(&self, app:&AppHandle)->bool {
        match self {
            Self::Independent(_)=>true,
            Self::Official{owner,token}=>app.state::<crate::accounts::Accounts>().role_token(owner).as_deref()==Some(token.as_str()),
        }
    }
}
const MAX_RELEASE_NOTES:usize=4000;
fn official_notes(mut lines:std::str::Lines<'_>)->String{
    // Notes are display-only. Permit the plain, quoted and indented styles emitted by
    // the version admin, without interpreting YAML tags or applying them to installer fields.
    let Some(raw)=lines.find_map(|line|line.strip_prefix("releaseNotes:"))else{return String::new();};
    let raw=raw.trim();
    let text=if raw=="|"||raw=="|-"||raw=="|+"||raw==">"||raw==">-"||raw==">+"{
        let indent=lines.clone().find(|line|!line.trim().is_empty()).map(|line|line.bytes().take_while(|&b|b==b' ').count()).unwrap_or(0);
        if indent==0{return String::new();}
        let mut text=String::new();
        for line in lines{
            let trimmed=if line.is_empty(){""}else{
                let Some(line)=line.get(indent..).filter(|_|line.as_bytes()[..indent].iter().all(|&b|b==b' '))else{break;};
                line
            };
            if !text.is_empty(){text.push('\n');}
            text.push_str(trimmed);
        }
        text
    }else if raw.starts_with('"'){
        serde_json::from_str::<String>(raw).unwrap_or_default()
    }else if let Some(quoted)=raw.strip_prefix('\'').and_then(|t|t.strip_suffix('\'')){
        quoted.replace("''","'")
    }else if matches!(raw,"null"|"~")||raw.starts_with(['!','&','*','{','[']){
        String::new()
    }else{
        raw.to_owned()
    };
    text.trim().chars().take(MAX_RELEASE_NOTES).collect()
}
// Accept the server-generated scalar layout only. No YAML tags, links, or arbitrary installer paths.
fn official_manifest(bytes:&[u8],os:&str,arch:&str)->Result<Option<Release>,String>{
    fn field<'a>(lines:&mut std::str::Lines<'a>,prefix:&str)->Option<&'a str>{
        let value=lines.next()?.strip_prefix(prefix)?;
        (!value.is_empty() && value.trim()==value).then_some(value)
    }
    fn parse(bytes:&[u8],os:&str,arch:&str)->Option<Option<Release>>{
        let mut lines=std::str::from_utf8(bytes).ok()?.lines();
        let v=field(&mut lines,"version: ")?;
        if version(v)?<FIRST_TAURI{return Some(None);}
        let suffix=match (os,arch){("windows","x64")=>"x64.exe",("macos","arm64")=>"arm64.dmg",_=>return None};
        let file=format!("Pets-Setup-{v}-{suffix}");
        if lines.next()? != "files:" || field(&mut lines,"  - url: ")?!=file{return None;}
        let sha=field(&mut lines,"    sha512: ")?;
        let size=field(&mut lines,"    size: ")?.parse::<u64>().ok().filter(|n|(1..=MAX_INSTALLER).contains(n))?;
        if field(&mut lines,"path: ")?!=file || field(&mut lines,"sha512: ")?!=sha{return None;}
        let decoded=STANDARD.decode(sha).ok()?;
        if STANDARD.encode(&decoded)!=sha{return None;}
        let digest=decoded.try_into().ok()?;
        let notes=official_notes(lines);
        Some(Some(Release{version:v.into(),file,digest,size,notes}))
    }
    parse(bytes,os,arch).ok_or_else(||"更新清单格式无效。".into())
}
fn cloud_url(raw:&str,release:&Release)->Option<Url>{
    let url=Url::parse(raw).ok()?;
    let (os,arch,_)=system();
    let hex=release.digest.iter().map(|n|format!("{n:02x}")).collect::<String>();
    let path=format!("/pets/{os}/{arch}/{hex}/{}",release.file);
    if raw.len()>800||url.origin().ascii_serialization()!="https://pets-updates.giovan.cn"
        ||!url.username().is_empty()||url.password().is_some()||url.fragment().is_some()||url.path()!=path{return None;}
    let (expiry,signed)=url.query()?.strip_prefix("e=")?.split_once("&token=")?;
    let (access,signature)=signed.split_once(':')?;
    let safe=|s:&str|s.bytes().all(|b|b.is_ascii_alphanumeric()||b==b'_'||b==b'-');
    if !(9..=12).contains(&expiry.len())||!expiry.bytes().all(|b|b.is_ascii_digit())||
        !(12..=128).contains(&access.len())||!safe(access)||
        !signature.strip_suffix('=').is_some_and(|s|s.len()==27&&safe(s)){return None;}
    Some(url)
}
const GITHUB_RELEASES:&str="https://github.com/giovan110109-blip/pets-releases/releases/download/";
const GITHUB_ASSETS:&str="https://release-assets.githubusercontent.com";
fn github_release_url(raw:&str,release:&Release)->Option<Url>{
    let expected=format!("{GITHUB_RELEASES}v{}/{}",release.version,release.file);
    (raw==expected).then(||Url::parse(raw).ok()).flatten()
}
fn github_asset_redirect(raw:&str)->Option<Url>{
    if raw.len()>8192{return None;}
    let url=Url::parse(raw).ok()?;
    (url.origin().ascii_serialization()==GITHUB_ASSETS&&url.username().is_empty()
        &&url.password().is_none()&&url.fragment().is_none()).then_some(url)
}
async fn github_installer(client:&Client,url:Url)->Result<reqwest::Response,String>{
    let unavailable=||"暂时无法从 GitHub 下载安装包，请检查网络后重试。".to_string();
    let request=|url|client.get(url).header("accept-encoding","identity").timeout(Duration::from_secs(600));
    let first=request(url).send().await.map_err(|_|unavailable())?;
    if first.status()==reqwest::StatusCode::OK{return Ok(first);}
    if !matches!(first.status().as_u16(),301|302|303|307|308){return Err(unavailable());}
    let target=first.headers().get(reqwest::header::LOCATION).and_then(|s|s.to_str().ok())
        .and_then(github_asset_redirect).ok_or_else(unavailable)?;
    let response=request(target).send().await.map_err(|_|unavailable())?;
    if response.status()!=reqwest::StatusCode::OK{return Err(unavailable());}
    Ok(response)
}
fn auth_error(status:reqwest::StatusCode)->bool{matches!(status.as_u16(),401|403)}
const SIGN_IN:&str="请先登录有桌宠权限的账号，再检查更新。";
async fn check_feed(client:&Client,feed:&Feed)->Result<Option<Release>,String>{
    let (os,arch,ext)=system();
    let file=match feed {Feed::Official{..}=>"latest.yml",Feed::Independent(_)=>"latest.json"};
    let response=feed.request(client,reqwest::Method::GET,file,Duration::from_secs(20))?
        .send().await.map_err(|_|"无法连接桌宠更新服务。")?;
    if auth_error(response.status()){return Err(SIGN_IN.into());}
    if response.status()==reqwest::StatusCode::NOT_FOUND && matches!(feed,Feed::Independent(_)){return Ok(None);}
    if response.status()!=reqwest::StatusCode::OK{return Err(format!("更新服务返回 HTTP {}。",response.status().as_u16()));}
    let bytes=crate::accounts::bounded(response,MAX_MANIFEST).await.map_err(|e|e.message)?;
    let release=match feed {
        Feed::Official{..}=>official_manifest(&bytes,os,arch)?,
        Feed::Independent(_)=>{
            let data=serde_json::from_slice(&bytes).map_err(|_|"更新清单格式无效。")?;
            Some(manifest(&data,os,arch,ext)?)
        }
    };
    Ok(release.filter(|r|version(&r.version)>version(env!("CARGO_PKG_VERSION"))))
}
async fn open_installer(client:&Client,feed:&Feed,release:&Release)->Result<reqwest::Response,String>{
    if matches!(feed,Feed::Official{..}){
        let head=feed.request(client,reqwest::Method::HEAD,&release.file,Duration::from_secs(8))?
            .header("X-Pets-Download","qiniu").send().await;
        if let Ok(head)=head {
            if auth_error(head.status()){return Err(SIGN_IN.into());}
            if let Some(raw)=head.headers().get("X-Pets-GitHub-Url").filter(|_|head.status().is_success()){
                let url=raw.to_str().ok().and_then(|raw|github_release_url(raw,release))
                    .ok_or_else(||"GitHub 发布链接和更新清单不一致。".to_string())?;
                // 登录凭据只用于官方服务认证，不跟随附件请求。
                return github_installer(client,url).await;
            }
            let url=head.status().is_success().then(||head.headers().get("X-Pets-Download-Url")?.to_str().ok())
                .flatten().and_then(|raw|cloud_url(raw,release));
            if let Some(url)=url{
                // Signed URLs are independently scoped. The login token stays on the official origin.
                if let Ok(response)=client.get(url).header("accept-encoding","identity").timeout(Duration::from_secs(600)).send().await{
                    if response.status()==reqwest::StatusCode::OK{return Ok(response);}
                }
            }
        }
    }
    let response=feed.request(client,reqwest::Method::GET,&release.file,Duration::from_secs(600))?
        .send().await.map_err(|_|"无法连接安装包下载服务。")?;
    if auth_error(response.status()){return Err(SIGN_IN.into());}
    Ok(response)
}
async fn mark_quarantine(path:&Path)->Result<(),String>{
    #[cfg(target_os="macos")]{
        let stamp=chrono::Utc::now().timestamp();
        let code=tokio::process::Command::new("/usr/bin/xattr")
            .args(["-w","com.apple.quarantine",&format!("0081;{stamp:x};GiovanPetsTauri;")]).arg(path)
            .kill_on_drop(true).status().await.map_err(|_|"无法设置下载文件的系统安全标记。")?;
        if !code.success(){return Err("无法设置下载文件的系统安全标记。".into());}
    }
    #[cfg(windows)]{
        let mut zone=path.as_os_str().to_os_string();zone.push(":Zone.Identifier");
        fs::write(zone,b"[ZoneTransfer]\r\nZoneId=3\r\n").map_err(|_|"无法设置下载文件的系统安全标记。")?;
    }
    Ok(())
}
async fn download(client:&Client,feed:&Feed,release:&Release,root:&Path,mark:bool,
    mut progress:impl FnMut(u64))->Result<PathBuf,String>{
    let mut response=open_installer(client,feed,release).await?;
    if response.status()!=reqwest::StatusCode::OK || response.content_length().is_some_and(|n|n!=release.size){
        return Err("安装包响应与更新清单不一致。".into());
    }
    fs::create_dir_all(root).map_err(|_|"无法建立安装包下载目录。")?;
    if !fs::symlink_metadata(root).is_ok_and(|m|m.is_dir()){return Err("安装包下载目录无效。".into());}
    let folder=tempfile::Builder::new().prefix(&format!("{}-",release.version)).tempdir_in(root).map_err(|_|"无法创建下载文件。")?;
    let temp=folder.path().join("download.part");
    let mut output=fs::OpenOptions::new().write(true).create_new(true).open(&temp).map_err(|_|"无法写入安装包。")?;
    let mut digest=Sha512::new();let mut count=0;let mut last=None;
    while let Some(bytes)=response.chunk().await.map_err(|_|"下载中断，未保存安装包。")?{
        count+=bytes.len() as u64;
        if count>release.size{return Err("安装包大小超过清单。".into());}
        output.write_all(&bytes).map_err(|_|"无法写入安装包。")?;
        digest.update(&bytes);
        let percent=(count*100/release.size).min(99);
        if last!=Some(percent){progress(percent);last=Some(percent);}
    }
    if count!=release.size||digest.finalize()[..]!=release.digest[..]{return Err("安装包完整性校验失败，未保存。".into());}
    output.sync_all().map_err(|_|"无法保存安装包。")?;
    drop(output);
    if mark{mark_quarantine(&temp).await?;}
    let final_path=folder.path().join(&release.file);
    fs::rename(temp,&final_path).map_err(|_|"未能保存安装包。")?;
    let _=folder.keep();
    Ok(final_path)
}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub(crate) enum MenuState {
    #[default]
    Idle,
    Checking,
    AwaitingConfirmation,
    Downloading(u64),
    Verifying,
    Finished,
    Ready,
    Installing,
    Failed,
}
impl MenuState {
    pub(crate) fn presentation(self) -> (String, bool) {
        let text = match self {
            Self::Idle => "检查更新…",
            Self::Checking => "检查中…",
            Self::AwaitingConfirmation => "待确认",
            Self::Downloading(percent) => return (format!("下载中 · {percent}%"), true),
            Self::Ready => signed_install_label(cfg!(windows)),
            Self::Verifying => "校验中…",
            Self::Finished => "下载完成",
            Self::Installing => "安装中…",
            Self::Failed => "下载失败",
        };
        (text.into(), self != Self::Installing)
    }
}

struct Pending{
    owner:String, release:Release, update:tauri_plugin_updater::Update, path:PathBuf,
}
struct Prompt{id:u64,view:Value,choice:oneshot::Sender<bool>}

fn confirm_signed_prompt(prompt:&mut Option<Prompt>)->bool{
    if !prompt.as_ref().is_some_and(|p|p.view["type"]=="signed-ready"){return false;}
    prompt.take().is_some_and(|p|p.choice.send(true).is_ok())
}
#[derive(Default)]
pub struct Update{
    task:AsyncMutex<()>,foreground:AtomicBool,account_changed:Notify,pending:Mutex<Option<Arc<Pending>>>,menu:Mutex<MenuState>,prompt:Mutex<Option<Prompt>>,last:Mutex<Option<PathBuf>>,serial:AtomicU64,
}
fn contents(kind:&str,title:&str,message:&str,detail:&str,summary:&str,button:&str)->Value{
    json!({"type":kind,"title":title,"message":message,"detail":detail,"notes":summary,"confirmLabel":button})
}
fn set(app:&AppHandle,view:Value)->(u64,oneshot::Receiver<bool>){
    let state=app.state::<Update>();
    let (sender,receiver)=oneshot::channel();
    let id=state.serial.fetch_add(1,Ordering::Relaxed)+1;
    *state.prompt.lock().unwrap()=Some(Prompt{id,view,choice:sender});
    (id,receiver)
}
fn payload(app:&AppHandle)->Value{
    app.state::<Update>().prompt.lock().unwrap().as_ref().map(|p|json!({"id":p.id,"prompt":p.view})).unwrap_or(Value::Null)
}
fn present_window(app:&AppHandle,window:&WebviewWindow,focus:bool)->tauri::Result<()>{
    if focus{return crate::placement::show(app,window);}
    if !window.is_minimized().unwrap_or(false){
        if !window.is_maximized().unwrap_or(false)&&!window.is_fullscreen().unwrap_or(false){
            crate::desktop_appearance::restore_popup(window);
            let _=crate::placement::position(app,window);
        }
        window.show()?;
    }
    Ok(())
}
fn window(app:&AppHandle,focus:bool)->tauri::Result<WebviewWindow>{
    if let Some(window)=app.get_webview_window("update-prompt"){present_window(app,&window,focus)?;return Ok(window);}
    let window=crate::placement::build_business_window(WebviewWindowBuilder::new(app,"update-prompt",WebviewUrl::App("ui/update-prompt.html".into()))
        .title("醒酒器 · 桌宠更新").inner_size(382.,326.).visible(false).focused(false).decorations(false).transparent(true).shadow(false).resizable(false)
        .on_navigation(|url|matches!((url.scheme(),url.host_str()),
            ("tauri",Some("localhost"))|("http"|"https",Some("tauri.localhost")))&&
            url.port().is_none()&&url.username().is_empty()&&url.password().is_none()&&url.path()=="/ui/update-prompt.html"), "update-prompt")?;
    let handle=app.clone();
    window.on_window_event(move|event|{
        match event {
            tauri::WindowEvent::CloseRequested{api,..}=>{
                api.prevent_close();
                if let Some(window)=handle.get_webview_window("update-prompt"){let _=window.hide();}
                if !matches!(menu_state(&handle),MenuState::Downloading(_)|MenuState::Verifying|MenuState::Installing){
                    if let Some(p)=handle.state::<Update>().prompt.lock().unwrap().take(){let _=p.choice.send(false);}
                }
            }
            tauri::WindowEvent::Destroyed=>{
                let _=handle.state::<Update>().prompt.lock().unwrap().take();
            }
            _=>{}
        }
    });
    present_window(app,&window,focus)?;
    Ok(window)
}
fn show(app:&AppHandle,prompt:Value)->(u64,oneshot::Receiver<bool>){
    present(app,prompt,Some(true))
}
fn present(app:&AppHandle,prompt:Value,visible:Option<bool>)->(u64,oneshot::Receiver<bool>){
    let result=set(app,prompt);
    if let Some(focus)=visible {
        if let Ok(window)=window(app,focus){let _=window.emit("prototype-update-prompt",payload(app));}
        else{let _=app.state::<Update>().prompt.lock().unwrap().take();}
    }
    result
}
fn foreground(app:&AppHandle)->bool{
    app.state::<Update>().foreground.load(Ordering::Relaxed)
}
fn show_during_check(app:&AppHandle,view:Value)->(u64,oneshot::Receiver<bool>){
    present(app,view,foreground(app).then_some(true))
}
fn close(app:&AppHandle){
    if let Some(window)=app.get_webview_window("update-prompt"){let _=window.hide();}
    let _=app.state::<Update>().prompt.lock().unwrap().take();
}
#[tauri::command]
pub fn update_reply(window:WebviewWindow,id:Option<u64>,choice:Option<bool>,background:Option<bool>,reveal_file:Option<bool>)->Value{
    if window.label()!="update-prompt"{return Value::Null;}
    if reveal_file==Some(true){
        let mode=menu_state(window.app_handle());
        let active=window.state::<Update>().prompt.lock().unwrap().as_ref()
            .is_some_and(|prompt|Some(prompt.id)==id&&match prompt.view["type"].as_str(){
                Some("ready")=>mode==MenuState::Finished&&prompt.view["installerAvailable"]==true,
                Some("fallback")=>mode==MenuState::AwaitingConfirmation&&prompt.view["installerAvailable"]==true,
                _=>false
            });
        if choice.is_none()&&background.is_none()&&active{
            reveal(window.app_handle());
        }
        return Value::Null;
    }
    if background==Some(true){
        let active=window.state::<Update>().prompt.lock().unwrap().as_ref()
            .is_some_and(|prompt|Some(prompt.id)==id&&prompt.view["type"]=="progress");
        if choice.is_none()&&active&&matches!(menu_state(window.app_handle()),MenuState::Downloading(_)){let _=window.hide();}
        return Value::Null;
    }
    if let (Some(id),Some(choice))=(id,choice){
        let state=window.state::<Update>();let mut prompt=state.prompt.lock().unwrap();
        if prompt.as_ref().is_some_and(|p|p.id==id){
            if let Some(p)=prompt.take(){let _=p.choice.send(choice);}
            if matches!(menu_state(window.app_handle()),MenuState::Verifying){let _=window.hide();}
        }
        return Value::Null;
    }
    if id.is_none()&&choice.is_none(){return payload(window.app_handle());}
    Value::Null
}
fn update_root(app:&AppHandle)->tauri::Result<PathBuf>{
    app.path().download_dir().map(|path|path.join("醒酒器桌宠更新"))
}
fn revealable(path:&Path,root:&Path)->bool{
    let Some(folder)=path.parent()else{return false;};
    folder.parent()==Some(root)
        &&fs::symlink_metadata(folder).is_ok_and(|m|m.is_dir())
        &&fs::symlink_metadata(path).is_ok_and(|m|m.is_file())
        &&matches!(path.extension().and_then(|ext|ext.to_str()),Some("dmg"|"exe"))
}
fn reveal(app:&AppHandle){
    let ok=update_root(app).ok().is_some_and(|root|{
        if fs::create_dir_all(&root).is_err()||!fs::symlink_metadata(&root).is_ok_and(|m|m.is_dir()){return false;}
        let last=app.state::<Update>().last.lock().unwrap().clone();
        if let Some(file)=last.filter(|path|revealable(path,&root)){
            if app.opener().reveal_item_in_dir(file).is_ok(){return true;}
        }
        // The directory is stable across restarts, including when the Windows installer ran and failed outside the app.
        tauri_plugin_opener::open_path(root,None::<&str>).is_ok()
    });
    if !ok{crate::mcp_import::toast(app,"无法打开更新下载文件夹。","warning");}
}
fn verify_local_installer(path:&Path,root:&Path,release:&Release,extension:&str)->Result<(),String>{
    let invalid=||"安装包已移动或内容有变化，请重新下载。".to_owned();
    let folder=path.parent().ok_or_else(invalid)?;
    if !root.is_absolute() || folder.parent()!=Some(root)
        || path.file_name().and_then(|name|name.to_str())!=Some(release.file.as_str())
        || path.extension().and_then(|ext|ext.to_str())!=Some(extension)
        || [root,folder].iter().any(|&dir|!fs::symlink_metadata(dir).is_ok_and(|meta|meta.is_dir()))
        || !fs::symlink_metadata(path).is_ok_and(|meta|meta.is_file()&&meta.len()==release.size) {
        return Err(invalid());
    }
    let mut file=fs::File::open(path).map_err(|_|invalid())?.take(release.size+1);
    let mut digest=Sha512::new();
    let mut buf=[0u8;65536];
    let mut count=0u64;
    loop{
        let n=file.read(&mut buf).map_err(|_|invalid())?;
        if n==0{break;}
        count+=n as u64;
        digest.update(&buf[..n]);
    }
    if count!=release.size||digest.finalize()[..]!=release.digest[..]{return Err(invalid());}
    Ok(())
}

fn ready_prompt(os:&str,notice:&str)->Value{
    let (button,detail)=if os=="windows"{
        ("启动安装程序","将打开 Windows 安装程序，请按屏幕上的提示继续。")
    }else{
        ("打开安装包","将打开 DMG，请将醒酒器桌宠拖到「应用程序」。")
    };
    let mut view=contents("ready","下载完成",if notice.is_empty(){"安装包已校验。"}else{notice},detail,"",button);
    view["installerAvailable"]=json!(!notice.is_empty());
    view
}

fn signed_artifact(os:&str,arch:&str,release:&Release)->Option<String>{
    match (os,arch){
        ("macos","arm64")=>Some(format!("Pets-Tauri-{}-arm64.app.tar.gz",release.version)),
        ("windows","x64")=>Some(release.file.clone()),
        _=>None
    }
}
fn signed_candidate(data:&Value,release:&Release,os:&str,arch:&str)->bool{
    let Some(file)=signed_artifact(os,arch,release)else{return false;};
    let target=match (os,arch){("macos","arm64")=>"darwin-aarch64",("windows","x64")=>"windows-x86_64",_=>return false};
    let expected=format!("{GITHUB_RELEASES}v{}/{file}",release.version);
    let entry=&data["platforms"][target];
    data["version"]==release.version&&entry["url"]==expected
        &&entry["signature"].as_str().is_some_and(|v|!v.is_empty()&&v.len()<=4096&&STANDARD.decode(v).is_ok())
        // No top-level or installer-specific entry may override the target we validated.
        &&data["url"].is_null()&&data["signature"].is_null()
}
async fn check_signed(app:&AppHandle,client:&Client,release:&Release)->Result<Option<tauri_plugin_updater::Update>,String>{
    if cfg!(debug_assertions)||!supported_official(){return Ok(None);}
    let msg=||"暂时无法校验签名更新清单。".to_owned();
    let url=Url::parse(&format!("{GITHUB_RELEASES}v{}/latest.json",release.version)).map_err(|_|msg())?;
    let first=client.get(url.clone()).timeout(Duration::from_secs(8)).send().await.map_err(|_|msg())?;
    if first.status()==reqwest::StatusCode::NOT_FOUND{return Ok(None);}
    let response=if matches!(first.status().as_u16(),301|302|303|307|308){
        let dest=first.headers().get(reqwest::header::LOCATION).and_then(|s|s.to_str().ok())
            .and_then(github_asset_redirect).ok_or_else(msg)?;
        client.get(dest).timeout(Duration::from_secs(8)).send().await.map_err(|_|msg())?
    }else{first};
    if response.status()!=reqwest::StatusCode::OK{return Err(msg());}
    let bytes=crate::accounts::bounded(response,MAX_MANIFEST).await.map_err(|_|msg())?;
    let value:Value=serde_json::from_slice(&bytes).map_err(|_|msg())?;
    let (os,arch,_)=system();
    if !signed_candidate(&value,release,os,arch){return Err(msg());}
    let target=if os=="macos"{"darwin-aarch64"}else{"windows-x86_64"};
    app.updater_builder().target(target).endpoints(vec![url]).map_err(|_|msg())?.build().map_err(|_|msg())?
        .restore_update(value).map_err(|_|msg())
}

async fn fetch_signed(client:&Client,update:&tauri_plugin_updater::Update,release:&Release,
    mut progress:impl FnMut(u64))->Result<Vec<u8>,String>{
    let mut response=github_installer(client,update.download_url.clone()).await?;
    let len=response.content_length();
    let invalid=||"签名更新包大小无效，未安装。".to_owned();
    if len.is_some_and(|n|n==0||n>MAX_INSTALLER||(cfg!(windows)&&n!=release.size)){return Err(invalid());}
    let mut bytes=Vec::new();
    let mut last=None;
    while let Some(chunk)=response.chunk().await.map_err(|_|"下载中断，未安装。".to_owned())?{
        if (bytes.len() as u64).saturating_add(chunk.len() as u64)>MAX_INSTALLER{return Err(invalid());}
        bytes.extend_from_slice(&chunk);
        let percent=len.map_or(0,|n|(bytes.len() as u64*100/n).min(99));
        if last!=Some(percent){progress(percent);last=Some(percent);}
    }
    if bytes.is_empty()||len.is_some_and(|n|n!=bytes.len() as u64){return Err(invalid());}
    if cfg!(windows)&&(release.size!=bytes.len() as u64||Sha512::digest(&bytes)[..]!=release.digest[..]){
        return Err("Windows 安装包与官方更新清单不一致，未安装。".into());
    }
    Ok(bytes)
}

fn signed_install_label(windows:bool)->&'static str{
    if windows{"退出并安装"}else{"安装并重启"}
}
fn signed_ready_prompt(os:&str,release:&Release)->Value{
    let windows=os=="windows";
    let label=signed_install_label(windows);
    let detail=if windows{
        "桌宠会退出，然后打开 Windows 安装程序。"
    }else{
        "桌宠会替换当前版本，然后重新打开。"
    };
    contents("signed-ready",&format!("新版 {} 已下载",release.version),
        &format!("当前版本 {}",env!("CARGO_PKG_VERSION")),detail,&release.notes,label)
}

fn verified_bytes(path:&Path,update:&tauri_plugin_updater::Update,release:&Release)->Result<Vec<u8>,String>{
    let invalid=||"更新包已移动，或内容、签名不匹配，请重新下载。".to_owned();
    let meta=fs::symlink_metadata(path).map_err(|_|invalid())?;
    if !meta.is_file()||!(1..=MAX_INSTALLER).contains(&meta.len()){return Err(invalid());}
    let mut bytes=Vec::new();
    fs::File::open(path).map_err(|_|invalid())?.take(MAX_INSTALLER+1)
        .read_to_end(&mut bytes).map_err(|_|invalid())?;
    if bytes.is_empty()||bytes.len() as u64>MAX_INSTALLER||
        (cfg!(windows)&&(release.size!=bytes.len() as u64||Sha512::digest(&bytes)[..]!=release.digest[..])){
        return Err(invalid());
    }
    update.verify(&bytes).map_err(|_|invalid())?;
    Ok(bytes)
}
fn cache_signed(path:&Path,bytes:&[u8],verify:impl FnOnce(&[u8])->bool)->Result<(),String>{
    if !verify(bytes){return Err("更新包签名或签名版本不匹配，未安装。".into());}
    let failed=||"无法保存已下载的更新。".to_owned();
    let root=path.parent().ok_or_else(failed)?;
    fs::create_dir_all(root).map_err(|_|failed())?;
    if !fs::symlink_metadata(root).is_ok_and(|m|m.is_dir()){return Err(failed());}
    let mut file=tempfile::NamedTempFile::new_in(root).map_err(|_|failed())?;
    file.write_all(bytes).and_then(|()|file.as_file().sync_all()).map_err(|_|failed())?;
    file.persist(path).map_err(|_|failed())?;
    Ok(())
}
fn pending_for(app:&AppHandle,owner:&str)->Option<Arc<Pending>>{
    app.state::<Update>().pending.lock().unwrap().as_ref().filter(|p|p.owner==owner).cloned()
}
async fn offer_pending(app:&AppHandle,feed:&Feed,pending:Arc<Pending>,notify:bool,install_from_menu:bool)->bool{
    if !feed.current_account(app){return false;}
    if !install_from_menu{
        if !notify&&!foreground(app){
            set_menu_state(app,MenuState::Ready);
            return false;
        }
        let (_,install)=present(app,signed_ready_prompt(system().0,&pending.release),Some(foreground(app)));
        set_menu_state(app,MenuState::Ready);
        if !matches!(install.await,Ok(true))||!feed.current_account(app){return false;}
    }
    set_menu_state(app,MenuState::Installing);
    let _=show(app,contents("info","正在安装更新","请稍候。","","",""));
    let check=pending.clone();
    let result=tauri::async_runtime::spawn_blocking(move||verified_bytes(&check.path,&check.update,&check.release)).await;
    if !feed.current_account(app){return false;}
    // Remove the ready state only after the explicit install decision, not when the window is dismissed.
    app.state::<Update>().pending.lock().unwrap().take();
    let bytes=match result{
        Ok(Ok(bytes))=>bytes,
        _=>return signed_fallback(app,"安装前校验失败，未安装。可重新检查更新。").await,
    };
    let release=&pending.release;
    if cfg!(windows){
        // Keep the download-zone mark and use the normal NSIS installer prompts.
        let save=async{
            let root=update_root(app).map_err(|_|())?;
            fs::create_dir_all(&root).map_err(|_|())?;
            if !fs::symlink_metadata(&root).is_ok_and(|m|m.is_dir()){return Err(());}
            let staging=tempfile::Builder::new().prefix(&format!("signed-{}-",release.version)).tempdir_in(root).map_err(|_|())?;
            let path=staging.path().join(&release.file);
            let mut file=fs::OpenOptions::new().write(true).create_new(true).open(&path).map_err(|_|())?;
            file.write_all(&bytes).and_then(|()|file.sync_all()).map_err(|_|())?;
            drop(file);
            mark_quarantine(&path).await.map_err(|_|())?;
            let _=staging.keep();
            Ok::<PathBuf,()>(path)
        }.await;
        if let Ok(path)=save{
            if !feed.current_account(app){return false;}
            *app.state::<Update>().last.lock().unwrap()=Some(path.clone());
            if tauri_plugin_opener::open_path(&path,None::<&str>).is_ok(){app.exit(0);return false;}
            return signed_fallback_with_file(app,"系统未能启动 Windows 安装程序。",true).await;
        }
    }else{
        let update=pending.update.clone();
        let result=tauri::async_runtime::spawn_blocking(move||update.install(bytes)).await;
        if matches!(result,Ok(Ok(()))){app.request_restart();return false;}
    }
    signed_fallback(app,"系统未能完成覆盖安装。").await
}

async fn signed_error(app:&AppHandle,reason:&str)->bool{
    if foreground(app){signed_fallback(app,reason).await}else{false}
}

async fn run_signed(app:&AppHandle,client:&Client,feed:&Feed,release:&Release,update:tauri_plugin_updater::Update)->bool{
    let Feed::Official{owner,..}=feed else{return false;};
    if !feed.current_account(app){return false;}
    let Ok(path)=app.path().app_cache_dir().map(|p|p.join("signed-update-v1").join("verified-update.bin"))
        else{return signed_error(app,"无法访问本机更新缓存。").await;};
    let (local,check,metadata)=(path.clone(),update.clone(),release.clone());
    let cached=matches!(tauri::async_runtime::spawn_blocking(move||verified_bytes(&local,&check,&metadata)).await,Ok(Ok(_)));
    if !feed.current_account(app){return false;}
    if !cached{
        // Once a different version is being downloaded the cache may be replaced, so do not
        // leave a stale ready entry pointing at those bytes.
        app.state::<Update>().pending.lock().unwrap().take();
        let state=app.state::<Update>();
        set_menu_state(app,MenuState::Downloading(0));
        let (id,mut cancel)=show_during_check(app,contents("progress","正在下载更新","0%","关闭窗口只转到后台，不会取消下载。",&release.notes,""));
        let progress=|percent|{
            set_menu_state(app,MenuState::Downloading(percent));
            if let Some(p)=state.prompt.lock().unwrap().as_mut().filter(|p|p.id==id){
                p.view["message"]=json!(format!("{percent}%"));
            }
            if let Some(w)=app.get_webview_window("update-prompt"){let _=w.emit("prototype-update-prompt",payload(app));}
        };
        let bytes=match futures_util::future::select(Box::pin(fetch_signed(client,&update,release,progress)),Box::pin(&mut cancel)).await{
            futures_util::future::Either::Left((Ok(bytes),_))=>bytes,
            futures_util::future::Either::Left((Err(msg),_))=>return signed_error(app,&msg).await,
            futures_util::future::Either::Right((_closed,_))=>return false,
        };
        if !feed.current_account(app){return false;}
        // State stays in progress during signature verification, including when no UI was opened.
        set_menu_state(app,MenuState::Verifying);
        let _verification=show_during_check(app,contents("info","正在校验更新","正在验证更新包签名。","关闭窗口不会中断校验。",&release.notes,""));
        let (cache,checked)=(path.clone(),update.clone());
        match tauri::async_runtime::spawn_blocking(move||cache_signed(&cache,&bytes,|data|checked.verify(data).is_ok())).await {
            Ok(Ok(()))=>{},
            Ok(Err(msg))=>return signed_error(app,&msg).await,
            Err(_)=>return signed_error(app,"无法校验更新包。").await,
        }
    }
    if !feed.current_account(app){return false;}
    let pending=Arc::new(Pending{owner:owner.clone(),release:release.clone(),update,path});
    *app.state::<Update>().pending.lock().unwrap()=Some(pending.clone());
    offer_pending(app,feed,pending,!cached,false).await
}

fn signed_fallback_prompt(reason:&str,has_file:bool)->Value{
    let detail=if has_file{"已验签的安装程序已保留。打开文件夹就能手动安装。"}
        else if cfg!(windows){"可下载官方 EXE，然后打开安装包文件夹手动更新。"}
        else{"可下载官方 DMG，然后打开安装包文件夹手动更新。"};
    let mut view=contents("fallback","覆盖更新未完成",reason,detail,"","下载手动安装包");
    view["installerAvailable"]=json!(has_file);
    view
}
async fn signed_fallback_with_file(app:&AppHandle,reason:&str,has_file:bool)->bool{
    set_menu_state(app,MenuState::AwaitingConfirmation);
    let (_,reply)=show(app,signed_fallback_prompt(reason,has_file));
    matches!(reply.await,Ok(true))&&!has_file
}
async fn signed_fallback(app:&AppHandle,reason:&str)->bool{
    signed_fallback_with_file(app,reason,false).await
}

fn supported_official()->bool {
    matches!(system(),("macos","arm64","dmg")|("windows","x64","exe"))
}
fn independent_feed()->Option<Url>{
    option_env!("PETS_TAURI_UPDATE_FEED").and_then(|value|base(value,false))
}
pub fn available()->bool { independent_feed().is_some() || supported_official() }
pub(crate) fn menu_state(app: &AppHandle) -> MenuState {
    *app.state::<Update>().menu.lock().unwrap()
}
fn set_menu_state(app: &AppHandle, next: MenuState) {
    let state = app.state::<Update>();
    let mut current = state.menu.lock().unwrap();
    if *current == next {
        return;
    }
    *current = next;
    drop(current);
    crate::desktop_menu::refresh_update(app);
}
struct MenuSession<'a>(&'a AppHandle);
impl Drop for MenuSession<'_> {
    fn drop(&mut self) {
        let app=self.0;
        let state=app.state::<Update>();
        let accounts=app.state::<crate::accounts::Accounts>();
        let next=accounts.role_identity().and_then(|(owner,_)|pending_for(app,&owner))
            .map(|_|MenuState::Ready).unwrap_or_default();
        // Release the hide-on-close guard before closing the transfer's progress window.
        set_menu_state(app,next);
        state.foreground.store(false,Ordering::Relaxed);
        close(app);
    }
}

const AUTO_CHECK_INTERVAL:Duration=Duration::from_secs(4*60*60);

pub fn account_changed(app:&AppHandle){
    let state=app.state::<Update>();
    let current=app.state::<crate::accounts::Accounts>().role_identity().map(|(owner,_)|owner);
    let mut pending=state.pending.lock().unwrap();
    if pending.as_ref().is_some_and(|p|Some(&p.owner)!=current.as_ref()){pending.take();}
    let cleared=pending.is_none();
    drop(pending);
    if cleared&&matches!(menu_state(app),MenuState::Ready){
        set_menu_state(app,MenuState::Idle);
        close(app);
    }
    state.account_changed.notify_one();
}

pub async fn watch(app:AppHandle){
    if cfg!(debug_assertions)||!supported_official()||independent_feed().is_some()||
        app.state::<crate::accounts::Accounts>().is_isolated(){return;}
    let state=app.state::<Update>();
    loop{
        run_mode(app.clone(),false,false).await;
        let next=state.account_changed.notified();
        let interval=tokio::time::sleep(AUTO_CHECK_INTERVAL);
        let _=futures_util::future::select(Box::pin(next),Box::pin(interval)).await;
    }
}

pub(crate) async fn run(app:AppHandle,menu:MenuState){
    run_mode(app,true,menu==MenuState::Ready).await;
}

async fn run_mode(app:AppHandle,manual:bool,install_from_menu:bool){
    if !available(){return;}
    let state=app.state::<Update>();
    let _lease=match state.task.try_lock(){
        Ok(lease)=>lease,
        Err(_) if install_from_menu=>{
            if menu_state(&app)!=MenuState::Ready{return;}
            if confirm_signed_prompt(&mut state.prompt.lock().unwrap()){return;}
            // A just-dismissed prompt may still be releasing its task lock.
            let Ok(lease)=tokio::time::timeout(Duration::from_millis(500),state.task.lock()).await else{return;};
            lease
        }
        Err(_)=>{
            if manual{
                state.foreground.store(true,Ordering::Relaxed);
                if !matches!(menu_state(&app),MenuState::Installing)&&!payload(&app).is_null(){
                    if let Ok(win)=window(&app,true){let _=win.emit("prototype-update-prompt",payload(&app));}
                }
            }
            return;
        }
    };
    if install_from_menu&&menu_state(&app)!=MenuState::Ready{return;}
    state.foreground.store(manual,Ordering::Relaxed);
    let _menu_session = MenuSession(&app);
    let report=|kind:&str,title:&str,message:&str|show(&app,contents(kind,title,message,"","",""));
    let feed=if let Some(base)=independent_feed(){Feed::Independent(base)}else{
        let accounts=app.state::<crate::accounts::Accounts>();
        if accounts.is_isolated(){
            if manual{let _=report("info","检查更新","本地联调环境不连接正式更新服务。").1.await;}
            return;
        }
        let Some((owner,token))=accounts.role_identity().and_then(|(owner,_)|accounts.role_token(&owner).map(|token|(owner,token))) else {
            if manual{let _=report("info","检查更新",SIGN_IN).1.await;}
            return;
        };
        Feed::Official{owner,token}
    };
    // Reuse the existing verified feed response, and never associate it with a different login.
    let notice_account=match &feed{
        Feed::Official{owner,token}=>Some((owner.clone(),token.clone())),
        Feed::Independent(_)=>app.state::<crate::accounts::Accounts>().role_identity()
            .and_then(|(owner,_)|app.state::<crate::accounts::Accounts>().role_token(&owner).map(|t|(owner,t))),
    };
    let Ok(client)=client()else{return;};
    if manual{
        if let Feed::Official{owner,..}=&feed{
            if let Some(pending)=pending_for(&app,owner){
                let release=pending.release.clone();
                if !offer_pending(&app,&feed,pending,false,install_from_menu).await{return;}
                download_manual(&app,&client,&feed,&release,true).await;
                return;
            }
        }
    }
    // A stale Install click must not start a new download or approve an unsigned prompt.
    if install_from_menu{return;}
    set_menu_state(&app, MenuState::Checking);
    let (_,mut dismissed)=show_during_check(&app,contents("info","检查更新","正在检查桌宠更新…","","",""));
    let outcome=match futures_util::future::select(Box::pin(check_feed(&client,&feed)),Box::pin(&mut dismissed)).await{
        futures_util::future::Either::Left((data,_))=>data,
        futures_util::future::Either::Right((_closed,pending))=>{drop(pending);return;}
    };
    if !feed.current_account(&app){return;}
    if let (Some((owner,token)),Ok(found))=(&notice_account,&outcome) {
        crate::notifications::release_checked(&app,owner,token,found.as_ref().map(|r|r.version.as_str()));
    }
    let release=match outcome{
        Ok(Some(data))=>data,
        Ok(None)=>{
            state.pending.lock().unwrap().take();
            if foreground(&app){let _=report("info","已是最新版本",env!("CARGO_PKG_VERSION")).1.await;}
            return;
        },
        Err(message)=>{
            if foreground(&app){let _=report("warning","暂时无法检查更新",&message).1.await;}
            return;
        }
    };
    let mut manual_confirmed=false;
    if let Feed::Official{owner,..}=&feed {
        if let Some(pending)=pending_for(&app,owner).filter(|p|p.release.version==release.version&&p.release.digest==release.digest){
            if offer_pending(&app,&feed,pending,false,false).await{download_manual(&app,&client,&feed,&release,true).await;}
            return;
        }
        match check_signed(&app,&client,&release).await{
            Ok(Some(update))=>{
                if !run_signed(&app,&client,&feed,&release,update).await{return;}
                manual_confirmed=true;
            }
            Ok(None)=>{},
            Err(message)=>{
                if !signed_error(&app,&message).await{return;}
                manual_confirmed=true;
            }
        }
    }
    // Older and independent unsigned feeds keep the explicit manual download flow.
    if !foreground(&app){return;}
    if !manual_confirmed{
        set_menu_state(&app, MenuState::AwaitingConfirmation);
        let (_,choice)=show(&app,contents("question","发现桌宠新版本",&format!("版本 {} 可以下载。",release.version),
            "下载完成后由你手动安装。",&release.notes,"下载更新"));
        if !matches!(choice.await,Ok(true)){close(&app);return;}
    }
    download_manual(&app,&client,&feed,&release,manual_confirmed).await;
}

async fn download_manual(app:&AppHandle,client:&Client,feed:&Feed,release:&Release,from_fallback:bool){
    let state=app.state::<Update>();
    let report=|kind:&str,title:&str,message:&str|show(app,contents(kind,title,message,"","",""));
    if !feed.current_account(app){
        let _=report("warning","无法下载","账号已切换，请重新检查更新。").1.await;return;
    }
    let Ok(root)=update_root(&app)else{
        let _=report("warning","无法下载","找不到本机下载目录。").1.await;close(&app);return;
    };
    set_menu_state(&app, MenuState::Downloading(0));
    let (id,mut cancel)=show(&app,contents("progress","正在下载更新","0%","关闭窗口只转后台，可在桌宠右键菜单查看进度。","",""));
    let update=|percent|{
        set_menu_state(&app, MenuState::Downloading(percent));
        let mut slot=state.prompt.lock().unwrap();
        if let Some(p)=slot.as_mut().filter(|p|p.id==id){p.view["message"]=json!(format!("{percent}%"));}
        drop(slot);
        if let Some(w)=app.get_webview_window("update-prompt"){let _=w.emit("prototype-update-prompt",payload(&app));}
    };
    let finished=match futures_util::future::select(Box::pin(download(&client,&feed,&release,&root,true,update)),Box::pin(&mut cancel)).await{
        futures_util::future::Either::Left((result,_))=>result,
        futures_util::future::Either::Right((_cancel,pending))=>{
            drop(pending);
            // Release the native hide-on-close guard only after the transfer is cancelled.
            set_menu_state(&app,MenuState::Idle);
            close(&app);return;
        }
    };
    match finished{
        Ok(file)=>{
            set_menu_state(&app, MenuState::Finished);
            *state.last.lock().unwrap()=Some(file.clone());
            let (os,_,extension)=system();
            let mut notice="";
            loop {
                let mut view=ready_prompt(os,notice);
                view["notes"]=json!(release.notes);
                // The DMG/EXE is also a valid fallback after a failed signed update,
                // even before the user tries the manual open action.
                if from_fallback { view["installerAvailable"]=json!(true); }
                let (_,choice)=show(app,view);
                if !matches!(choice.await,Ok(true)){break;}
                let (path,base,metadata)=(file.clone(),root.clone(),release.clone());
                let verified=tauri::async_runtime::spawn_blocking(move||
                    verify_local_installer(&path,&base,&metadata,extension)).await;
                if !matches!(verified,Ok(Ok(()))){
                    *state.last.lock().unwrap()=None;
                    let _=report("warning","未打开安装包","安装包已移动或内容有变化，请重新下载。").1.await;
                    break;
                }
                if let Err(message)=mark_quarantine(&file).await{
                    *state.last.lock().unwrap()=None;
                    let _=report("warning","未打开安装包",&message).1.await;
                    break;
                }
                if !feed.current_account(app){break;}
                if tauri_plugin_opener::open_path(&file,None::<&str>).is_ok(){break;}
                notice="系统未能打开安装包。可重试，或打开所在文件夹。";
            }
        },
        Err(message)=>{
            set_menu_state(&app, MenuState::Failed);
            let _=report("warning","下载未完成",&message).1.await;
        }
    }
    close(&app);
}

#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn update_menu_reopens_current_state_and_only_locks_during_install() {
        assert_eq!(MenuState::Idle.presentation(), ("检查更新…".into(), true));
        for state in [
            MenuState::Checking, MenuState::AwaitingConfirmation, MenuState::Downloading(0),
            MenuState::Downloading(43), MenuState::Downloading(99), MenuState::Finished, MenuState::Failed,
            MenuState::Ready,MenuState::Verifying,
        ] {
            assert!(state.presentation().1);
        }
        assert!(!MenuState::Installing.presentation().1);
        assert_eq!(MenuState::Ready.presentation(),(signed_install_label(cfg!(windows)).into(),true));
        assert_eq!(MenuState::Downloading(0).presentation().0, "下载中 · 0%");
        assert_eq!(MenuState::Downloading(43).presentation().0, "下载中 · 43%");
        assert_eq!(MenuState::Downloading(99).presentation().0, "下载中 · 99%");
    }

    #[test]
    fn install_menu_only_accepts_the_live_verified_prompt_once() {
        for kind in ["question","progress","fallback","ready","signed-ready"]{
            let (choice,mut reply)=oneshot::channel();
            let mut prompt=Some(Prompt{id:1,view:json!({"type":kind}),choice});
            if kind=="signed-ready"{
                assert!(confirm_signed_prompt(&mut prompt));
                assert!(reply.try_recv().unwrap());
                assert!(!confirm_signed_prompt(&mut prompt));
            }else{
                assert!(!confirm_signed_prompt(&mut prompt));
                assert!(prompt.is_some());
                assert_eq!(reply.try_recv(),Err(oneshot::error::TryRecvError::Empty));
            }
        }
    }

    #[test]
    fn notes_support_human_text_from_the_release_admin() {
        assert_eq!(official_notes("releaseNotes: |-\n  第一条\n  第二条\nreleaseDate: tomorrow".lines()),"第一条\n第二条");
        assert_eq!(official_notes("releaseNotes: 'Fix: Don''t retry'".lines()),"Fix: Don't retry");
        assert_eq!(official_notes("releaseNotes: !malformed".lines()),"");
        assert_eq!(official_notes("releaseDate: tomorrow".lines()),"");
        let long=format!("releaseNotes: {}", "修".repeat(4100));
        assert_eq!(official_notes(long.lines()).chars().count(),4000);
    }

    #[test]
    fn signed_download_card_has_versions_notes_and_platform_install_action(){
        let r=Release{version:"9.0.0".into(),file:"installer".into(),size:1,digest:[0;64],notes:"修复聊天。\n改进显示。".into()};
        let mac=signed_ready_prompt("macos",&r);
        let win=signed_ready_prompt("windows",&r);
        assert_eq!(mac["type"],"signed-ready");
        assert_eq!(mac["title"],"新版 9.0.0 已下载");
        assert!(mac["message"].as_str().unwrap().contains(env!("CARGO_PKG_VERSION")));
        assert_eq!(mac["notes"],r.notes);
        assert_eq!(mac["confirmLabel"],"安装并重启");
        assert_eq!(win["confirmLabel"],"退出并安装");
        assert!(mac["installerAvailable"].is_null());
        assert_eq!(AUTO_CHECK_INTERVAL.as_secs(),14400);
        assert_eq!(ready_prompt("windows","")["installerAvailable"],false);
        assert_eq!(ready_prompt("windows","系统未能打开安装包")["installerAvailable"],true);
    }

    const SAMPLE:&[u8]=b"fixture only; not an installer";

    #[test]
    fn only_verified_bytes_are_written_to_the_single_update_cache(){
        let dir=tempfile::tempdir().unwrap();
        let path=dir.path().join("signed-update-v1").join("verified-update.bin");
        assert!(cache_signed(&path,SAMPLE,|_|false).is_err());
        assert!(!path.exists());
        cache_signed(&path,SAMPLE,|data|data==SAMPLE).unwrap();
        assert_eq!(fs::read(&path).unwrap(),SAMPLE);
        assert!(cache_signed(&path,b"corrupted",|data|data==SAMPLE).is_err());
        assert_eq!(fs::read(&path).unwrap(),SAMPLE);
        cache_signed(&path,b"new verified",|data|data==b"new verified").unwrap();
        assert_eq!(fs::read(&path).unwrap(),b"new verified");
        assert_eq!(fs::read_dir(path.parent().unwrap()).unwrap().count(),1);
    }

    #[test]
    fn installer_folder_fallback_targets_only_an_installer_inside_the_download_root(){
        let root=tempfile::tempdir().unwrap();
        let folder=root.path().join("signed-fixture");
        fs::create_dir(&folder).unwrap();
        let file=folder.join("Pets-Setup-9.9.9-x64.exe");
        fs::write(&file,SAMPLE).unwrap();
        assert!(revealable(&file,root.path()));
        assert!(!revealable(&file,&folder));
        assert!(!revealable(&folder,root.path()));
        let partial=folder.join("download.part");
        fs::write(&partial,SAMPLE).unwrap();
        assert!(!revealable(&partial,root.path()));
        #[cfg(unix)]{
            let link=folder.join("fake.exe");
            std::os::unix::fs::symlink(&file,&link).unwrap();
            assert!(!revealable(&link,root.path()));
        }
        assert_eq!(signed_fallback_prompt("failed",true)["installerAvailable"],true);
        assert_eq!(signed_fallback_prompt("failed",false)["confirmLabel"],"下载手动安装包");
    }

    #[test]
    fn signed_candidate_is_bound_to_the_authenticated_release_and_exact_github_asset(){
        let r=Release{version:"9.9.9".into(),file:"Pets-Setup-9.9.9-x64.exe".into(),digest:[0;64],size:1,notes:String::new()};
        let mac=format!("{GITHUB_RELEASES}v9.9.9/Pets-Tauri-9.9.9-arm64.app.tar.gz");
        let win=format!("{GITHUB_RELEASES}v9.9.9/{}",r.file);
        let sig=STANDARD.encode(b"syntactic test only");
        let value=json!({"version":r.version,"platforms":{"darwin-aarch64":{"url":mac,"signature":sig},"windows-x86_64":{"url":win,"signature":sig}}});
        assert!(signed_candidate(&value,&r,"macos","arm64"));
        assert!(signed_candidate(&value,&r,"windows","x64"));
        assert!(!signed_candidate(&value,&r,"windows","arm64"));
        for value in [
            json!({"version":"9.9.8","platforms":value["platforms"]}),
            json!({"version":"9.9.9","url":"https://example.test/rogue.exe","platforms":value["platforms"]}),
            json!({"version":"9.9.9","platforms":{"windows-x86_64":{"url":mac,"signature":sig}}}),
            json!({"version":"9.9.9","platforms":{"windows-x86_64":{"url":format!("{win}?fake=1"),"signature":sig}}}),
            json!({"version":"9.9.9","platforms":{"windows-x86_64":{"url":win,"signature":""}}}),
        ]{assert!(!signed_candidate(&value,&r,"windows","x64"));}
    }


    #[test]
    fn completed_prompt_distinguishes_windows_installer_from_macos_disk_image(){
        let mac=ready_prompt("macos","");
        let win=ready_prompt("windows","");
        assert_eq!(mac["type"],"ready");
        assert_eq!(win["type"],"ready");
        assert_eq!(mac["confirmLabel"],"打开安装包");
        assert_eq!(win["confirmLabel"],"启动安装程序");
        assert!(mac["detail"].as_str().unwrap().contains("DMG"));
        assert!(win["detail"].as_str().unwrap().contains("Windows"));
    }

    #[test]
    fn opening_requires_the_exact_downloaded_file_and_rechecks_its_contents(){
        let dir=tempfile::tempdir().unwrap();
        let folder=dir.path().join("download-session");
        fs::create_dir(&folder).unwrap();
        for (os,arch,ext) in [("macos","arm64","dmg"),("windows","x64","exe")]{
            let name=format!("Pets-Tauri-9.9.9-{os}-{arch}.{ext}");
            let path=folder.join(&name);
            let release=Release{version:"9.9.9".into(),file:name,digest:Sha512::digest(SAMPLE).into(),size:SAMPLE.len() as u64,notes:String::new()};
            fs::write(&path,SAMPLE).unwrap();
            assert!(verify_local_installer(&path,dir.path(),&release,ext).is_ok());
            assert!(verify_local_installer(&path,dir.path(),&release,"zip").is_err());
            assert!(verify_local_installer(&path,&folder,&release,ext).is_err());
            fs::write(&path,vec![b'x';SAMPLE.len()]).unwrap();
            assert!(verify_local_installer(&path,dir.path(),&release,ext).is_err());
            fs::remove_file(&path).unwrap();
            assert!(verify_local_installer(&path,dir.path(),&release,ext).is_err());
            #[cfg(unix)] {
                let sample=dir.path().join("not-the-download");
                fs::write(&sample,SAMPLE).unwrap();
                std::os::unix::fs::symlink(sample,&path).unwrap();
                assert!(verify_local_installer(&path,dir.path(),&release,ext).is_err());
            }
        }
    }
    fn release(sha:&str)->Value{
        let (os,arch,ext)=system();
        let [major,minor,patch]=version(env!("CARGO_PKG_VERSION")).unwrap();
        let next=format!("{major}.{minor}.{}",patch+1);
        let file=format!("Pets-Tauri-{next}-{os}-{arch}.{ext}");
        json!({"channel":CHANNEL,"platform":os,"arch":arch,"version":next,"path":file,
            "sha512":sha,"files":[{"url":file,"sha512":sha,"size":SAMPLE.len()}]})
    }
    fn catalog(v:&str,file:&str,sha:&str)->String{
        format!("version: {v}\nfiles:\n  - url: {file}\n    sha512: {sha}\n    size: {}\npath: {file}\nsha512: {sha}\nreleaseNotes: 修复检查更新\n",SAMPLE.len())
    }
    #[test]
    fn accepts_existing_windows_and_macos_catalog_shapes_and_no_electron_downgrade(){
        let sha=STANDARD.encode(Sha512::digest(SAMPLE));
        let win=catalog("0.2.15","Pets-Setup-0.2.15-x64.exe",&sha);
        let win_release=official_manifest(win.as_bytes(),"windows","x64").unwrap().unwrap();
        assert_eq!(win_release.notes,"修复检查更新");
        let mac=catalog("0.2.15","Pets-Setup-0.2.15-arm64.dmg",&sha);
        assert!(official_manifest(mac.as_bytes(),"macos","arm64").unwrap().is_some());
        assert!(official_manifest(mac.as_bytes(),"windows","x64").is_err());
        assert!(official_manifest(b"version: 0.2.12\n","macos","arm64").unwrap().is_none());
        assert!(official_manifest(win.replace("path: Pets-","path: ../Pets-").as_bytes(),"windows","x64").is_err());
    }
    #[test]
    fn credentials_stay_on_the_original_release_host(){
        let client=client().unwrap();
        let feed=Feed::Official{owner:"fixture".into(),token:"sample-test-only".into()};
        let req=feed.request(&client,reqwest::Method::GET,"latest.yml",Duration::from_secs(1)).unwrap().build().unwrap();
        assert_eq!(req.url().origin().ascii_serialization(),"https://serve.giovan.cn");
        assert!(req.url().path().starts_with("/updates/pets/"));
        assert_eq!(req.headers()["authorization"],"Bearer sample-test-only");
        let public=Feed::Independent(base("https://example.test/tauri-prototype/",false).unwrap());
        let req=public.request(&client,reqwest::Method::GET,"latest.json",Duration::from_secs(1)).unwrap().build().unwrap();
        assert!(!req.headers().contains_key("authorization"));
        let (os,arch,_)=system();
        let r=Release{version:"0.2.15".into(),file:"Pets-Setup-0.2.15-x64.exe".into(),digest:[0;64],size:1,notes:String::new()};
        let raw=format!("https://pets-updates.giovan.cn/pets/{os}/{arch}/{}/{}?e=1760000000&token={}:{}=","00".repeat(64),r.file,"a".repeat(15),"b".repeat(27));
        let req=client.get(cloud_url(&raw,&r).unwrap()).build().unwrap();
        assert!(!req.headers().contains_key("authorization"));
        assert!(cloud_url(&raw.replace("pets-updates.giovan.cn","example.test"),&r).is_none());
        assert!(cloud_url(&raw.replace("0.2.15","0.2.99"),&r).is_none());
    }
    #[test]
    fn github_download_only_accepts_the_official_release_and_github_asset_origin(){
        let r=Release{version:"0.2.17".into(),file:"Pets-Setup-0.2.17-x64.exe".into(),digest:[0;64],size:1,notes:String::new()};
        let raw=format!("{GITHUB_RELEASES}v{}/{}",r.version,r.file);
        let first=github_release_url(&raw,&r).unwrap();
        let redirect=github_asset_redirect("https://release-assets.githubusercontent.com/github-production-release-asset/a?sig=fixture").unwrap();
        let c=client().unwrap();
        assert!(!c.get(first).build().unwrap().headers().contains_key("authorization"));
        assert!(!c.get(redirect).build().unwrap().headers().contains_key("authorization"));
        for bad in [raw.replace("giovan110109-blip","other"),raw.replace("0.2.17","0.2.18"),raw.replace("x64.exe","arm64.dmg"),raw.clone()+"?untrusted=1"]{
            assert!(github_release_url(&bad,&r).is_none());
        }
        for bad in ["https://evil.example/a","https://release-assets.githubusercontent.com.evil.example/a","https://user@release-assets.githubusercontent.com/a","http://release-assets.githubusercontent.com/a","https://release-assets.githubusercontent.com/a#x"]{
            assert!(github_asset_redirect(bad).is_none());
        }
    }
    #[test]
    fn rejects_other_channel_cross_platform_traversal_and_downgrade(){
        let (os,arch,ext)=system();
        let mut data=release(&STANDARD.encode(Sha512::digest(SAMPLE)));
        assert!(manifest(&data,os,arch,ext).is_ok());
        assert!(manifest(&data,"other",arch,ext).is_err());
        data["channel"]=json!("electron");assert!(manifest(&data,os,arch,ext).is_err());
        data["channel"]=json!(CHANNEL);data["path"]=json!("../foo.exe");
        assert!(manifest(&data,os,arch,ext).is_err());
        assert!(version("1.3.1")<version("1.4.0"));
        assert!(version("01.0.0").is_none());
    }
    #[test]
    fn isolated_http_download_requires_matching_digest_and_cleans_temporary_files(){
        use std::{io::{Read,Write},net::TcpListener,thread};
        let listener=TcpListener::bind("127.0.0.1:0").unwrap();
        let root=tempfile::tempdir().unwrap();
        let url=Feed::Independent(base(&format!("http://{}/updates/tauri-prototype/",listener.local_addr().unwrap()),true).unwrap());
        let metadata=release(&STANDARD.encode(Sha512::digest(SAMPLE)));
        let service=thread::spawn(move||{
            for index in 0..3{
                let(mut s,_)=listener.accept().unwrap();s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
                let mut bytes=[0;4096];let n=s.read(&mut bytes).unwrap();
                let request=String::from_utf8_lossy(&bytes[..n]);
                assert!(request.starts_with("GET /updates/tauri-prototype/"));
                assert!(!request.to_ascii_lowercase().contains("authorization:"));
                let response=if index==0{assert!(request.contains("latest.json"));metadata.to_string().into_bytes()}
                    else{assert!(request.contains(metadata["path"].as_str().unwrap()));SAMPLE.to_vec()};
                write!(s,"HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",response.len()).unwrap();
                s.write_all(&response).unwrap();
            }
        });
        tauri::async_runtime::block_on(async {
            let client=client().unwrap();let mut release=check_feed(&client,&url).await.unwrap().unwrap();
            let mut progress=vec![];
            let saved=download(&client,&url,&release,root.path(),false,|n| {
                let (title, enabled) = MenuState::Downloading(n).presentation();
                assert!(enabled);
                assert_eq!(title, format!("下载中 · {n}%"));
                progress.push(n);
            }).await.unwrap();
            assert_eq!(fs::read(saved).unwrap(),SAMPLE);assert_eq!(progress.last(),Some(&99));
            release.digest=[0;64];
            assert!(download(&client,&url,&release,root.path(),false,|_|{}).await.is_err());
            assert_eq!(fs::read_dir(root.path()).unwrap().count(),1);
        });
        service.join().unwrap();
    }
}
