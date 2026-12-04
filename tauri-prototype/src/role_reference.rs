use crate::{accounts::Accounts, public_catalog, role_cache, roles::{builtin, Roles}, webp};
use image::{ImageFormat, ImageReader, Limits};
use serde_json::{json,Value};
use std::{io::{Cursor,Write}, path::Path};
use tauri::{Manager,WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

const ACTION_SKILL: &str = "https://github.com/giovan110109-blip/generate-giovan-pet-action/raw/refs/heads/main/generate-giovan-pet-action.zip";
const ROLE_SKILL: &str = "https://github.com/giovan110109-blip/generate-giovan-pet/raw/refs/heads/main/generate-giovan-pet.zip";

pub struct Frame {
    pub sheet: String,
    pub x: usize,
    pub y: usize,
    pub width: usize,
    pub height: usize,
}

pub fn frame(visual: &Value) -> Result<Frame,String> {
    if visual["id"] == "chibi-glasses" && visual.get("motions").is_none() {
        return Ok(Frame { sheet:"spritesheet.webp".into(), x:0,y:0,width:192,height:208 });
    }
    let error = "角色缺少有效的待机素材。";
    let number = |value: &Value,min,max| value.as_u64().filter(|v| (min..=max).contains(v)).map(|v|v as usize).ok_or(error);
    let idle = &visual["motions"]["idle"];
    let sheet = idle["sheet"].as_str().filter(|name| role_cache::sheet_name(name)).ok_or(error)?;
    let width = number(&visual["cellWidth"],1,512)?;
    let height = number(&visual["cellHeight"],1,512)?;
    let x = width * number(&idle["frames"][0],0,31)?;
    let y = height * number(&idle["row"],0,31)?;
    Ok(Frame {sheet:sheet.into(),x,y,width,height})
}

pub fn decode(bytes: &[u8]) -> Result<image::DynamicImage,String> {
    let dims = webp::dimensions(bytes).ok_or("待机图集不完整。")?;
    if bytes.len() > role_cache::SHEET_LIMIT { return Err("待机图集过大。".into()); }
    let mut reader = ImageReader::with_format(Cursor::new(bytes),ImageFormat::WebP);
    let mut limits = Limits::default();
    limits.max_image_width = Some(dims.0 as u32);
    limits.max_image_height = Some(dims.1 as u32);
    limits.max_alloc = Some(128 * 1024 * 1024);
    reader.limits(limits);
    let decoded = reader.decode().map_err(|_| "图集无法解码。")?;
    if (decoded.width() as usize,decoded.height() as usize) != dims { return Err("图集尺寸不一致。".into()); }
    Ok(decoded)
}

pub(crate) fn crop(frame: &Frame,bytes: &[u8])->Result<image::RgbaImage,String>{
    let source = decode(bytes)?;
    let (width,height) = (source.width() as usize,source.height() as usize);
    if frame.x + frame.width > width || frame.y + frame.height > height ||
        width % frame.width != 0 || height % frame.height != 0 { return Err("待机帧超出角色图集范围。".into()); }
    let cell = source.crop_imm(frame.x as u32,frame.y as u32,frame.width as u32,frame.height as u32).into_rgba8();
    if !cell.pixels().any(|p|p[3]==0) || !cell.pixels().any(|p|p[3]!=0) {
        return Err("待机帧为空或没有透明背景，无法生成参考图。".into());
    }
    Ok(cell)
}
pub(crate) fn png(frame: &Frame,bytes: &[u8]) -> Result<Vec<u8>,String> {
    let cell=crop(frame,bytes)?;
    let mut data = Cursor::new(Vec::new());
    cell.write_to(&mut data,ImageFormat::Png).map_err(|_|"参考图编码失败。")?;
    Ok(data.into_inner())
}

fn filename(name: &str,frame: &Frame) -> String {
    let safe: String = name.chars().map(|c|if c.is_control() || "<>:\"/\\|?*".contains(c) { ' ' } else { c }).take(40).collect();
    let stem = safe.trim().trim_end_matches('.');
    format!("{}-角色参考图-{}x{}.png", if stem.is_empty() { "桌宠" } else { stem }, frame.width,frame.height)
}

fn can_use(window: &WebviewWindow, owner: &str) -> bool {
    matches!(window.label(),"roles"|"actions") && window.app_handle().get_webview_window(window.label()).is_some() &&
        window.state::<Accounts>().role_identity().is_some_and(|record| record.0==owner)
}

fn persist(path: &Path, png: &[u8]) -> Result<(),String> {
    let message = |_| "保存参考图失败，请换个位置重试。".to_owned();
    let base = path.parent().ok_or("保存位置无效。")?;
    let mut temp = tempfile::Builder::new().prefix(".pet-role-reference-").tempfile_in(base).map_err(message)?;
    temp.write_all(png).map_err(message)?;
    temp.as_file().sync_all().map_err(message)?;
    temp.persist(path).map_err(|err| message(err.error))?;
    Ok(())
}

#[tauri::command]
pub async fn download_role_reference(window: WebviewWindow,source: String,id: String) -> Result<Value,String> {
    if !(window.label()=="roles" || (window.label()=="actions" && source=="local")) { return Err("请在角色或动作窗口操作。".into()); }
    let accounts=window.state::<Accounts>();
    let owner=accounts.role_identity().ok_or("请先登录桌宠。")?.0;
    let roles=window.state::<Roles>();
    let _operation=roles.pending.try_lock().map_err(|_|"请等待角色操作完成。")?;
    let (name,frame,bytes) = match source.as_str() {
        "local" => {
            if let Some(visual) = builtin(&id) {
                let chosen=frame(&visual)?;
                let path=if id=="chibi-glasses" { format!("assets/{}",chosen.sheet) }
                    else { format!("assets/roles/{id}/{}",chosen.sheet) };
                let bytes=window.app_handle().asset_resolver().get(path).ok_or("找不到角色待机图集。")?.bytes;
                (visual["displayName"].as_str().unwrap_or("桌宠").to_owned(),chosen,bytes)
            } else {
                let (manifest,_) = roles.cache.metadata(&id)?;
                let chosen=frame(&manifest)?;
                let bytes=roles.cache.sheet(&id,&chosen.sheet)?;
                (manifest["displayName"].as_str().unwrap_or("桌宠").to_owned(),chosen,bytes)
            }
        }
        "public" => {
            let (client,origin)=accounts.public_http();
            public_catalog::reference_material(client,origin,&id).await?
        }
        _ => return Err("未知角色来源。".into()),
    };
    if !can_use(&window,&owner) { return Ok(json!({"canceled":true})); }
    let label=filename(&name,&frame);
    let data=tauri::async_runtime::spawn_blocking(move || png(&frame,&bytes)).await
        .map_err(|_|"生成参考图失败。")??;
    if !can_use(&window,&owner) { return Ok(json!({"canceled":true})); }
    let (tx,rx)=tokio::sync::oneshot::channel();
    window.dialog().file().set_title("保存角色参考图").set_parent(&window)
        .set_file_name(label).add_filter("PNG 图片",&["png"]).save_file(move |path|{let _=tx.send(path);});
    let Some(path)=rx.await.map_err(|_|"无法选择保存位置。")? else {return Ok(json!({"canceled":true}));};
    if !can_use(&window,&owner) { return Ok(json!({"canceled":true})); }
    persist(&path.into_path().map_err(|_|"保存位置无效。")?,&data)?;
    Ok(json!({"canceled":false}))
}

#[tauri::command]
pub fn download_role_skill(window: WebviewWindow) -> Result<(),String> {
    if window.label() != "roles" || !window.state::<Accounts>().signed_in() { return Err("请在角色选择窗口登录后操作。".into()); }
    window.opener().open_url(ROLE_SKILL,None::<&str>).map_err(|_|"无法打开角色 Skill 下载链接。".into())
}

#[tauri::command]
pub fn download_action_skill(window:WebviewWindow)->Result<(),String>{
    if window.label()!="actions" || !window.state::<Accounts>().signed_in(){return Err("请登录后打开动作库。".into());}
    window.opener().open_url(ACTION_SKILL,None::<&str>).map_err(|_|"无法打开表情 Skill 下载链接。".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reference_preserves_original_cell_size_and_transparency() {
        let visual=builtin("chibi-glasses").unwrap();
        let frame=frame(&visual).unwrap();
        let image=png(&frame,include_bytes!("../../assets/spritesheet.webp")).unwrap();
        assert_eq!(&image[..8],b"\x89PNG\r\n\x1a\n");
        let decoded=image::load_from_memory_with_format(&image,ImageFormat::Png).unwrap().into_rgba8();
        assert_eq!(decoded.dimensions(),(192,208));
        assert!(decoded.pixels().any(|p|p[3]==0));
        assert!(decoded.pixels().any(|p|p[3]>0));
        assert!(filename("不/要:注入路径",&frame).ends_with("192x208.png"));
        assert!(!filename("不/要:注入路径",&frame).contains('/'));
    }
}
