//! Extension calls never take an origin/path from the renderer.
use crate::accounts::Accounts;
use reqwest::Method;
use serde_json::{json, Value};
use tauri::{Manager, WebviewWindow};

const ROOT: &str = "/api/pets/game-plugins";
fn uuid(s: &str) -> bool {
    s.len() == 36 && s.bytes().enumerate().all(|(i,b)| if [8,13,18,23].contains(&i) { b == b'-' } else { b.is_ascii_hexdigit() })
}
fn object_id(s: &str) -> bool { s.len()==24 && s.bytes().all(|b| b.is_ascii_hexdigit()) }
fn game_id(s: &str) -> bool { (1..=64).contains(&s.len()) && s.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c==b'-') }
fn field<'a>(v: &'a Value,k: &str,check: fn(&str)->bool) -> Option<&'a str> {v.get(k)?.as_str().filter(|s|check(s))}
fn cover_path(input:&Value)->Option<String>{
    let id=field(input,"id",game_id)?;
    let version=input["version"].as_str()?;
    if id.len()>48 || !id.as_bytes()[0].is_ascii_lowercase() || version.len()>17 {return None}
    let valid=|s:&str| (1..=5).contains(&s.len()) && (s=="0" || !s.starts_with('0')) && s.bytes().all(|b|b.is_ascii_digit());
    if version.split('.').count()!=3 || !version.split('.').all(valid){return None}
    Some(format!("{ROOT}/games/{id}/{version}/cover"))
}
async fn cover(accounts:&Accounts,input:&Value,token:&str)->Option<Value>{
    use base64::{engine::general_purpose::STANDARD,Engine};
    let (client,origin)=accounts.public_http();
    if origin.scheme()!="https"{return None}
    let url=origin.join(&cover_path(input)?).ok()?;
    let stamp=std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).ok()?.as_millis();
    let response=client.get(url).bearer_auth(token).header("x-request-timestamp",stamp.to_string())
        .header("cache-control","no-store").send().await.ok()?;
    if response.status()!=reqwest::StatusCode::OK{return None}
    let mime=match response.headers().get("content-type")?.to_str().ok()? {
        "image/png"=>"image/png","image/jpeg"=>"image/jpeg","image/webp"=>"image/webp",_=>return None
    };
    let bytes=crate::accounts::bounded(response,256*1024).await.ok()?;
    if crate::accounts::image_mime(&bytes)!=Some(mime){return None}
    Some(json!(format!("data:{mime};base64,{}",STANDARD.encode(bytes))))
}
fn action_type(s:&str)->bool {
    let mut it=s.bytes();s.len()<=48 && it.next().is_some_and(|c|c.is_ascii_alphabetic()) &&
      it.all(|c|c.is_ascii_alphanumeric()||matches!(c,b'-'|b'_'|b'.'))
}
pub(crate) fn bounded_json(v:&Value,depth:u8)->bool{
    if depth>12{return false}
    match v {Value::Object(map)=>map.len()<=256&&map.iter().all(|(k,v)|k.len()<=128&&
      !matches!(k.as_str(),"__proto__"|"prototype"|"constructor")&&bounded_json(v,depth+1)),
      Value::Array(a)=>a.len()<=512&&a.iter().all(|v|bounded_json(v,depth+1)),
      Value::String(s)=>s.len()<=8192,_=>true}
}
fn room_id(s:&str)->bool {s.len()==40 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))}
pub(crate) fn route(op: &str,v:&Value) -> Option<(Method,String,Option<Value>)> {
    let (m,p,body)= match op {
        "catalog" => (Method::GET,"catalog?hostApi=1".into(),None),
        "browse" => (Method::GET,"catalog?hostApi=1&browse=1".into(),None),
        "rooms" => {
            let mut path=String::from("rooms");
            if v.get("peerId").is_some(){path.push_str("?peerId=");path.push_str(field(v,"peerId",object_id)?);}
            if v.get("cursor").is_some(){
                let (date,id)=v.get("cursor")?.as_str()?.split_once(':')?;
                if !(10..=15).contains(&date.len())||!date.bytes().all(|b|b.is_ascii_digit())||!room_id(id){return None}
                path.push_str(if path.contains('?'){"&cursor="}else{"?cursor="});path.push_str(date);path.push(':');path.push_str(id);
            }
            (Method::GET,path,None)
        },
        "room" => (Method::GET,format!("rooms/{}",field(v,"id",room_id)?),None),
        "invite" => (Method::POST,"invites".into(),Some(json!({"gameId":field(v,"gameId",game_id)?,"peerId":field(v,"peerId",object_id)?,"requestId":field(v,"requestId",uuid)?}))),
        "accept" => (Method::POST,format!("invites/{}/accept",field(v,"id",room_id)?),Some(json!({}))),
        "action" => {
            let ty=field(v,"type",action_type)?;
            let payload=v.get("payload")?;
            if !payload.is_object() || !bounded_json(payload,0) || payload.to_string().len()>8192 {return None;}
            (Method::POST,format!("rooms/{}/actions",field(v,"id",room_id)?),
              Some(json!({"actionId":field(v,"actionId",uuid)?,"type":ty,"expectedRevision":v["expectedRevision"].as_u64()?,"payload":payload})))
        },
        _=>return None,
    };
    Some((m,format!("{ROOT}/{p}"),body))
}
fn asset_origin(value:Option<&str>)->Option<&str>{
    let value=value?;
    let u=reqwest::Url::parse(value).ok()?;
    let host=u.host_str()?;
    if u.scheme()!="https" || !host.contains('.') || host.parse::<std::net::IpAddr>().is_ok() ||
       host=="giovan.cn" || host.ends_with(".giovan.cn") || host.ends_with(".invalid") || host.ends_with(".localhost") ||
       u.port().is_some() || u.origin().ascii_serialization()!=value {return None;}
    Some(value)
}
fn rollout(build:Option<&str>,runtime:Option<&str>)->bool{
    match runtime {Some("0")=>false,Some("1")=>true,Some(_)=>false,None=>build==Some("1")}
}
#[tauri::command]
pub async fn game_plugin_request(window:WebviewWindow,op:String,args:Option<Value>)->Value{
    let unavailable=||json!({"ok":false,"message":"扩展游戏暂不可用"});
    if !matches!(window.label(),"games"|"chat") {return unavailable()}
    let rollout_on=rollout(option_env!("GIOVAN_GAME_PLUGIN_V1"),std::env::var("GIOVAN_GAME_PLUGIN_V1").ok().as_deref());
    let origin=asset_origin(option_env!("GIOVAN_GAME_PLUGIN_ASSET_ORIGIN"));
    // A valid origin alone is insufficient: the shipped CSP must pin this one origin too.
    let policy=window.config().app.security.csp.as_ref().map(ToString::to_string).unwrap_or_default();
    let pinned=origin.is_some_and(|site| policy.split(';').any(|d|d.split_whitespace().eq(["frame-src",site])));
    #[cfg(target_os="macos")] let verified=rollout(option_env!("GIOVAN_PLUGIN_WKWEBVIEW_VERIFIED"),std::env::var("GIOVAN_PLUGIN_WKWEBVIEW_VERIFIED").ok().as_deref());
    #[cfg(target_os="windows")] let verified=rollout(option_env!("GIOVAN_PLUGIN_WEBVIEW2_VERIFIED"),std::env::var("GIOVAN_PLUGIN_WEBVIEW2_VERIFIED").ok().as_deref());
    #[cfg(not(any(target_os="macos",target_os="windows")))] let verified=false;
    let accounts=window.state::<Accounts>();
    #[cfg(all(target_os="macos",debug_assertions))]
    let local=!(rollout_on&&pinned&&verified)&&crate::local_plugin_window::enabled(&accounts);
    #[cfg(not(all(target_os="macos",debug_assertions)))]
    let local=false;
    let playable=local||rollout_on&&pinned&&verified;
    if op=="availability" {
        let reason=if local {"local-mac"} else if !rollout_on {"disabled"} else if !pinned {"asset-origin"} else if !verified {"platform"} else {"ready"};
        return json!({"ok":true,"data":{"playable":playable,"reason":reason}})
    }
    if !matches!(op.as_str(),"browse"|"cover") && !playable{return unavailable()}
    if op=="enabled" {return json!({"ok":true,"data":true})}
    if op=="sandbox" {return json!({"ok":true,"data":!local})}
    if op=="transport" {return json!({"ok":true,"data":if local {"local-mac"}else{"isolated-url"}})}
    if op=="origin" {return json!({"ok":true,"data":origin.filter(|_|!local)})}
    if window.label()=="chat" && !matches!(op.as_str(),"catalog"|"rooms"){return unavailable();}
    if matches!(op.as_str(),"guide"|"kit"|"skill") {
        return developer_file(&window,&op).await.unwrap_or_else(|_|unavailable())
    }
    let input=args.unwrap_or(Value::Null);

    let Some((owner,_))=accounts.role_identity() else{return json!({"ok":false,"status":401,"message":"登录后可查看扩展小游戏目录"})};
    let Some(token)=accounts.role_token(&owner) else{return unavailable()};
    #[cfg(all(target_os="macos",debug_assertions))]
    if op=="open-local" && local && window.label()=="games" && input["expectedOwner"].as_str()==Some(owner.as_str()){
        let Some(id)=field(&input,"id",room_id) else{return unavailable()};
        return match crate::local_plugin_window::launch(window.clone(),id.to_owned(),owner,token).await{
            Ok(())=>json!({"ok":true,"data":true}),
            Err(message)=>json!({"ok":false,"message":message})
        }
    }
    if op=="cover" {
        if window.label()!="games" || input["expectedOwner"].as_str()!=Some(owner.as_str()){return unavailable()}
        let Some(data)=cover(&accounts,&input,&token).await else{return unavailable()};
        if accounts.role_identity().is_none_or(|(id,_)|id!=owner)||accounts.role_token(&owner).as_deref()!=Some(&token){return unavailable()}
        return json!({"ok":true,"data":data})
    }
    let Some((method,path,body))=route(&op,&input) else{return unavailable()};
    if (method!=Method::GET||input.get("expectedOwner").is_some()) && input["expectedOwner"].as_str()!=Some(owner.as_str()){return unavailable()}
    let response=accounts.request(method,&path,Some(&token),body,None).await;
    if accounts.role_identity().is_none_or(|(id,_)| id!=owner) || accounts.role_token(&owner).as_deref()!=Some(&token){return unavailable()}
    match response {
        Ok(data) if data.is_object()=>json!({"ok":true,"data":data}),
        Err(e)=>json!({"ok":false,"status":e.status(),"message":e.message}),
        _=>unavailable(),
    }
}
async fn developer_file(window:&WebviewWindow, kind:&str)->Result<Value,()> {
    use std::io::Write;
    use tauri_plugin_dialog::DialogExt;
    if window.label()!="games" {return Err(())}
    let accounts=window.state::<Accounts>();
    let (owner,_)=accounts.role_identity().ok_or(())?;
    let file=match kind{"guide"=>"developer-guide.md","skill"=>"develop-giovan-mini-game.zip","kit"=>"developer-kit-v1.zip",_=>return Err(())};
    let bytes=window.app_handle().asset_resolver().get(format!("ui/game-plugin-kit/{file}")).ok_or(())?.bytes;
    if kind=="guide" {
        let doc=std::str::from_utf8(&bytes).map_err(|_|())?;
        if !doc.trim_start().starts_with('#'){return Err(())}
        return Ok(json!({"ok":true,"data":doc}))
    }
    if !bytes.starts_with(b"PK\x03\x04"){return Err(())}
    let (tx,rx)=tokio::sync::oneshot::channel();
    window.dialog().file().set_parent(window).set_title("保存小游戏开发资料").set_file_name(file)
      .add_filter("ZIP",&["zip"]).save_file(move|p|{let _=tx.send(p);});
    let Some(path)=rx.await.map_err(|_|())? else{return Ok(json!({"ok":true,"data":false}))};
    if accounts.role_identity().is_none_or(|(x,_)|x!=owner){return Err(())}
    let path=path.into_path().map_err(|_|())?;
    let mut temp=tempfile::NamedTempFile::new_in(path.parent().ok_or(())?).map_err(|_|())?;
    temp.write_all(&bytes).map_err(|_|())?;temp.as_file().sync_all().map_err(|_|())?;temp.persist(path).map_err(|_|())?;
    Ok(json!({"ok":true,"data":true}))
}
#[test]
fn cover_routes(){
    assert_eq!(cover_path(&json!({"id":"garden","version":"1.2.3"})).unwrap(),format!("{ROOT}/games/garden/1.2.3/cover"));
    for (id,v) in [("../x","1.2.3"),("x","01.2.3"),("x","1.2.3?"),("x","1.2.100000")] {
        assert!(cover_path(&json!({"id":id,"version":v})).is_none());
    }
}
#[cfg(test)]
#[test]
fn no_shared_cookie_domain_or_undeployed_origin(){
    assert!(!rollout(None,None));assert!(rollout(Some("1"),None));assert!(!rollout(Some("1"),Some("0")));
    assert!(asset_origin(None).is_none());
    for origin in ["https://game-plugins.giovan.cn","https://game-plugins.invalid","http://host.test","https://x.test/some/path"] {assert!(asset_origin(Some(origin)).is_none())}
    assert_eq!(asset_origin(Some("https://games.example.net")),Some("https://games.example.net"));
}
#[test]
fn plugin_uses_narrow_relative_routes_and_rebuilds_actions() {
    assert!(route("rooms",&json!({"peerId":"wrong"})).is_none());
    assert_eq!(route("browse",&Value::Null).unwrap().1,format!("{ROOT}/catalog?hostApi=1&browse=1"));
    let id="a".repeat(40);
    let a=json!({"id":id,"actionId":"123e4567-e89b-42d3-a456-426614174000","type":"drop","expectedRevision":7,"payload":{"column":2,"winner":1},"url":"ignored"});
    let (_,path,body)=route("action",&a).unwrap();
    assert_eq!(path,format!("{ROOT}/rooms/{id}/actions"));
    assert_eq!(body.unwrap()["payload"],json!({"column":2,"winner":1})); // server template strictly validates payload
    let mut guess=a.clone();guess["type"]=json!("submit-guess");guess["payload"]=json!({"answer":"quiet"});
    assert!(route("action",&guess).is_some());
    guess["payload"]=json!({"constructor":"bad"});assert!(route("action",&guess).is_none());
    assert!(route("http://example.invalid",&a).is_none());
}
