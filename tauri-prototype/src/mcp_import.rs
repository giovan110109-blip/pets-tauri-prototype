use crate::{action_assets,role_cache,role_reference};
use serde_json::{json,Value};
use sha2::{Digest,Sha256};
use std::{collections::{BTreeMap,BTreeSet},path::Path,sync::{atomic::{AtomicU64,Ordering},Mutex},time::Duration};
use tauri::{AppHandle,Manager,WebviewUrl,WebviewWindow,WebviewWindowBuilder};
use tokio::sync::oneshot;

pub fn folder_name(value:&str)->bool{
    (1..=50).contains(&value.len())&&value.bytes().enumerate().all(|(index,b)|
        b.is_ascii_lowercase()||b.is_ascii_digit()||(index>0&&b==b'-'))
}
pub fn read_role(folder:&Path)->Result<role_cache::RolePackage,String>{
    let read=|name:&str,max:usize|crate::mcp_local::safe_read(&folder.join(name),max,false)
        .map_err(|_|"收件箱的角色素材不可读取。".to_owned());
    crate::mcp_local::source_directory(folder).map_err(|_|"请使用收件箱中的普通角色目录。")?;
    let mut manifest:Value=serde_json::from_slice(&read("pet.json",64*1024)?).map_err(|_|"角色配置无法读取。")?;
    let original=manifest["id"].as_str().filter(|id|folder_name(id)&&!role_cache::public_id(id)&&crate::roles::builtin(id).is_none())
        .ok_or("本机角色 ID 与内置或公开角色冲突。")?;
    let hash=Sha256::digest(original).iter().take(16).map(|b|format!("{b:02x}")).collect::<String>();
    let id=format!("local-{hash}");
    let motions=manifest["motions"].as_object().filter(|m|m.len()<=role_cache::MOTIONS.len()).ok_or("角色动作规格不正确。")?;
    let mut files=BTreeMap::new();
    let mut names=BTreeSet::new();
    let mut total=0;
    for motion in motions.values(){
        let sheet=motion["sheet"].as_str().filter(|n|role_cache::sheet_name(n)).ok_or("图集名称无效。")?;
        if names.insert(sheet){
            let bytes=read(sheet,role_cache::SHEET_LIMIT)?;
            total+=bytes.len();if total>role_cache::PACKAGE_LIMIT{return Err("角色素材包过大。".into());}
            files.insert(sheet.to_owned(),bytes);
        }
    }
    manifest["id"]=json!(id);
    let package=role_cache::validate_package(&id,manifest,files)?;
    for bytes in package.sheets.values(){role_reference::decode(bytes)?;}
    let idle=role_reference::frame(&package.manifest)?;
    let _=role_reference::crop(&idle,package.sheets.get(&idle.sheet).ok_or("缺少角色待机图。")?)?;
    Ok(package)
}
pub fn inspect_action(bytes:&[u8],width:usize,height:usize)->Result<usize,String>{
    let count=action_assets::inspect(bytes,width,height)?;
    let image=role_reference::decode(bytes)?.into_rgba8();
    for index in 0..count{
        let part=image::imageops::crop_imm(&image,(index*width) as u32,0,width as u32,height as u32);
        let pixels=part.to_image();
        let (mut visible,mut transparent)=(false,false);
        for pixel in pixels.pixels(){
            visible|=pixel[3]>24;transparent|=pixel[3]==0;
            if visible&&transparent{break;}
        }
        if !visible||!transparent{return Err(format!("第 {} 帧为空或没有透明背景。",index+1));}
    }
    Ok(count)
}
#[derive(Default)]
pub struct Confirm{state:Mutex<Option<(u64,Value,oneshot::Sender<bool>)>>,serial:AtomicU64}
struct PromptGuard(AppHandle,u64);
impl Drop for PromptGuard{
    fn drop(&mut self){
        let store=self.0.state::<Confirm>();
        let mut guard=store.state.lock().unwrap();
        if guard.as_ref().is_some_and(|(id,_,_)|*id==self.1){*guard=None;}
        drop(guard);
        if let Some(window)=self.0.get_webview_window("mcp-confirm"){let _=window.close();}
    }
}
pub async fn confirm(app:&AppHandle,title:&str,message:String,detail:String)->Result<bool,String>{
    let store=app.state::<Confirm>();
    let (sender,receiver)=oneshot::channel();
    let id=store.serial.fetch_add(1,Ordering::Relaxed)+1;
    {
        let mut slot=store.state.lock().unwrap();
        if slot.is_some()||app.get_webview_window("mcp-confirm").is_some(){return Err("请先处理当前确认。".into());}
        *slot=Some((id,json!({"id":id,"title":title,"message":message,"detail":detail,
            "type":"question","confirmLabel":"仅导入到本机"}),sender));
    }
    let _lock=PromptGuard(app.clone(),id);
    let window=WebviewWindowBuilder::new(app,"mcp-confirm",WebviewUrl::App("ui/feedback-window.html".into()))
        .title("确认本机导入 · 醒酒器桌宠").inner_size(390.,265.).decorations(false).transparent(true).shadow(false)
        .visible(false).skip_taskbar(true).resizable(false).on_navigation(|url|matches!((url.scheme(),url.host_str()),
            ("tauri",Some("localhost"))|("http"|"https",Some("tauri.localhost")))&&
            url.port().is_none()&&url.username().is_empty()&&url.password().is_none()&&url.path()=="/ui/feedback-window.html")
        .build().map_err(|_|"无法打开本机导入确认。")?;
    let handle=app.clone();
    window.on_window_event(move|event|{
        if matches!(event,tauri::WindowEvent::Destroyed){
            let shared=handle.state::<Confirm>();
            let mut slot=shared.state.lock().unwrap();
            if slot.as_ref().is_some_and(|(key,_,_)|*key==id){*slot=None;}
        }
    });
    crate::placement::show(app,&window).map_err(|_|"无法打开本机导入确认。")?;
    Ok(matches!(tokio::time::timeout(Duration::from_secs(100),receiver).await,Ok(Ok(true))))
}
#[tauri::command]
pub fn mcp_confirm(window:WebviewWindow,id:Option<u64>,approved:Option<bool>)->Value{
    if window.label()!="mcp-confirm"{return Value::Null;}
    let store=window.state::<Confirm>();let mut slot=store.state.lock().unwrap();
    if let (Some(id),Some(agree))=(id,approved){
        if slot.as_ref().is_some_and(|(key,_,_)|*key==id){
            if let Some((_,_,result))=slot.take(){let _=result.send(agree);}
        }
        return Value::Null;
    }
    if id.is_none()&&approved.is_none(){return slot.as_ref().map(|(_,view,_)|view.clone()).unwrap_or(Value::Null);}
    Value::Null
}
#[cfg(test)]
mod tests{
    use super::*;
    use image::ImageEncoder;
    #[test]
    fn rejects_traversal_and_empty_or_opaque_action_cells(){
        assert!(!folder_name("../role"));assert!(!folder_name("猫"));assert!(folder_name("new-cat"));
        let mut image=image::RgbaImage::new(4,2);image.put_pixel(1,1,image::Rgba([1,2,3,255]));
        let encode=|sprite:&image::RgbaImage|{
            let mut bytes=Vec::new();image::codecs::webp::WebPEncoder::new_lossless(&mut bytes)
                .write_image(sprite.as_raw(),4,2,image::ExtendedColorType::Rgba8).unwrap();bytes
        };
        assert!(inspect_action(&encode(&image),2,2).unwrap_err().contains("第 2 帧"));
        image.put_pixel(3,1,image::Rgba([1,2,3,255]));
        assert_eq!(inspect_action(&encode(&image),2,2).unwrap(),2);
    }
    #[test]
    fn private_action_cannot_be_seen_by_the_other_account_or_written_after_cancel(){
        let data=tempfile::tempdir().unwrap();
        let store=action_assets::Actions::new(Some(data.path().join("actions"))).unwrap();
        let owner="aaaaaaaaaaaaaaaaaaaaaaaa";
        let other="bbbbbbbbbbbbbbbbbbbbbbbb";
        let id="aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
        let mut image=image::RgbaImage::new(2,2);
        image.put_pixel(1,1,image::Rgba([1,2,3,255]));
        let mut bytes=Vec::new();
        image::codecs::webp::WebPEncoder::new_lossless(&mut bytes).write_image(image.as_raw(),2,2,image::ExtendedColorType::Rgba8).unwrap();
        let install=|ok|store.install_private(owner,"jingjing",id,"本机动作",90,2,2,1,bytes.clone(),||ok);
        assert!(install(false).is_err());
        assert!(store.owned_row(owner,"jingjing",id).is_err());
        assert!(install(true).is_ok());
        assert!(store.owned_visual(owner,"jingjing",id).is_ok());
        assert!(store.owned_row(other,"jingjing",id).is_err());
        assert!(store.row("jingjing",id).is_err());
    }
    #[test]
    fn local_role_install_does_not_fake_public_marker_or_overwrite(){
        let root=tempfile::tempdir().unwrap();
        let source=root.path().join("cat");std::fs::create_dir(&source).unwrap();
        let idle=json!({"sheet":"spritesheet.webp","row":0,"frames":[0],"delayMs":90});
        let json=json!({"id":"new-cat","displayName":"本机猫","cellWidth":192,"cellHeight":208,
            "motions":{"idle":idle,"runLeft":idle,"runRight":idle}});
        std::fs::write(source.join("pet.json"),json.to_string()).unwrap();
        std::fs::write(source.join("spritesheet.webp"),include_bytes!("../../assets/spritesheet.webp")).unwrap();
        let role=read_role(&source).unwrap();
        let id=role.manifest["id"].as_str().unwrap().to_owned();
        assert!(role_cache::local_id(&id));
        let cache=role_cache::RoleCache::new(Some(root.path().join("store"))).unwrap();
        cache.install_local(&id,role).unwrap();
        let (_,marker)=cache.metadata(&id).unwrap();assert!(marker.asset.is_empty());
        assert_eq!(cache.list()[0]["publicCache"],false);
        assert!(cache.install_local(&id,read_role(&source).unwrap()).is_err());
    }
}

#[derive(Default)]
pub struct Toast{
    item:Mutex<Option<(u64,Value)>>,
    serial:AtomicU64,
}
// Existing feedback renderer with a short-lived, non-focusable native overlay.
pub fn toast(app:&AppHandle,message:&str,variant:&str){
    use tauri::{Emitter,PhysicalPosition,PhysicalSize};
    let Some(pet)=app.get_webview_window("pet").filter(|p|p.is_visible().unwrap_or(false))else{return;};
    let Some(monitor)=pet.current_monitor().ok().flatten()else{return;};
    let Ok(pos)=pet.outer_position()else{return;};let Ok(size)=pet.outer_size()else{return;};
    let work=monitor.work_area();let dpi=monitor.scale_factor();
    let width=((346.*dpi).round() as u32).min(work.size.width);
    let height=((160.*dpi).round() as u32).min(work.size.height);
    let x=(pos.x+size.width as i32/2-width as i32/2).clamp(work.position.x,work.position.x+(work.size.width-width) as i32);
    let top=pos.y-height as i32;
    let y=if top>=work.position.y{top}else{pos.y};
    let y=y.clamp(work.position.y,work.position.y+(work.size.height-height) as i32);
    let state=app.state::<Toast>();let seq=state.serial.fetch_add(1,Ordering::Relaxed)+1;
    let data=json!({"id":seq,"message":message.chars().take(160).collect::<String>(),"variant":variant});
    *state.item.lock().unwrap()=Some((seq,data.clone()));
    let builder=||WebviewWindowBuilder::new(app,"desktop-feedback",WebviewUrl::App("ui/feedback-window.html".into()))
        .title("醒酒器桌宠提示").inner_size(346.,160.).visible(false).focused(false).focusable(false)
        .decorations(false).transparent(true).always_on_top(true).resizable(false).skip_taskbar(true).shadow(false)
        .on_navigation(|url|matches!((url.scheme(),url.host_str()),("tauri",Some("localhost"))|("http"|"https",Some("tauri.localhost")))&&
            url.port().is_none()&&url.username().is_empty()&&url.password().is_none()&&url.path()=="/ui/feedback-window.html")
        .build();
    if let Ok(win)=app.get_webview_window("desktop-feedback").map(Ok).unwrap_or_else(builder){
        let _=win.set_ignore_cursor_events(true);
        let _=win.set_position(PhysicalPosition::new(x,y));let _=win.set_size(PhysicalSize::new(width,height));
        let _=win.emit("prototype-desktop-toast",data);
        let _=win.show();
    }
    let handle=app.clone();
    let ms=if variant=="success"{1750}else{2600};
    tauri::async_runtime::spawn(async move{
        tokio::time::sleep(Duration::from_millis(ms)).await;
        let state=handle.state::<Toast>();
        let mut guard=state.item.lock().unwrap();
        if guard.as_ref().is_some_and(|(key,_)|*key==seq){
            *guard=None;
            drop(guard);
            if let Some(win)=handle.get_webview_window("desktop-feedback"){let _=win.close();}
        }
    });
}
#[tauri::command]
pub fn desktop_toast(window:WebviewWindow)->Value{
    if window.label()!="desktop-feedback"{return Value::Null;}
    window.state::<Toast>().item.lock().unwrap().as_ref().map(|(_,item)|item.clone()).unwrap_or(Value::Null)
}
