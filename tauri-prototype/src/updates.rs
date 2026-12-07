// The official release catalog switched from Electron to Tauri at 0.2.13.
use base64::{engine::general_purpose::STANDARD,Engine};
use reqwest::{Client,Url};
use serde_json::{json,Value};
use sha2::{Digest,Sha512};
use std::{fs,io::Write,path::{Path,PathBuf},sync::{Mutex,atomic::{AtomicU64,Ordering}},time::Duration};
use tauri::{AppHandle,Emitter,Manager,WebviewUrl,WebviewWindow,WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;
use tokio::sync::{Mutex as AsyncMutex,oneshot};
const MAX_MANIFEST:usize=128*1024;
const MAX_INSTALLER:u64=250*1024*1024;
const CHANNEL:&str="tauri-prototype";

#[derive(Clone,Debug)]
struct Release{version:String,file:String,digest:[u8;64],size:u64,notes:String}
fn version(value:&str)->Option<[u32;3]>{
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
        let notes=lines.next().and_then(|line|line.strip_prefix("releaseNotes: "))
            .filter(|note|!note.starts_with(['|','>','\'','"']))
            .unwrap_or_default().chars().take(600).collect();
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
    Finished,
    Failed,
}
impl MenuState {
    pub(crate) fn presentation(self) -> (String, bool) {
        let text = match self {
            Self::Idle => "检查更新…",
            Self::Checking => "正在检查更新…",
            Self::AwaitingConfirmation => "等待确认更新…",
            Self::Downloading(percent) => return (format!("正在下载更新 · {percent}%"), false),
            Self::Finished => "更新下载完成",
            Self::Failed => "更新下载未完成",
        };
        (text.into(), self == Self::Idle)
    }
}

struct Prompt{id:u64,view:Value,choice:oneshot::Sender<bool>}
#[derive(Default)]
pub struct Update{
    task:AsyncMutex<()>,menu:Mutex<MenuState>,prompt:Mutex<Option<Prompt>>,last:Mutex<Option<PathBuf>>,serial:AtomicU64,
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
fn window(app:&AppHandle)->tauri::Result<WebviewWindow>{
    if let Some(window)=app.get_webview_window("update-prompt"){crate::placement::show(app,&window)?;return Ok(window);}
    let window=WebviewWindowBuilder::new(app,"update-prompt",WebviewUrl::App("ui/update-prompt.html".into()))
        .title("醒酒器桌宠更新").inner_size(382.,326.).visible(false).focused(false).decorations(false).resizable(false)
        .on_navigation(|url|matches!((url.scheme(),url.host_str()),
            ("tauri",Some("localhost"))|("http"|"https",Some("tauri.localhost")))&&
            url.port().is_none()&&url.username().is_empty()&&url.password().is_none()&&url.path()=="/ui/update-prompt.html")
        .build()?;
    let handle=app.clone();
    window.on_window_event(move|event|{
        match event {
            tauri::WindowEvent::CloseRequested{api,..} if matches!(menu_state(&handle),MenuState::Downloading(_))=>{
                api.prevent_close();
                if let Some(window)=handle.get_webview_window("update-prompt"){let _=window.hide();}
            }
            tauri::WindowEvent::Destroyed=>{
                let _=handle.state::<Update>().prompt.lock().unwrap().take();
            }
            _=>{}
        }
    });
    crate::placement::show(app,&window)?;
    Ok(window)
}
fn show(app:&AppHandle,prompt:Value)->(u64,oneshot::Receiver<bool>){
    let result=set(app,prompt);
    if let Ok(window)=window(app){let _=window.emit("prototype-update-prompt",payload(app));}
    else{let _=app.state::<Update>().prompt.lock().unwrap().take();}
    result
}
fn close(app:&AppHandle){
    if let Some(window)=app.get_webview_window("update-prompt"){let _=window.close();}
    let _=app.state::<Update>().prompt.lock().unwrap().take();
}
#[tauri::command]
pub fn update_reply(window:WebviewWindow,id:Option<u64>,choice:Option<bool>,background:Option<bool>)->Value{
    if window.label()!="update-prompt"{return Value::Null;}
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
        }
        return Value::Null;
    }
    if id.is_none()&&choice.is_none(){return payload(window.app_handle());}
    Value::Null
}
pub fn reveal(app:&AppHandle){
    let file=app.state::<Update>().last.lock().unwrap().clone();
    if let Some(path)=file.filter(|file|file.is_file()){let _=app.opener().reveal_item_in_dir(path);}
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
        set_menu_state(self.0, MenuState::Idle);
    }
}

pub async fn run(app:AppHandle){
    if !available(){return;}
    let state=app.state::<Update>();
    let Ok(_lease)=state.task.try_lock()else{if let Some(win)=app.get_webview_window("update-prompt"){let _=win.set_focus();}return;};
    let _menu_session = MenuSession(&app);
    set_menu_state(&app, MenuState::Checking);
    let report=|kind:&str,title:&str,message:&str|show(&app,contents(kind,title,message,"","",""));
    let feed=if let Some(base)=independent_feed(){Feed::Independent(base)}else{
        let accounts=app.state::<crate::accounts::Accounts>();
        if accounts.is_isolated(){
            let _=report("info","检查更新","本地联调环境不连接正式更新服务。").1.await;close(&app);return;
        }
        let Some((owner,token))=accounts.role_identity().and_then(|(owner,_)|accounts.role_token(&owner).map(|token|(owner,token))) else {
            let _=report("info","检查更新",SIGN_IN).1.await;close(&app);return;
        };
        Feed::Official{owner,token}
    };
    let Ok(client)=client()else{return;};
    let (_,mut dismissed)=show(&app,contents("info","检查更新","正在检查桌宠更新…","","",""));
    let outcome=match futures_util::future::select(Box::pin(check_feed(&client,&feed)),Box::pin(&mut dismissed)).await{
        futures_util::future::Either::Left((data,_))=>data,
        futures_util::future::Either::Right((_closed,pending))=>{drop(pending);close(&app);return;}
    };
    let release=match outcome{
        Ok(Some(data))=>data,
        Ok(None)=>{let _=report("info","已是最新版本",env!("CARGO_PKG_VERSION")).1.await;close(&app);return;},
        Err(message)=>{let _=report("warning","暂时无法检查更新",&message).1.await;close(&app);return;}
    };
    set_menu_state(&app, MenuState::AwaitingConfirmation);
    let (_,choice)=show(&app,contents("question","发现桌宠新版本",&format!("版本 {} 可以下载。",release.version),
        "下载完成后由你手动安装。",&release.notes,"下载更新"));
    if !matches!(choice.await,Ok(true)){close(&app);return;}
    if !feed.current_account(&app){
        let _=report("warning","无法下载","账号已切换，请重新检查更新。").1.await;close(&app);return;
    }
    let Ok(root)=app.path().download_dir().map(|p|p.join("醒酒器桌宠更新"))else{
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
            *state.last.lock().unwrap()=Some(file);
            let (_,choice)=show(&app,contents("question","下载完成","安装包已校验。","打开所在文件夹后，可自行安装。","","打开所在文件夹"));
            if matches!(choice.await,Ok(true)){reveal(&app);}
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
    fn update_menu_is_actionable_only_when_idle() {
        assert_eq!(MenuState::Idle.presentation(), ("检查更新…".into(), true));
        for state in [
            MenuState::Checking, MenuState::AwaitingConfirmation, MenuState::Downloading(0),
            MenuState::Downloading(43), MenuState::Downloading(99), MenuState::Finished, MenuState::Failed,
        ] {
            assert!(!state.presentation().1);
        }
        assert_eq!(MenuState::Downloading(0).presentation().0, "正在下载更新 · 0%");
        assert_eq!(MenuState::Downloading(43).presentation().0, "正在下载更新 · 43%");
        assert_eq!(MenuState::Downloading(99).presentation().0, "正在下载更新 · 99%");
    }

    const SAMPLE:&[u8]=b"fixture only; not an installer";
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
                assert!(!enabled);
                assert_eq!(title, format!("正在下载更新 · {n}%"));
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
