use crate::{accounts::Accounts,chat,public_catalog::asset_id,role_cache,role_reference::{self,Frame},roles::{self,Roles},social};
use base64::{engine::general_purpose::STANDARD,Engine};
use chrono::{DateTime,Utc};
use image::{ImageEncoder,RgbaImage,imageops::{self,FilterType}};
use reqwest::Method;
use serde_json::{json,Value};
use std::{collections::{BTreeMap,HashSet,VecDeque},sync::Mutex,time::{Duration,Instant}};
use tauri::{AppHandle,Emitter,Manager,WebviewWindow,WebviewUrl,WebviewWindowBuilder};
use tokio::sync::Notify;
const LEGACY_ART_LIMIT:usize=180_000;
const VISIT_ART_LIMIT:usize=360_000;
pub(crate) fn advertised_art_limit(capabilities:&Value)->usize{
    capabilities["visitArtMaxBytes"].as_u64().and_then(|size|usize::try_from(size).ok())
        .filter(|size|*size>=LEGACY_ART_LIMIT)
        .map_or(LEGACY_ART_LIMIT, |size| size.min(VISIT_ART_LIMIT))
}
const PREFIX:&str="data:image/webp;base64,";
const W:u32=192;
const H:u32=208;
const MAX_AGE:i64=120_000;

fn webp_data(value:&Value,dims:(usize,usize),limit:usize)->Option<String>{
    let url=value.as_str()?;
    let encoded=url.strip_prefix(PREFIX)?;
    if encoded.len()>limit.div_ceil(3)*4||encoded.len()%4!=0{return None;}
    let bytes=STANDARD.decode(encoded).ok()?;
    (bytes.len()<=limit&&crate::webp::dimensions(&bytes)==Some(dims)).then(||url.into())
}
fn encode(image:&RgbaImage,limit:usize)->Option<String>{
    let mut data=Vec::new();
    image::codecs::webp::WebPEncoder::new_lossless(&mut data).write_image(image.as_raw(),image.width(),image.height(),
        image::ExtendedColorType::Rgba8).ok()?;
    (data.len()<=limit).then(||format!("{PREFIX}{}",STANDARD.encode(data)))
}
fn snapshot(value:&Value)->Option<String>{
    if let Some(data)=webp_data(value,(192,208),LEGACY_ART_LIMIT){return Some(data);}
    let url=value.as_str()?;
    if !social::valid_photo_frame(url){return None;}
    let bytes=STANDARD.decode(url.strip_prefix("data:image/png;base64,")?).ok()?;
    let image=image::load_from_memory_with_format(&bytes,image::ImageFormat::Png).ok()?.into_rgba8();
    encode(&image,LEGACY_ART_LIMIT)
}
fn is_cell_visible(image:&RgbaImage)->bool{image.pixels().any(|p|p[3]>24)&&image.pixels().any(|p|p[3]==0)}
fn fitted(cell:RgbaImage,flip:bool)->Option<RgbaImage>{
    if !is_cell_visible(&cell){return None;}
    let sample=|width,height|{
        let ratio=(f64::from(W)/f64::from(width)).min(f64::from(H)/f64::from(height));
        ((f64::from(width)*ratio).round() as u32,(f64::from(height)*ratio).round() as u32)
    };
    let (w,h)=sample(cell.width(),cell.height());
    let cell=if (w,h)==cell.dimensions(){cell}else{imageops::resize(&cell,w,h,FilterType::Triangle)};
    let cell=if flip{imageops::flip_horizontal(&cell)}else{cell};
    let mut exact=RgbaImage::new(W,H);
    imageops::overlay(&mut exact,&cell,i64::from((W-w)/2),i64::from(H-h));
    Some(exact)
}
fn crop(source:&RgbaImage,frame:&Frame)->Option<RgbaImage>{
    let (x,y,w,h)= (frame.x as u32,frame.y as u32,frame.width as u32,frame.height as u32);
    if x.checked_add(w)?>source.width()||y.checked_add(h)?>source.height(){return None;}
    Some(imageops::crop_imm(source,x,y,w,h).to_image())
}
fn load(app:&AppHandle,role:&str,name:&str)->Option<RgbaImage>{
    if !role_cache::sheet_name(name){return None;}
    let bytes=if roles::builtin(role).is_some(){
        let path=if role=="chibi-glasses"{format!("assets/{name}")}else{format!("assets/roles/{role}/{name}")};
        app.asset_resolver().get(path)?.bytes
    }else{app.state::<Roles>().cache.sheet(role,name).ok()?};
    Some(role_reference::decode(&bytes).ok()?.into_rgba8())
}
fn pack(idle:&RgbaImage,right:Option<Vec<RgbaImage>>,left:Option<Vec<RgbaImage>>,gesture:Option<Vec<RgbaImage>>,limit:usize)->Option<String>{
    let right_frames=right.as_ref().or(left.as_ref());
    let left_frames=left.as_ref().or(right.as_ref());
    let mut tile=RgbaImage::new(W*4,H*3);
    for i in 0..12{
        let source=match i{
            0..=3=>right_frames.and_then(|v|v.get(i)).map(|im|(im,right.is_none())),
            4..=7=>left_frames.and_then(|v|v.get(i-4)).map(|im|(im,left.is_none())),
            9..=11=>gesture.as_ref().and_then(|v|v.get(i-9)).map(|im|(im,false)),
            _=>None
        };
        let rendered=source.and_then(|(frame,mirror)|fitted(frame.clone(),mirror)).or_else(||fitted(idle.clone(),false))?;
        imageops::replace(&mut tile,&rendered,(i%4) as i64*i64::from(W),(i/4) as i64*i64::from(H));
    }
    if let Some(data)=encode(&tile,limit){return Some(data);}
    // Keep a small transparent tile on older services with a strict JSON size limit.
    // Only quantize the outbound clip like the previous lossy encoder, not the local sprite.
    for bits in [1_u8,2,3]{
        let mask=255_u8<<bits;
        let mut candidate=tile.clone();
        for pixel in candidate.pixels_mut(){
            for i in 0..3{pixel[i]&=mask;if pixel[3]==0{pixel[i]=0;}}
        }
        if let Some(data)=encode(&candidate,limit){return Some(data);}
    }
    // Feature and transport compatibility: keep cells 192x208, with the same
    // screen footprint and original frame count. Only this visit copy is simplified.
    let original_runs = has_distinct_run(&tile);
    for (percent, rgb_levels, alpha_levels) in [(100,15,255),(87,15,255),(75,15,31),(62,7,15)] {
        let candidate = compact_visit_copy(&tile,percent,rgb_levels,alpha_levels);
        if original_runs && !has_distinct_run(&candidate){continue;}
        if let Some(data)=encode(&candidate,limit){return Some(data);}
    }
    None
}
fn compact_visit_copy(tile:&RgbaImage,percent:u32,rgb_levels:u16,alpha_levels:u16)->RgbaImage{
    let mut result=RgbaImage::new(W*4,H*3);
    let step=|channel:u8,levels:u16|->u8{
        let q=(u16::from(channel)*levels+127)/255;
        ((q*255+levels/2)/levels) as u8
    };
    for i in 0..12{
        let (x,y)=((i%4)*W,(i/4)*H);
        let mut cell=imageops::crop_imm(tile,x,y,W,H).to_image();
        if percent<100{
            let small=imageops::resize(&cell,W*percent/100,H*percent/100,FilterType::Triangle);
            cell=imageops::resize(&small,W,H,FilterType::Triangle);
        }
        for p in cell.pixels_mut(){
            let alpha=step(p[3],alpha_levels);
            p[3]=alpha;
            for channel in &mut p.0[..3]{*channel=if alpha==0{0}else{step(*channel,rgb_levels)};}
        }
        imageops::replace(&mut result,&cell,i64::from(x),i64::from(y));
    }
    result
}
fn has_distinct_run(tile:&RgbaImage)->bool{
    let cell=|col:u32,row:u32|imageops::crop_imm(tile,col*W,row*H,W,H).to_image();
    let idle=cell(0,2);
    (0..2).all(|row|{
        let frames=(0..4).map(|col|cell(col,row)).filter(|frame|frame!=&idle&&is_cell_visible(frame)).collect::<Vec<_>>();
        frames.first().is_some_and(|first|frames.iter().skip(1).any(|next|next!=first))
    })
}
pub fn tile(app:&AppHandle,role:&str,offer:Option<Value>,limit:usize)->Option<String>{
    let mut visual=app.state::<Roles>().visual(role).ok()?;
    let idle=role_reference::frame(&visual).ok()?;
    if role=="chibi-glasses"&&visual["motions"].is_null(){
        visual["motions"]=json!({
            "runRight":{"sheet":idle.sheet,"row":1,"frames":[0,1,2,3,4,5,6,7]},
            "runLeft":{"sheet":idle.sheet,"row":2,"frames":[0,1,2,3,4,5,6,7]},
            "wave":{"sheet":idle.sheet,"row":3,"frames":[0,1,2,1,2,1,0]}
        });
    }
    let mut sheets=BTreeMap::new();
    sheets.insert(idle.sheet.clone(),load(app,role,&idle.sheet)?);
    let frame=crop(sheets.get(&idle.sheet)?,&idle)?;
    let mut clip=|name:&str,count:usize|->Option<Vec<RgbaImage>>{
        let motion=&visual["motions"][name];
        let sheet=motion["sheet"].as_str()?.to_owned();
        let row=motion["row"].as_u64().filter(|row|*row<=31)? as usize;
        let frames=motion["frames"].as_array().filter(|frames|!frames.is_empty()&&frames.len()<=32)?;
        if !sheets.contains_key(&sheet){sheets.insert(sheet.clone(),load(app,role,&sheet)?);}
        let image=sheets.get(&sheet)?;
        (0..count).map(|i|{
            let col=frames[i*frames.len()/count].as_u64().filter(|c|*c<=31)? as usize;
            crop(image,&Frame{sheet:sheet.clone(),x:col*idle.width,y:row*idle.height,width:idle.width,height:idle.height})
        }).collect()
    };
    let right=clip("runRight",4);let left=clip("runLeft",4);
    let offered=offer.and_then(|data|{
        if data["roleId"]!=role{return None;}
        let bytes=STANDARD.decode(data["imageUrl"].as_str()?.strip_prefix(PREFIX)?).ok()?;
        let image=role_reference::decode(&bytes).ok()?.into_rgba8();
        let width=data["frameWidth"].as_u64()? as usize;let height=data["frameHeight"].as_u64()? as usize;
        let count=data["frameCount"].as_u64().filter(|count|(1..=60).contains(count))? as usize;
        (0..3).map(|index|crop(&image,&Frame{sheet:String::new(),width,height,x:index*count/3*width,y:0})).collect()
    });
    pack(&frame,right,left,offered.or_else(||clip("wave",3)),limit.min(VISIT_ART_LIMIT))
}
pub fn flower_offer(name:&str)->bool{
    let normalized:String=name.chars().filter(|ch|!ch.is_whitespace()&&*ch!='_'&&*ch!='-').flat_map(|ch|ch.to_lowercase()).collect();
    matches!(normalized.as_str(),"献花"|"递花"|"送花"|"献花动作"|"递花动作"|"送花动作"|"offerflower"|"giveflower"|"floweroffer")
}
fn role_vis(valid:&Value)->Option<(&str,Option<String>,Option<String>)>{
    let role=valid["roleId"].as_str()?;
    let art=webp_data(&valid["visitArt"],(768,624),VISIT_ART_LIMIT);
    let frame=snapshot(&valid["roleFrame"]);
    (roles::builtin(role).is_some()||role=="local-custom"&&(art.is_some()||frame.is_some())).then_some((role,art,frame))
}
#[derive(Default)]
struct State{
    current:Option<(u64,Value)>,seq:u64,token:Option<String>,floor:Option<i64>,epoch:u64,
    seen:HashSet<String>,order:VecDeque<String>,pending:bool, last:Option<Instant>,
}
#[derive(Default)]
pub struct Visitor{state:Mutex<State>,wake:Notify}
impl Visitor{
    fn seen(state:&mut State,id:&str)->bool{
        if !state.seen.insert(id.into()){return true;}
        state.order.push_back(id.into());
        if state.order.len()>1024{if let Some(id)=state.order.pop_front(){state.seen.remove(&id);}}
        false
    }
    fn scope(state:&mut State,token:&str){
        if state.token.as_deref()!=Some(token){
            *state=State{token:Some(token.into()),seq:state.seq,epoch:state.epoch.wrapping_add(1),..State::default()};
        }
    }
}
fn current_token(app:&AppHandle)->Option<String>{
    let accounts=app.state::<Accounts>();
    let (owner,_)=accounts.role_identity()?;
    accounts.role_token(&owner)
}
pub fn clear(app:&AppHandle){
    if let Some(window)=app.get_webview_window("visitor"){let _=window.close();}
    app.state::<Visitor>().state.lock().unwrap().current=None;
}
pub fn recover(app:&AppHandle){
    let store=app.state::<Visitor>();
    {
        let mut state=store.state.lock().unwrap();
        state.pending=false;
        state.epoch=state.epoch.wrapping_add(1);
        state.floor=Some(Utc::now().timestamp_millis());
    }
    clear(app);
}
pub fn signal(app:&AppHandle,token:&str,floor:Option<i64>,force:bool){
    let store=app.state::<Visitor>();let mut state=store.state.lock().unwrap();
    Visitor::scope(&mut state,token);
    state.floor=floor;
    if force||state.last.is_none_or(|last|last.elapsed()>=Duration::from_secs(60)){
        state.pending=true;
        store.wake.notify_one();
    }
}
#[derive(Debug, PartialEq, Eq)]
pub enum PlayFailure { Retry(&'static str), Unavailable(&'static str) }
impl PlayFailure {
    pub fn message(&self)->&'static str {
        match self {Self::Retry(message)|Self::Unavailable(message)=>message}
    }
}
pub fn play(app:&AppHandle,token:&str,item:&Value,phase:&str)->Result<(),PlayFailure>{
    use PlayFailure::{Retry,Unavailable};
    if current_token(app).as_deref()!=Some(token){
        return Err(Unavailable("账号已切换，请重新打开互动。"));
    }
    if app.get_webview_window("visitor").is_some(){
        return Err(Retry("桌宠正在忙，请稍后再看。"));
    }
    let pet=app.get_webview_window("pet").filter(|p|p.is_visible().unwrap_or(false)).ok_or(Retry("请先显示桌宠。"))?;
    if app.get_webview_window("bubble").is_some_and(|window|window.is_visible().unwrap_or(false)){
        return Err(Retry("桌宠正在处理提醒，请稍后再看。"));
    }
    let (role,art,frame)=role_vis(item).ok_or(Unavailable("这次串门的角色素材暂不可用，不会换成默认角色。"))?;
    let monitor=pet.current_monitor().ok().flatten().ok_or(Retry("无法读取当前屏幕。"))?;
    let area=monitor.work_area();let dpi=monitor.scale_factor();
    let pos=pet.outer_position().map_err(|_|Retry("桌宠位置不可用。"))?;
    let bounds=pet.outer_size().map_err(|_|Retry("桌宠位置不可用。"))?;
    let store=app.state::<Visitor>();
    let mut state=store.state.lock().unwrap();
    Visitor::scope(&mut state,token);
    if state.current.is_some(){return Err(Retry("桌宠正在忙，请稍后再看。"));}
    state.seq=state.seq.wrapping_add(1);let seq=state.seq;
    state.current=Some((seq,json!({"id":item["id"],"roleId":role,"roleFrame":frame,"visitArt":art,"phase":phase,
        "targetX":(f64::from(pos.x-area.position.x)+f64::from(bounds.width)/2.)/dpi,
        "targetY":(f64::from(pos.y-area.position.y)+f64::from(bounds.height))/dpi-7.})));
    drop(state);
    open_overlay(app,seq,area.position,area.size)
}
fn open_overlay(app:&AppHandle,seq:u64,position:tauri::PhysicalPosition<i32>,size:tauri::PhysicalSize<u32>)->Result<(),PlayFailure>{
    use PlayFailure::Unavailable;
    let store=app.state::<Visitor>();
    let win=WebviewWindowBuilder::new(app,"visitor",WebviewUrl::App("ui/pet-visitor.html".into()))
        .title("醒酒器 · 桌宠串门").visible(false).focused(false).focusable(false).decorations(false)
        .transparent(true).shadow(false).resizable(false).skip_taskbar(true).always_on_top(true)
        .visible_on_all_workspaces(true)
        .on_navigation(|url|matches!((url.scheme(),url.host_str()),
            ("tauri",Some("localhost"))|("http"|"https",Some("tauri.localhost")))&&
            url.port().is_none()&&url.username().is_empty()&&url.password().is_none()&&url.path()=="/ui/pet-visitor.html")
        .build();
    let Ok(win)=win else{
        store.state.lock().unwrap().current=None;
        return Err(Unavailable("无法打开串门动画。"));
    };
    #[cfg(target_os = "macos")]
    crate::mac_spaces::configure_overlay(&win);
    if win.set_ignore_cursor_events(true).is_err()||win.set_size(size).is_err()||win.set_position(position).is_err(){
        clear(app);
        return Err(Unavailable("无法显示桌面动画。"));
    }
    let handle=app.clone();
    tauri::async_runtime::spawn(async move{
        tokio::time::sleep(Duration::from_secs(5)).await;
        if handle.state::<Visitor>().state.lock().unwrap().current.as_ref().is_some_and(|(id,_)|*id==seq){
            clear(&handle);
        }
    });
    Ok(())
}
fn football_overlay(pet:&WebviewWindow,incoming:bool,variant:u8,head:Option<[f64;3]>,revision:Option<u32>,returned:bool)->bool{
    let app=pet.app_handle();
    let Some(token)=current_token(app) else{return false;};
    if !pet.is_visible().unwrap_or(false)||app.get_webview_window("visitor").is_some(){return false;}
    let (Ok(Some(monitor)),Ok(pos),Ok(bounds))=(pet.current_monitor(),pet.outer_position(),pet.outer_size()) else{return false;};
    let area=monitor.work_area();
    let dpi=monitor.scale_factor();
    let scale=(f64::from(bounds.width)/dpi/176.).clamp(0.75,2.);
    let origin_x=(f64::from(pos.x)-f64::from(area.position.x))/dpi;
    let origin_y=(f64::from(pos.y)-f64::from(area.position.y))/dpi;
    let store=app.state::<Visitor>();
    let mut state=store.state.lock().unwrap();
    if state.current.is_some(){return false;}
    Visitor::scope(&mut state,&token);
    state.seq=state.seq.wrapping_add(1);
    let seq=state.seq;
    let head=head.filter(|[x,y,r]| incoming && (0. ..=176.).contains(x) && (0. ..=106.).contains(y) &&
        (5. ..=38.).contains(r)).map(|[x,y,r]|[origin_x+x*scale,origin_y+y*scale,r*scale]);
    state.current=Some((seq,json!({"head":head,"football":true,"incoming":incoming,"variant":variant.min(3),"revision":revision,"returned":returned,"targetX":origin_x+128.5*scale,
        "targetY":origin_y+136.5*scale,"ballSize":35.*scale})));
    drop(state);
    open_overlay(app,seq,area.position,area.size).is_ok()
}
#[tauri::command]
pub async fn visitor_control(window:WebviewWindow,action:String,football_variant:Option<u8>,football_head:Option<[f64;3]>,football_revision:Option<u32>,football_returned:Option<bool>)->Value{
    if window.label()=="pet"{
        return match action.as_str(){
            "football-in"=>json!(football_overlay(&window,true,football_variant.unwrap_or(1),football_head,football_revision,football_returned.unwrap_or(false))),
            "football-out"=>json!(football_overlay(&window,false,football_variant.unwrap_or(0),None,football_revision,false)),
            _=>Value::Null,
        };
    }
    if window.label()!="visitor"{return Value::Null;}
    let store=window.state::<Visitor>();
    match action.as_str(){
        "current"=>{
            let data=store.state.lock().unwrap().current.clone();
            if let Some((_,value))=data{
                if window.get_webview_window("pet").is_some_and(|pet|pet.is_visible().unwrap_or(false)){
                    let _=window.show();
                    return value;
                }
            }
        },
        "football-contact"=>{
            let mut state=store.state.lock().unwrap();
            if let Some((_,data))=state.current.as_mut(){
                if data["football"]==true && data["incoming"]==false && data["contactEmitted"]!=true{
                    data["contactEmitted"]=json!(true);
                    if let Some(pet)=window.get_webview_window("pet").filter(|pet|pet.is_visible().unwrap_or(false)){
                        let _=pet.emit("prototype-football-contact",data["revision"].clone());
                    }
                }
            }
        },
        "football-bump"=>{
            let mut state=store.state.lock().unwrap();
            if let Some((_,data))=state.current.as_mut(){
                if data["football"]==true && data["incoming"]==true && data["head"].is_array() && data["bumpEmitted"]!=true{
                    data["bumpEmitted"]=json!(true);
                    if let Some(pet)=window.get_webview_window("pet").filter(|pet|pet.is_visible().unwrap_or(false)){
                        let _=pet.emit("prototype-football-bump",());
                    }
                }
            }
        },
        "done"=>{
            let revision=store.state.lock().unwrap().current.as_ref()
                .filter(|(_,data)|data["football"]==true)
                .and_then(|(_,data)|data["revision"].as_u64());
            let pet=window.get_webview_window("pet");
            clear(window.app_handle());
            if let (Some(revision),Some(pet))=(revision,pet){
                let _=pet.emit("prototype-football-landed",revision);
            }
        },
        _=>{}
    }
    Value::Null
}
fn fresh(item:&Value,floor:Option<i64>,now:i64)->bool{
    if item["type"]!="visit"||item["mine"]!=false||!item["id"].as_str().is_some_and(asset_id)||
        !item["conversationId"].as_str().is_some_and(|id|chat::conversation(id)&&chat::group_id(id).is_none()){return false;}
    let time=item["createdAt"].as_str().and_then(|value|DateTime::parse_from_rfc3339(value).ok()).map(|date|date.timestamp_millis());
    time.is_some_and(|time|floor.is_none_or(|floor|time>floor)&&(-6000..MAX_AGE).contains(&now.saturating_sub(time)))
}
fn mark_attempt(state:&mut State,epoch:u64,id:&str,result:&Result<(),PlayFailure>)->bool {
    if state.epoch!=epoch{return false;}
    if matches!(result,Err(PlayFailure::Retry(_))){return true;}
    Visitor::seen(state,id);
    false
}
pub async fn run(app:AppHandle){
    let store=app.state::<Visitor>();
    loop{
        store.wake.notified().await;
        let (token,epoch)={
            let mut state=store.state.lock().unwrap();
            if !state.pending{continue;}
            state.pending=false;
            state.last=Some(Instant::now());
            (state.token.clone(),state.epoch)
        };
        let Some(token)=token.filter(|token|current_token(&app).as_ref()==Some(token))else{continue;};
        let accounts=app.state::<Accounts>();
        let Ok(data)=accounts.request(Method::GET,"/api/pets/social/recent",Some(&token),None,None).await else{continue;};
        for item in data["items"].as_array().into_iter().flatten().take(60){
            if current_token(&app).as_ref()!=Some(&token){break;}
            let id=item["id"].as_str().unwrap_or_default();
            {
                let state=store.state.lock().unwrap();
                if state.epoch!=epoch{break;}
                if state.seen.contains(id)||!fresh(item,state.floor,Utc::now().timestamp_millis()){continue;}
            }
            let conv=item["conversationId"].as_str().unwrap_or_default();
            let detail=if roles::builtin(item["roleId"].as_str().unwrap_or_default()).is_some()&&item["hasVisitArt"]!=true{item.clone()}
            else {
                let Ok(record)=social::record(&accounts,&token,conv,id).await else{continue;};
                if record["canReplay"]!=true{continue;}
                record
            };
            if detail["canReplay"]==false{continue;}
            loop {
                let live={
                    let state=store.state.lock().unwrap();
                    state.epoch==epoch&&fresh(&detail,state.floor,Utc::now().timestamp_millis())
                };
                if !live||current_token(&app).as_ref()!=Some(&token){break;}
                let attempted=play(&app,&token,&detail,"enter");
                let retry=mark_attempt(&mut store.state.lock().unwrap(),epoch,id,&attempted);
                if !retry{break;}
                // A reminder or first visitor owns the desktop; wait without
                // refetching the image or marking this visit seen.
                tokio::time::sleep(Duration::from_millis(550)).await;
            }
        }
    }
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn mirrors_only_the_same_role_and_keeps_transparent_bounds(){
        let mut idle=RgbaImage::new(W,H);idle.put_pixel(96,200,image::Rgba([90,2,1,255]));
        let mut left=RgbaImage::new(W,H);left.put_pixel(20,160,image::Rgba([255,2,1,255]));
        let url=pack(&idle,None,Some(vec![left;4]),None,LEGACY_ART_LIMIT).unwrap();
        assert!(webp_data(&json!(url),(768,624),VISIT_ART_LIMIT).is_some());
        let raw=STANDARD.decode(url.strip_prefix(PREFIX).unwrap()).unwrap();
        let tile=role_reference::decode(&raw).unwrap().into_rgba8();
        assert_eq!(tile.get_pixel(171,160)[0],255);
        assert_eq!(tile.get_pixel(20,368)[0],255);
        assert_eq!(tile.get_pixel(96,616)[0],90);
    }
    #[test]
    fn visit_limit_requires_server_opt_in_and_never_exceeds_the_local_cap(){
        assert_eq!(advertised_art_limit(&json!({})),LEGACY_ART_LIMIT);
        assert_eq!(advertised_art_limit(&json!({"visitArtMaxBytes":"360000"})),LEGACY_ART_LIMIT);
        assert_eq!(advertised_art_limit(&json!({"visitArtMaxBytes":360_000})),VISIT_ART_LIMIT);
        assert_eq!(advertised_art_limit(&json!({"visitArtMaxBytes":5_000_000})),VISIT_ART_LIMIT);
    }
    #[test]
    fn compact_visit_copy_keeps_frame_geometry_transparency_and_running(){
        let idle=RgbaImage::from_fn(W,H,|x,y|if (60..120).contains(&x)&&y>50{
            image::Rgba([221,148,43,255])
        }else{image::Rgba([0,0,0,0])});
        let frames:Vec<_>=(0..4).map(|i|RgbaImage::from_fn(W,H,|x,y|{
            if (35..110).contains(&x)&&y>(20+i*12){
                image::Rgba([(x*7+y*3) as u8,150,(y*31) as u8,255])
            }else{image::Rgba([0,0,0,0])}
        })).collect();
        let mut full=RgbaImage::new(W*4,H*3);
        for row in 0..3{for col in 0..4{
            imageops::replace(&mut full,if row==2{&idle}else{&frames[col as usize]},i64::from(col*W),i64::from(row*H));
        }}
        assert!(has_distinct_run(&full));
        for (percent,rgb,alpha) in [(100,15,255),(87,15,255),(75,15,31),(62,7,15)]{
            let copy=compact_visit_copy(&full,percent,rgb,alpha);
            assert_eq!(copy.dimensions(),(W*4,H*3));
            assert!(has_distinct_run(&copy));
            assert_eq!(copy.get_pixel(0,0)[3],0);
            assert_eq!(copy.get_pixel(80,75)[3],255);
        }
        assert!(encode(&compact_visit_copy(&full,75,15,31),LEGACY_ART_LIMIT).is_some());
    }
    #[test]
    fn busy_visit_is_not_consumed_and_an_old_session_cannot_replay_it() {
        let mut state=State{epoch:7,..State::default()};
        let busy=Err(PlayFailure::Retry("busy"));
        assert!(mark_attempt(&mut state,7,"valid",&busy));
        assert!(!state.seen.contains("valid"));
        assert!(!mark_attempt(&mut state,6,"stale",&Ok(())));
        assert!(!state.seen.contains("stale"));
        assert!(!mark_attempt(&mut state,7,"valid",&Ok(())));
        assert!(state.seen.contains("valid"));
    }
    #[test]
    fn rejects_old_own_group_and_duplicate_visits(){
        let mut item=json!({"id":"aaaaaaaaaaaaaaaaaaaaaaaa","type":"visit","mine":false,
            "conversationId":"pet-friends:aaaaaaaaaaaaaaaaaaaaaaaa:bbbbbbbbbbbbbbbbbbbbbbbb",
            "createdAt":"2026-01-01T00:00:01.000Z"});
        let now=1_767_225_602_000;
        assert!(fresh(&item,None,now));
        assert!(!fresh(&item,Some(now),now));
        item["mine"]=json!(true);assert!(!fresh(&item,None,now));
        let mut state=State::default();
        assert!(!Visitor::seen(&mut state,"one"));assert!(Visitor::seen(&mut state,"one"));
    }
}
