use crate::{accounts::Accounts,action_assets::{self,Actions},chat,public_catalog::asset_id,roles::{self,Roles}};
use base64::{engine::general_purpose::STANDARD,Engine};
use reqwest::{Method,Url};
use serde_json::{json,Value};
use std::{io::{Cursor,Write},sync::{atomic::{AtomicU64,Ordering},Mutex},time::{Duration,Instant}};
use tauri::{Emitter,Manager,WebviewWindow};
use tauri_plugin_dialog::DialogExt;
const ROOT:&str="/api/pets/social";
const POSES:&[&str]=&["idle","cheer","loveYou","shy"];
const PNG:&str="data:image/png;base64,";
const BAD:&str="互动请求无效或已失效，请刷新后重试。";

#[derive(Clone,PartialEq)]
struct Scope{owner:String,token:String,role:String}
fn scope(window:&WebviewWindow)->Option<Scope>{
    if window.label()!="chat"||window.app_handle().get_webview_window("chat").is_none(){return None;}
    let acct=window.state::<Accounts>();
    let (owner,hint)=acct.role_identity()?;
    let token=acct.role_token(&owner)?;
    let role=window.state::<Roles>().active(Some((&owner,hint.as_deref())));
    Some(Scope{owner,token,role})
}
#[derive(Clone)]
struct Preview{scope:Scope,request:u64,pose:String,at:Instant,ready:bool}
#[derive(Default)]
pub struct Photo{current:Mutex<Option<Preview>>,serial:AtomicU64,batch:Mutex<Option<AlbumExport>>}
struct AlbumExport { subject:Scope,conv:String,serial:u64,dir:std::path::PathBuf,ids:std::collections::BTreeSet<String>,expires:Instant }
fn can_export(v:&Value)->bool {v["type"]=="photo"&&v["status"]=="accepted"&&v["canExport"]==true}
fn batch_ids(v:&Value)->Option<std::collections::BTreeSet<String>>{
    let rows=v.as_array().filter(|a|!a.is_empty()&&a.len()<=16)?;
    let ids=rows.iter().map(|v|valid_id(v).map(str::to_string)).collect::<Option<std::collections::BTreeSet<_>>>()?;
    (rows.len()==ids.len()).then_some(ids)
}
fn save_album_png(dir:&std::path::Path,id:&str,bytes:&[u8])->std::io::Result<()>{
    let mut file=tempfile::Builder::new().prefix(".pet-photo-").tempfile_in(dir)?;
    file.write_all(bytes)?;file.as_file().sync_all()?;
    for n in 0..1000 {
        let suffix=if n==0{String::new()}else{format!("-{n}")};
        let name=dir.join(format!("双人合照-{id}{suffix}.png"));
        match file.persist_noclobber(name){Ok(_)=>return Ok(()),Err(e) if e.error.kind()==std::io::ErrorKind::AlreadyExists=>file=e.file,Err(e)=>return Err(e.error)}
    }
    Err(std::io::Error::other("重名文件过多"))
}
async fn album_export(window:&WebviewWindow,subject:&Scope,conv:&str,op:&str,input:&Value)->Result<Value,Value>{
    let store=window.state::<Photo>();
    if op=="batchBegin" {
        let ids=batch_ids(&input["ids"]).ok_or_else(||error("每次请选择 1 至 16 张合照。"))?;
        let (tx,rx)=tokio::sync::oneshot::channel();
        window.dialog().file().set_parent(window).set_title("选择合照保存文件夹").pick_folder(move |p|{let _=tx.send(p);});
        let Some(p)=rx.await.map_err(|_|error("保存窗口不可用。"))? else{return Ok(json!({"ok":false,"canceled":true}))};
        if scope(window).as_ref()!=Some(subject){return Err(error(BAD));}
        let dir=p.into_path().map_err(|_|error("请选择本机文件夹。"))?;
        let serial=store.serial.fetch_add(1,Ordering::Relaxed)+1;
        *store.batch.lock().unwrap()=Some(AlbumExport{subject:subject.clone(),conv:conv.into(),serial,dir,ids,expires:Instant::now()+Duration::from_secs(900)});
        return Ok(json!({"ok":true,"batch":serial}))
    }
    let serial=input["batch"].as_u64().ok_or_else(||error(BAD))?;
    let id=valid_id(&input["id"]).ok_or_else(||error(BAD))?;
    let bytes=png(input["content"].as_str().ok_or_else(||error(BAD))?,1024,768,4*1024*1024,false).ok_or_else(||error("合照图片无效。"))?;
    let accounts=window.state::<Accounts>();
    let photo=record(&accounts,&subject.token,conv,id).await?;
    if !can_export(&photo)||scope(window).as_ref()!=Some(subject){return Err(error("这张合照未确认或不可导出。"));}
    let mut lock=store.batch.lock().unwrap();
    let entry=lock.as_mut().filter(|b|b.subject==*subject&&b.conv==conv&&b.serial==serial&&b.expires>Instant::now()&&b.ids.contains(id)).ok_or_else(||error(BAD))?;
    save_album_png(&entry.dir,id,&bytes).map_err(|_|error("无法写入所选文件夹。"))?;
    entry.ids.remove(id);if entry.ids.is_empty(){*lock=None;}
    Ok(json!({"ok":true}))
}
fn error(message:&str)->Value{json!({"ok":false,"message":message})}
fn valid_id(value:&Value)->Option<&str>{value.as_str().filter(|s|asset_id(s))}
fn private(value:&Value)->Option<&str>{value.as_str().filter(|id|chat::conversation(id)&&chat::group_id(id).is_none())}
fn client_id(value:&Value)->Option<&str>{value.as_str().filter(|id|action_assets::id_ok(id))}
fn png(content:&str, width:u32,height:u32,max:usize,alpha:bool)->Option<Vec<u8>>{
    let text=content.strip_prefix(PNG)?;
    if text.len()>max.div_ceil(3)*4||text.len()%4!=0{return None;}
    let bytes=STANDARD.decode(text).ok()?;
    if bytes.len()<57||bytes.len()>max||!bytes.starts_with(b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR")||
        !bytes.ends_with(b"\x00\x00\x00\x00IEND\xae\x42\x60\x82")||
        bytes[16..20]!=width.to_be_bytes()||bytes[20..24]!=height.to_be_bytes(){return None;}
    let mut image=image::ImageReader::with_format(Cursor::new(&bytes),image::ImageFormat::Png);
    let mut limits=image::Limits::default();
    limits.max_image_width=Some(width);limits.max_image_height=Some(height);limits.max_alloc=Some(16*1024*1024);
    image.limits(limits);
    let decoded=image.decode().ok()?;
    if alpha{
        let rgba=decoded.into_rgba8();
        if !(rgba.pixels().any(|pixel|pixel[3]>0)&&rgba.pixels().any(|pixel|pixel[3]==0)){return None;}
    }
    Some(bytes)
}
pub(crate) fn valid_photo_frame(content:&str)->bool{png(content,192,208,180_000,true).is_some()}
fn query(path:&str,pairs:&[(&str,&str)])->String{
    let mut url=Url::parse(&format!("http://localhost{path}")).expect("static route");
    url.query_pairs_mut().extend_pairs(pairs.iter().copied());
    format!("{}?{}",url.path(),url.query().unwrap_or_default())
}
fn valid_record(data:&Value,conv:&str)->bool{
    valid_id(&data["id"]).is_some()&&data["conversationId"]==conv&&
        matches!(data["type"].as_str(),Some("photo"|"visit"))&&data["mine"].is_boolean()&&
        matches!(data["roleId"].as_str(),Some("chibi-glasses"|"jingjing"|"xingjiuqi"|"local-custom"))
}
async fn api(accounts:&Accounts,token:&str,method:Method,path:&str,body:Option<Value>)->Result<Value,Value>{
    accounts.request(method,path,Some(token),body,None).await.map_err(|e|error(&e.message))
}
pub(crate) async fn record(accounts:&Accounts,token:&str,conv:&str,id:&str)->Result<Value,Value>{
    let result=api(accounts,token,Method::GET,&query(&format!("{ROOT}/record"),&[("conversationId",conv),("id",id)]),None).await?;
    if !valid_record(&result,conv)||result["id"]!=id{return Err(error("互动记录不可用。"));}
    Ok(result)
}
fn photo_body(conv:&str,pose:&str,frame:&str)->Value{
    json!({"conversationId":conv,"roleId":"local-custom","pose":if POSES.contains(&pose){pose}else{"idle"},
        "frame":frame,"photoVersion":2})
}
async fn preview(window:&WebviewWindow,subject:&Scope,pose:&str)->Result<Value,Value>{
    let store=window.state::<Photo>();
    let request=store.serial.fetch_add(1,Ordering::Relaxed)+1;
    let draft=Preview{scope:subject.clone(),request,pose:pose.into(),at:Instant::now(),ready:false};
    *store.current.lock().unwrap()=Some(draft);
    let roles=window.state::<Roles>();
    let visual=roles.visual(&subject.role).map_err(|_|error("当前角色没有可用素材。"))?;
    let legacy=subject.role=="chibi-glasses"&&visual.get("motions").is_none();
    let motions=action_assets::ROLE_MOTIONS.iter().copied().filter(|key|legacy||!visual["motions"][key].is_null()).collect::<Vec<_>>();
    let accounts=window.state::<Accounts>();
    let (client,origin)=accounts.public_http();
    let assets=window.state::<Actions>();
    let extras=action_assets::photo_choices(client,origin,&assets,&subject.owner,&visual).await;
    let mut data=json!({"ok":true,"id":request.to_string(),"name":visual["displayName"],"roleId":subject.role,
        "pose":pose,"motions":motions,"extras":extras});
    if let Some(choice)=pose.strip_prefix("extra:"){
        if !extras.iter().any(|row|row["id"]==choice){return Err(error("这个动作暂不可用。"));}
        let sheet=if let Some(public)=choice.strip_prefix("public:"){
            action_assets::notice_asset(client,origin,&assets,&visual,public).await
                .or_else(|_|action_assets::offline_public_photo(&assets,&subject.role,public))
        }else{assets.owned_visual(&subject.owner,&subject.role,choice)}.map_err(|e|error(&e))?;
        data["sheet"]=sheet["imageUrl"].clone();data["width"]=sheet["frameWidth"].clone();data["height"]=sheet["frameHeight"].clone();
        data["row"]=json!(0);data["column"]=json!(sheet["frameCount"].as_u64().unwrap_or(1)/2);
    }else{
        if !motions.contains(&pose){return Err(error("当前角色没有这个动作。"));}
        if legacy {data["legacy"]=json!(true);}
        else {
            let m=&visual["motions"][pose];
            let file=m["sheet"].as_str().filter(|file|crate::role_cache::sheet_name(file)).ok_or_else(||error("动作素材无效。"))?;
            let idx=if pose=="idle"{0}else{m["frames"].as_array().map_or(0,|a|a.len()/2)};
            data["sheet"]=visual["assetUrls"][file].as_str().map(|v|json!(v)).unwrap_or_else(||json!(format!("../assets/roles/{}/{file}",subject.role)));
            data["width"]=visual["cellWidth"].clone();data["height"]=visual["cellHeight"].clone();
            data["row"]=m["row"].clone();data["column"]=m["frames"][idx].clone();
            if visual["effects"]==true{data["effect"]=m["effectFrames"][idx].clone();}
        }
    }
    let mut saved=store.current.lock().unwrap();
    if scope(window).as_ref()!=Some(subject)||!saved.as_ref().is_some_and(|item|item.request==request){
        return Err(error("账号、角色或动作已变化，请重新预览。"));
    }
    if let Some(item)=saved.as_mut(){item.ready=true;}
    Ok(data)
}
fn confirmed(window:&WebviewWindow,subject:&Scope,input:&Value)->Option<(String,String)>{
    let pose=input["pose"].as_str()?.to_owned();
    let request=input["previewId"].as_str()?.parse::<u64>().ok()?;
    let frame=input["frame"].as_str()?;
    if !valid_photo_frame(frame){return None;}
    window.state::<Photo>().current.lock().unwrap().as_ref().filter(|item|
        item.ready&&item.request==request&&item.scope==*subject&&item.pose==pose&&item.at.elapsed()<=Duration::from_secs(900))?;
    Some((pose,frame.into()))
}
fn role_frame(window:&WebviewWindow,role:&str)->Option<String>{
    let roles=window.state::<Roles>();
    let visual=roles.visual(role).ok()?;
    let frame=crate::role_reference::frame(&visual).ok()?;
    let raw=if roles::builtin(role).is_some(){
        let path=if role=="chibi-glasses"{format!("assets/{}",frame.sheet)}else{format!("assets/roles/{role}/{}",frame.sheet)};
        window.app_handle().asset_resolver().get(path)?.bytes
    }else{roles.cache.sheet(role,&frame.sheet).ok()?};
    let image=crate::role_reference::crop(&frame,&raw).ok()?;
    let (mut left,mut top,mut right,mut bottom)=(image.width(),image.height(),0,0);
    for (x,y,pixel) in image.enumerate_pixels(){
        if pixel[3]>0{left=left.min(x);top=top.min(y);right=right.max(x);bottom=bottom.max(y);}
    }
    if right<left||bottom<top{return None;}
    let width=right-left+1;let height=bottom-top+1;
    let ratio=(176.0/f64::from(width)).min(200.0/f64::from(height));
    let final_width=(f64::from(width)*ratio).round().max(1.) as u32;
    let final_height=(f64::from(height)*ratio).round().max(1.) as u32;
    let cropped=image::imageops::crop_imm(&image,left,top,width,height).to_image();
    let small=image::imageops::resize(&cropped,final_width,final_height,image::imageops::FilterType::Triangle);
    let mut canvas=image::RgbaImage::new(192,208);
    image::imageops::overlay(&mut canvas,&small,i64::from((192-final_width)/2),i64::from(203-final_height));
    let mut out=Cursor::new(Vec::new());canvas.write_to(&mut out,image::ImageFormat::Png).ok()?;
    let data=format!("{PNG}{}",STANDARD.encode(out.into_inner()));
    valid_photo_frame(&data).then_some(data)
}
async fn save(window:&WebviewWindow,subject:&Scope,conv:&str,id:&str,content:&str)->Result<Value,Value>{
    let bytes=png(content,1024,768,4*1024*1024,false).ok_or_else(||error("预览图片无效，请重新生成。"))?;
    let accounts=window.state::<Accounts>();
    let result=record(&accounts,&subject.token,conv,id).await?;
    if result["type"]!="photo"||result["status"]!="accepted"||result["canExport"]!=true||scope(window).as_ref()!=Some(subject){
        return Err(error("这张合照未确认或不可导出。"));
    }
    let (tx,rx)=tokio::sync::oneshot::channel();
    window.dialog().file().set_parent(window).set_title("保存双人合照")
        .set_file_name("醒酒器桌宠双人合照.png").add_filter("PNG 图片",&["png"])
        .save_file(move |path|{let _=tx.send(path);});
    let Some(path)=rx.await.map_err(|_|error("保存窗口不可用。"))? else{return Ok(json!({"ok":false,"canceled":true}));};
    if scope(window).as_ref()!=Some(subject){return Err(error(BAD));}
    let path=path.into_path().map_err(|_|error("请选一个本机文件。"))?;
    let fail=|_:std::io::Error|error("保存失败，请换个位置重试。");
    let mut tmp=tempfile::Builder::new().prefix(".pet-photo-").tempfile_in(path.parent().ok_or_else(||error("保存位置无效。"))?).map_err(fail)?;
    tmp.write_all(&bytes).map_err(fail)?;tmp.as_file().sync_all().map_err(fail)?;tmp.persist(path).map_err(|e|fail(e.error))?;
    Ok(json!({"ok":true}))
}
async fn run(window:&WebviewWindow,subject:&Scope,op:&str,input:&Value)->Result<Value,Value>{
    let accounts=window.state::<Accounts>();let token=&subject.token;
    if op=="capabilities"{
        let data=api(&accounts,token,Method::GET,&format!("{ROOT}/capabilities"),None).await?;
        return Ok(json!({"ok":true,"data":data}));
    }
    if op=="visitInfo"{return Ok(json!({"custom":roles::builtin(&subject.role).is_none()}));}
    if op=="preview"{
        let pose=input["pose"].as_str().filter(|pose|pose.len()<=80).ok_or_else(||error(BAD))?;
        return preview(window,subject,pose).await;
    }
    let conv=private(&input["conversationId"]).ok_or_else(||error(BAD))?;
    let id=||valid_id(&input["id"]).ok_or_else(||error(BAD));
    let uuid=||client_id(&input["clientId"]).ok_or_else(||error(BAD));
    let result=match op{
        "list"=>{
            let mut q=vec![("conversationId",conv)];
            if !input["before"].is_null(){q.push(("before",valid_id(&input["before"]).ok_or_else(||error(BAD))?));}
            let data=api(&accounts,token,Method::GET,&query(ROOT,&q),None).await?;
            if !data["more"].is_boolean()||!data["items"].as_array().is_some_and(|items|
                items.len()<=80&&items.iter().all(|item|valid_record(item,conv))){return Err(error("互动记录响应无效。"));}
            return Ok(json!({"ok":true,"data":data}));
        },
        "album"=>{
            let filter=input["filter"].as_str().filter(|s|matches!(*s,"all"|"accepted"|"pending"|"favorite")).ok_or_else(||error(BAD))?;
            let mut q=vec![("conversationId",conv),("filter",filter)];
            if !input["before"].is_null(){q.push(("before",valid_id(&input["before"]).ok_or_else(||error(BAD))?));}
            let data=api(&accounts,token,Method::GET,&query(&format!("{ROOT}/album"),&q),None).await?;
            if !data["more"].is_boolean()||!data["items"].as_array().is_some_and(|rows|rows.len()<=16&&rows.iter().all(|r|r["type"]=="photo"&&valid_record(r,conv))){return Err(error(BAD));}
            return Ok(json!({"ok":true,"data":data}))
        },
        "albumCount"=>{
            let data=api(&accounts,token,Method::GET,&query(&format!("{ROOT}/album/count"),&[("conversationId",conv)]),None).await?;
            if data["count"].as_u64().is_none(){return Err(error(BAD));}
            return Ok(json!({"ok":true,"data":data}))
        },
        "favorite"=>api(&accounts,token,Method::POST,&format!("{ROOT}/photo/{}/favorite",id()?),Some(json!({"conversationId":conv,"enabled":input["enabled"].as_bool().ok_or_else(||error(BAD))?}))).await?,
        "batchBegin"|"batchWrite"=>return album_export(window,subject,conv,op,input).await,
        "record"=>record(&accounts,token,conv,id()?).await?,
        "replay"=>{
            let data=record(&accounts,token,conv,id()?).await?;
            if data["type"]!="visit"||data["canReplay"]!=true{return Err(error("这条串门记录暂不可重播。"));}
            crate::visitor::play(window.app_handle(),token,&data,if data["mine"]==true{"leave"}else{"enter"}).map_err(|failure|error(failure.message()))?;
            return Ok(json!({"ok":true}));
        },
        "save"=>return save(window,subject,conv,id()?,input["content"].as_str().ok_or_else(||error(BAD))?).await,
        "visit"=>{
            let req=uuid()?;
            let mut data=json!({"conversationId":conv,"clientId":req,"roleId":subject.role});
            let capabilities=api(&accounts,token,Method::GET,&format!("{ROOT}/capabilities"),None).await?;
            if roles::builtin(&subject.role).is_none(){
                if capabilities["visitVersion"]!=2{return Err(error("服务端暂不支持当前角色串门，没有发送。"));}
                let w=window.clone();let role=subject.role.clone();
                let frame=tauri::async_runtime::spawn_blocking(move||role_frame(&w,&role)).await.ok().flatten()
                    .ok_or_else(||error("当前角色的串门素材不可用，没有发送。"))?;
                data["roleId"]=json!("local-custom");data["visitVersion"]=json!(2);data["frame"]=json!(frame);
            }
            if capabilities["visitArtVersion"]==1{
                if let Ok(selected)=window.state::<Roles>().visual(&subject.role){
                    let (client,origin)=accounts.public_http();
                    let assets=window.state::<Actions>();
                    let offer=action_assets::photo_choices(client,origin,&assets,&subject.owner,&selected).await.into_iter()
                        .find(|item|item["name"].as_str().is_some_and(crate::visitor::flower_offer));
                    let visual=if let Some(id)=offer.as_ref().and_then(|item|item["id"].as_str()).and_then(|id|id.strip_prefix("public:")){
                        action_assets::notice_asset(client,origin,&assets,&selected,id).await.ok()
                    }else{offer.as_ref().and_then(|item|item["id"].as_str()).and_then(|id|assets.owned_visual(&subject.owner,&subject.role,id).ok())};
                    let role=subject.role.clone();let handle=window.app_handle().clone();
                    let limit=crate::visitor::advertised_art_limit(&capabilities);
                    if let Ok(Some(art))=tauri::async_runtime::spawn_blocking(move||crate::visitor::tile(&handle,&role,visual,limit)).await{
                        data["visitVersion"]=json!(3);data["visitArt"]=json!(art);
                    }
                }
            }
            if scope(window).as_ref()!=Some(subject){return Err(error(BAD));}
            let saved=api(&accounts,token,Method::POST,&format!("{ROOT}/visit"),Some(data)).await?;
            if valid_record(&saved,conv)&&scope(window).as_ref()==Some(subject){
                if let Some(id)=valid_id(&saved["id"]){
                    if let Ok(actual)=record(&accounts,token,conv,id).await{
                        if actual["canReplay"]==true{let _=crate::visitor::play(window.app_handle(),token,&actual,"leave");}
                    }
                }
            }
            saved
        },
        "invite"=>{
            let (pose,frame)=confirmed(window,subject,input).ok_or_else(||error("角色或预览已变化，请重新预览再确认。"))?;
            let mut data=photo_body(conv,&pose,&frame);
            data["clientId"]=json!(uuid()?);
            api(&accounts,token,Method::POST,&format!("{ROOT}/photo"),Some(data)).await?
        },
        "respond"=>{
            let id=id()?;
            let action=input["action"].as_str().filter(|action|matches!(*action,"accept"|"reject"|"cancel")).ok_or_else(||error(BAD))?;
            let mut data=if action=="accept"{
                let (pose,frame)=confirmed(window,subject,input).ok_or_else(||error("角色或预览已变化，请重新预览再确认。"))?;
                photo_body(conv,&pose,&frame)
            }else{json!({"conversationId":conv})};
            data["action"]=json!(action);
            api(&accounts,token,Method::POST,&format!("{ROOT}/photo/{id}/respond"),Some(data)).await?
        },
        _=>return Err(error(BAD))
    };
    if !valid_record(&result,conv){return Err(error("互动结果无效。"));}
    Ok(json!({"ok":true,"data":result}))
}
#[tauri::command]
pub async fn social_request(window:WebviewWindow,op:String,input:Value)->Value{
    if op=="footballQuick"{
        if !matches!(window.label(),"chat"|"pet"){return error(BAD);}
        let Some((owner,_))=window.state::<Accounts>().role_identity()else{return error(BAD);};
        if !asset_id(&owner){return error(BAD);}
        use sha2::{Digest,Sha256};
        let Ok(root)=window.path().app_data_dir()else{return error(BAD);};
        let folder=root.join("football-settings");let key=Sha256::digest(owner.as_bytes()).iter().map(|b|format!("{b:02x}")).collect::<String>();let path=folder.join(format!("{key}.flag"));
        if let Some(on)=input["enabled"].as_bool(){
            if window.label()!="chat" {return error(BAD);}
            if std::fs::create_dir_all(&folder).is_err(){return error("无法保存设置。");}
            if on{
                if std::fs::write(&path,b"yes").is_err(){return error("无法保存设置。");}
            }else if let Err(e)=std::fs::remove_file(&path){if e.kind()!=std::io::ErrorKind::NotFound{return error("无法保存设置。");}}
        }
        return json!({"ok":true,"enabled":crate::role_cache::read_regular(&path,3).is_ok_and(|data|data==b"yes")})
    }
    let Some(subject)=scope(&window)else{return error("请登录后从聊天打开桌宠互动。");};
    let result=run(&window,&subject,&op,&input).await.unwrap_or_else(|error|error);
    if scope(&window).as_ref()!=Some(&subject){return error("账号或角色已切换，请重新打开互动。");}
    if result["ok"]==true && matches!(op.as_str(),"record"|"respond"){
        if let Some(conv)=private(&input["conversationId"]){
            crate::notifications::photo_state(window.app_handle(),&subject.owner,conv,&result["data"]);
        }
    }
    if result["ok"]==true&&matches!(op.as_str(),"visit"|"invite"|"respond"){let _=window.emit("prototype-social-changed",());}
    result
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn album_export_checks_confirmation_and_rejects_duplicate_or_unscoped_ids(){
        assert!(!can_export(&json!({"type":"photo","status":"pending","canExport":true})));
        assert!(!can_export(&json!({"type":"photo","status":"accepted","canExport":false})));
        assert!(can_export(&json!({"type":"photo","status":"accepted","canExport":true})));
        let id="abcdefabcdefabcdefabcdef";
        assert!(batch_ids(&json!([id])).is_some());assert!(batch_ids(&json!([id,id])).is_none());
        assert!(batch_ids(&json!([])).is_none());assert!(batch_ids(&json!(["../other"])).is_none());
    }
    #[test]
    fn album_exports_never_replace_an_existing_file(){
        let tmp=tempfile::tempdir().unwrap();
        for msg in [b"first".as_slice(),b"second".as_slice()]{save_album_png(tmp.path(),"test",msg).unwrap();}
        assert_eq!(std::fs::read(tmp.path().join("双人合照-test.png")).unwrap(),b"first");
        assert_eq!(std::fs::read(tmp.path().join("双人合照-test-1.png")).unwrap(),b"second");
    }
    const CONV:&str="pet-friends:aaaaaaaaaaaaaaaaaaaaaaaa:bbbbbbbbbbbbbbbbbbbbbbbb";
    #[test]
    fn accepts_only_private_conversations_and_keeps_role_snapshot_for_non_legacy_pose(){
        assert_eq!(private(&json!(CONV)),Some(CONV));
        assert!(private(&json!("pet-group:00112233445566778899aabb")).is_none());
        let body=photo_body(CONV,"extra:public:00112233445566778899aabb","png");
        assert_eq!(body,json!({"conversationId":CONV,"roleId":"local-custom","pose":"idle","frame":"png","photoVersion":2}));
    }
    #[test]
    fn frame_and_final_png_are_bounded_and_different_sizes(){
        let logo=include_bytes!("../../assets/social-v1/jingjing-idle.png");
        let url=format!("{PNG}{}",STANDARD.encode(logo));
        assert!(valid_photo_frame(&url));
        assert!(png(&url,1024,768,4*1024*1024,false).is_none());
        assert!(!valid_photo_frame(&url[..url.len()-4]));
    }
}
