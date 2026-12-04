// Tauri updates must never accept an installer from the earlier Electron channel.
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
async fn check_feed(client:&Client,base:&Url)->Result<Option<Release>,String>{
    let (os,arch,ext)=system();
    let url=base.join(&format!("{os}/{arch}/latest.json")).map_err(|_|"更新地址无效。")?;
    let response=client.get(url).timeout(Duration::from_secs(20)).header("accept-encoding","identity")
        .header("cache-control","no-store").send().await.map_err(|_|"无法连接桌宠更新服务。")?;
    if response.status()==reqwest::StatusCode::NOT_FOUND{return Ok(None);}
    if response.status()!=reqwest::StatusCode::OK{return Err(format!("更新服务返回 HTTP {}。",response.status().as_u16()));}
    let bytes=crate::accounts::bounded(response,MAX_MANIFEST).await.map_err(|e|e.message)?;
    let data=serde_json::from_slice(&bytes).map_err(|_|"更新清单格式无效。")?;
    let release=manifest(&data,os,arch,ext)?;
    Ok((version(&release.version)>version(env!("CARGO_PKG_VERSION"))).then_some(release))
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
async fn download(client:&Client,base:&Url,release:&Release,root:&Path,mark:bool,
    mut progress:impl FnMut(u64))->Result<PathBuf,String>{
    let (os,arch,_)=system();
    let url=base.join(&format!("{os}/{arch}/{}",release.file)).map_err(|_|"安装包地址无效。")?;
    let mut response=client.get(url).timeout(Duration::from_secs(600)).header("accept-encoding","identity")
        .header("cache-control","no-store").send().await.map_err(|_|"无法连接安装包下载服务。")?;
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

struct Prompt{id:u64,view:Value,choice:oneshot::Sender<bool>}
#[derive(Default)]
pub struct Update{
    task:AsyncMutex<()>,prompt:Mutex<Option<Prompt>>,last:Mutex<Option<PathBuf>>,serial:AtomicU64,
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
        if matches!(event,tauri::WindowEvent::Destroyed){
            let _=handle.state::<Update>().prompt.lock().unwrap().take();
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
pub fn update_reply(window:WebviewWindow,id:Option<u64>,choice:Option<bool>)->Value{
    if window.label()!="update-prompt"{return Value::Null;}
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
pub async fn inform(app:&AppHandle,title:&str,body:&str){
    let update=app.state::<Update>();
    let Ok(_keep)=update.task.try_lock()else{return;};
    let _=show(app,contents("info",title,body,"","","")).1.await;
    close(app);
}
fn configured_feed()->Option<Url>{
    option_env!("PETS_TAURI_UPDATE_FEED").and_then(|value|base(value,false))
}
pub fn available()->bool { configured_feed().is_some() }
pub async fn run(app:AppHandle){
    let Some(feed)=configured_feed() else { return; };
    let state=app.state::<Update>();
    let Ok(_lease)=state.task.try_lock()else{if let Some(win)=app.get_webview_window("update-prompt"){let _=win.set_focus();}return;};
    let report=|kind:&str,title:&str,message:&str|show(&app,contents(kind,title,message,"","",""));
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
    let (_,choice)=show(&app,contents("question","发现桌宠新版本",&format!("版本 {} 可以下载。",release.version),
        "下载完成后由你手动安装。",&release.notes,"下载更新"));
    if !matches!(choice.await,Ok(true)){close(&app);return;}
    let Ok(root)=app.path().download_dir().map(|p|p.join("醒酒器桌宠更新"))else{
        let _=report("warning","无法下载","找不到本机下载目录。").1.await;close(&app);return;
    };
    let (id,mut cancel)=show(&app,contents("info","正在下载更新","0%","点关闭或按 Esc 可取消下载。","",""));
    let update=|percent|{
        let mut slot=state.prompt.lock().unwrap();
        if let Some(p)=slot.as_mut().filter(|p|p.id==id){p.view["message"]=json!(format!("{percent}%"));}
        drop(slot);
        if let Some(w)=app.get_webview_window("update-prompt"){let _=w.emit("prototype-update-prompt",payload(&app));}
    };
    let finished=match futures_util::future::select(Box::pin(download(&client,&feed,&release,&root,true,update)),Box::pin(&mut cancel)).await{
        futures_util::future::Either::Left((result,_))=>result,
        futures_util::future::Either::Right((_cancel,pending))=>{drop(pending);close(&app);return;}
    };
    match finished{
        Ok(file)=>{
            *state.last.lock().unwrap()=Some(file);
            let (_,choice)=show(&app,contents("question","下载完成","安装包已校验。","打开所在文件夹后，可自行安装。","","打开所在文件夹"));
            if matches!(choice.await,Ok(true)){reveal(&app);}
        },
        Err(message)=>{let _=report("warning","下载未完成",&message).1.await;}
    }
    close(&app);
}

#[cfg(test)]
mod tests{
    use super::*;
    const SAMPLE:&[u8]=b"fixture only; not an installer";
    fn release(sha:&str)->Value{
        let (os,arch,ext)=system();
        let file=format!("Pets-Tauri-0.1.1-{os}-{arch}.{ext}");
        json!({"channel":CHANNEL,"platform":os,"arch":arch,"version":"0.1.1","path":file,
            "sha512":sha,"files":[{"url":file,"sha512":sha,"size":SAMPLE.len()}]})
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
        let url=base(&format!("http://{}/updates/tauri-prototype/",listener.local_addr().unwrap()),true).unwrap();
        let metadata=release(&STANDARD.encode(Sha512::digest(SAMPLE)));
        let service=thread::spawn(move||{
            for index in 0..3{
                let(mut s,_)=listener.accept().unwrap();s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
                let mut bytes=[0;4096];let n=s.read(&mut bytes).unwrap();
                let request=String::from_utf8_lossy(&bytes[..n]);
                assert!(request.starts_with("GET /updates/tauri-prototype/"));
                assert!(!request.to_ascii_lowercase().contains("authorization:"));
                let response=if index==0{assert!(request.contains("latest.json"));metadata.to_string().into_bytes()}
                    else{assert!(request.contains("Pets-Tauri-0.1.1"));SAMPLE.to_vec()};
                write!(s,"HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",response.len()).unwrap();
                s.write_all(&response).unwrap();
            }
        });
        tauri::async_runtime::block_on(async {
            let client=client().unwrap();let mut release=check_feed(&client,&url).await.unwrap().unwrap();
            let mut progress=vec![];
            let saved=download(&client,&url,&release,root.path(),false,|n|progress.push(n)).await.unwrap();
            assert_eq!(fs::read(saved).unwrap(),SAMPLE);assert_eq!(progress.last(),Some(&99));
            release.digest=[0;64];
            assert!(download(&client,&url,&release,root.path(),false,|_|{}).await.is_err());
            assert_eq!(fs::read_dir(root.path()).unwrap().count(),1);
        });
        service.join().unwrap();
    }
}
