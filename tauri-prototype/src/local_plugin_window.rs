// The stand-alone macOS debug renderer gets an approved static bundle and a
// per-player state projection. It has no account, Tauri bridge, or network.
use crate::{accounts::Accounts,game_plugins::{bounded_json,route}};
use reqwest::Method;
use serde_json::{json,Value};
use std::{process::Stdio,time::Duration};
use tauri::{Manager,WebviewWindow};
use tokio::{io::{AsyncBufReadExt,AsyncReadExt,AsyncWriteExt,BufReader},process::{ChildStdin,Command}};
static OPEN:std::sync::atomic::AtomicBool=std::sync::atomic::AtomicBool::new(false);
struct OneWindow;
impl Drop for OneWindow{fn drop(&mut self){OPEN.store(false,std::sync::atomic::Ordering::Release)}}

#[cfg(source_window)]
const HELPER: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/GameWindow"));
#[cfg(not(source_window))]
const HELPER: &[u8] = &[];

fn allowed(isolated: bool, local: Option<&str>, rollout: Option<&str>, wk: Option<&str>) -> bool {
    if isolated { return local == Some("1") }
    local.is_none() && [rollout, wk].iter().all(|v| matches!(v, None | Some("1")))
}

pub fn enabled(a: &Accounts) -> bool {
    !HELPER.is_empty() && allowed(a.is_isolated(),
        std::env::var("GIOVAN_GAME_PLUGIN_LOCAL_MAC").ok().as_deref(),
        std::env::var("GIOVAN_GAME_PLUGIN_V1").ok().as_deref().or(option_env!("GIOVAN_GAME_PLUGIN_V1")),
        std::env::var("GIOVAN_PLUGIN_WKWEBVIEW_VERIFIED").ok().as_deref().or(option_env!("GIOVAN_PLUGIN_WKWEBVIEW_VERIFIED")))
}

fn install_helper(dir: &std::path::Path) -> std::io::Result<std::path::PathBuf> {
    use std::{io::Write, os::unix::fs::OpenOptionsExt};
    let path = dir.join("GameWindow");
    let mut file = std::fs::OpenOptions::new().create_new(true).write(true).mode(0o700).open(&path)?;
    file.write_all(HELPER)?;
    Ok(path)
}
fn session(accounts:&Accounts,owner:&str,token:&str)->bool{
    accounts.role_identity().is_some_and(|(x,_)|x==owner)&&accounts.role_token(owner).as_deref()==Some(token)
}
fn seat(v:&Value)->bool{matches!(v.as_u64(),Some(0|1))}
fn room_projection(room:&Value)->Option<Value>{
    let state=&room["gameState"];
    let status=room["status"].as_str()?;
    if !matches!(status,"active"|"finished"|"cancelled")||(!room["turnSeat"].is_null()&&!seat(&room["turnSeat"]))||
        !seat(&room["selfSeat"])||room["revision"].as_u64().filter(|n|*n<=9_007_199_254_740_991).is_none()||
        !state.is_object()||!bounded_json(state,0)||state.to_string().len()>64*1024{return None}
    let tim=|k:&str| room[k].as_str().filter(|s|s.len()<=40).map(|s|json!(s)).unwrap_or(Value::Null);
    let result=&room["result"];
    let outcome=if result.is_object()&&(result["winnerSeat"].is_null()||seat(&result["winnerSeat"])){
        json!({"winnerSeat":result["winnerSeat"],"reason":result["reason"].as_str().filter(|x|x.len()<=40).unwrap_or("")})
    }else{Value::Null};
    Some(json!({"mode":room["mode"].as_str().filter(|x|x.len()<=32),"selfSeat":room["selfSeat"],"turnSeat":room["turnSeat"],
        "status":status,"revision":room["revision"],"gameState":state,"deadlineAt":tim("deadlineAt"),"serverNow":tim("serverNow"),"result":outcome}))
}
// Keep envelope metadata and any future server-only fields out of WebKit.
fn static_files(mut data: Value) -> Option<Value> {
    let entry=data["entry"].as_str()?.to_owned();
    if entry.is_empty() || entry.len()>220 {return None}
    let files=data["files"].as_array_mut()?;
    if files.is_empty() || files.len()>250 {return None}
    let mut remaining=15*1024*1024;
    for file in files {
        file.as_object_mut()?.retain(|k,_|matches!(k.as_str(),"path"|"mime"|"base64"));
        let b=file["base64"].as_str()?;
        if b.len()%4!=0 || b.len()>11_184_812 || file["path"].as_str()?.len()>220 || file["mime"].as_str()?.len()>64 {return None}
        let size=b.len()/4*3-usize::from(b.ends_with('='))-usize::from(b.ends_with("=="));
        if size>8*1024*1024 || size>remaining {return None}
        remaining-=size;
    }
    data.as_object_mut()?.retain(|k,_|matches!(k.as_str(),"entry"|"files"));
    Some(data)
}
fn script_json(data:&Value)->String{data.to_string().replace('<',"\\u003c").replace('\u{2028}',"\\u2028").replace('\u{2029}',"\\u2029")}
fn document(bundle:&Value,view:&Value)->String{
    format!(r#"<!doctype html><meta charset="UTF-8"><title>小游戏</title><style>body{{font:system-ui;margin:0;padding:16px}}iframe{{width:100%;height:calc(100vh - 44px);border:0}}</style><body><p role="status">正在打开游戏</p><main></main><script>{}
{}
{}
try{{boot({},{})}}catch{{document.querySelector('[role=status]').textContent='游戏包验证失败。'}};</script></body>"#,
        include_str!("../local-plugin/bundle-document.js"),include_str!("../../ui/game-plugins.js"),include_str!("../local-plugin/host.js"),
        script_json(bundle),script_json(view))
}
async fn write(pipe:&mut ChildStdin,v:&Value)->Result<(),()>{
    let mut bytes=v.to_string().into_bytes();bytes.push(10);
    tokio::time::timeout(Duration::from_secs(5),pipe.write_all(&bytes)).await.map_err(|_|())?.map_err(|_|())
}
async fn read_room(a:&Accounts,path:&str,token:&str,id:&str,expected:Option<(&Value,&Value)>)->Option<(Value,Value)>{
    let r=a.request(Method::GET,path,Some(token),None,None).await.ok()?.get("room")?.clone();
    if r["id"].as_str()!=Some(id)||r["assetTransport"]!="bundle" {return None}
    if !["gameId","gameVersion"].iter().all(|&k|r[k].as_str().is_some_and(|s|!s.is_empty()&&s.len()<=64)){return None}
    if expected.is_some_and(|(game,ver)|r["gameId"]!=*game||r["gameVersion"]!=*ver){return None}
    let view=room_projection(&r)?;
    Some((r,view))
}
pub async fn launch(window:WebviewWindow,id:String,owner:String,token:String)->Result<(), &'static str>{
    let accounts=window.state::<Accounts>();
    if !enabled(&accounts){return Err("本机隔离窗口不可用。")}
    if !session(&accounts,&owner,&token){return Err("账号已切换。")}
    let one=OPEN.compare_exchange(false,true,std::sync::atomic::Ordering::AcqRel,std::sync::atomic::Ordering::Relaxed);
    if one.is_err(){return Err("请先关闭已有的本机游戏窗口。")}
    let one=OneWindow;
    let path=format!("/api/pets/game-plugins/rooms/{id}");
    let (room,mut view)=read_room(&accounts,&path,&token,&id,None).await.ok_or("无权打开此房间或对局已结束。")?;
    if view["status"]!="active"{return Err("对局尚未开始或已结束。")}
    let bundle=accounts.local_plugin_room_bundle(&id,&token).await.map_err(|_|"无法取得此房间的游戏包。")?;
    if !session(&accounts,&owner,&token){return Err("账号已切换。")}
    let bundle=static_files(bundle).ok_or("游戏包格式或大小不合规。")?;
    let temp=tempfile::Builder::new().prefix("giovan-window-rules-").tempdir().map_err(|_|"无法准备本机游戏窗口。")?;
    let exec=install_helper(temp.path()).map_err(|_|"无法准备隔离程序。")?;
    let mut child=Command::new(exec).arg(temp.path()).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null())
        .env_clear().kill_on_drop(true).spawn().map_err(|_|"无法启动独立游戏窗口。")?;
    let mut input=child.stdin.take().ok_or("本机窗口管道不可用。")?;
    let output=child.stdout.take().ok_or("本机窗口管道不可用。")?;
    let init=json!(document(&bundle,&view));
    write(&mut input,&init).await.map_err(|_|"本机游戏窗口未能打开。")?;
    let mut out=BufReader::new(output);
    let mut hello=Vec::new();
    let mut handshake=(&mut out).take(64);
    let ready=tokio::time::timeout(Duration::from_secs(15),handshake.read_until(b'\n',&mut hello)).await;
    if !matches!(ready, Ok(Ok(_))) || serde_json::from_slice::<Value>(&hello).ok()!=Some(json!({"ready":true}))
        || !session(&accounts,&owner,&token) {
        let _=child.kill().await;
        return Err("游戏未就绪，请检查游戏包或重新打开。")
    }
    tauri::async_runtime::spawn(async move{
        let (_hold,_tmp)=(one,temp);
        let accounts=window.state::<Accounts>();

        let mut line=Vec::with_capacity(1024);
        // Keep a close event distinct from reading a partial line.
        loop{
            if !session(&accounts,&owner,&token) {break}
            let remaining=12*1024+1-line.len();
            match tokio::time::timeout(Duration::from_secs(2),(&mut out).take(remaining as u64).read_until(b'\n',&mut line)).await {
                Ok(Ok(n)) if n>0 && line.len()<=12*1024 && line.last()==Some(&b'\n')=>{
                    let item=serde_json::from_slice::<Value>(&line).unwrap_or(Value::Null);line.clear();
                    let Some(ack)=item["id"].as_str().filter(|s|!s.is_empty()&&s.len()<=80) else {continue};
                    let mut action=item["action"].clone();
                    if !action.is_object(){continue}
                    action["id"]=json!(id);
                    let mut ok=false;
                    if (view["turnSeat"].is_null()||view["turnSeat"]==view["selfSeat"])&&session(&accounts,&owner,&token)&&view["status"]=="active"&&action["expectedRevision"]==view["revision"]{
                        if let Some((method,path,body))=route("action",&action){
                            ok=accounts.request(method,&path,Some(&token),body,None).await.is_ok();
                        }
                    }
                    if !session(&accounts,&owner,&token){break}
                    let next=read_room(&accounts,&path,&token,&id,Some((&room["gameId"],&room["gameVersion"]))).await;
                    if let Some((_,next))=next{view=next}else{break}
                    if !session(&accounts,&owner,&token) || write(&mut input,&json!({"id":ack,"ok":ok,"room":view})).await.is_err(){break}
                }
                Err(_)=>{
                    if !line.is_empty(){break}
                    let next=read_room(&accounts,&path,&token,&id,Some((&room["gameId"],&room["gameVersion"]))).await;
                    if let Some((_,next))=next{view=next}else{break}
                    if !session(&accounts,&owner,&token) || write(&mut input,&json!({"room":view})).await.is_err(){break}
                }
                _=>break,
            }
        }
        let _=write(&mut input,&json!({"closed":true})).await;
        // The temp directory outlives the child, including rule store usage.
        let _=child.kill().await;
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_static_files_cross_the_pipe() {
        let f=json!({"path":"a.html","mime":"text/html","base64":"YQ==","cookie":"secret"});
        let clean=static_files(json!({"entry":"a.html","files":[f],"token":"secret"})).unwrap();
        assert!(!clean.to_string().contains("secret"));
        assert_eq!(clean["files"][0]["base64"],"YQ==");
        assert!(static_files(json!({"entry":"a.html","files":vec![f;251]})).is_none());
        assert!(static_files(json!({"entry":"a.html","files":[{"base64":"A"}]})).is_none());
    }
    #[test]
    fn source_window_policy() {
        assert!(allowed(false,None,None,None));
        assert!(allowed(true,Some("1"),None,None));
        assert!(!allowed(true,None,None,None));
        assert!(!allowed(false,Some("1"),None,None));
        assert!(!allowed(false,None,Some("0"),None));
        assert!(!allowed(false,None,None,Some("0")));
        let dir=tempfile::tempdir().unwrap();
        let path=install_helper(dir.path()).unwrap();
        assert_eq!(std::fs::read(path).unwrap(),HELPER);
        assert!(install_helper(dir.path()).is_err());
    }
    #[test]
    fn local_window_projection_omits_identifiers_and_sanitizes_embedded_data() {
        let raw=json!({"id":"room","peerId":"peer","token":"credential","entryUrl":"https://unused.invalid",
            "internalState":{"secret":true},"selfSeat":0,"turnSeat":null,"revision":7,"status":"active","mode":"shared-care",
            "gameState":{"growth":3,"waterable":true},"result":null,"deadlineAt":null,"serverNow":"2026-12-21T10:00:00.000Z"});
        let projected=room_projection(&raw).unwrap();
        assert_eq!(projected["gameState"],raw["gameState"]);
        for key in ["id","peerId","token","entryUrl","internalState"]{assert!(projected.get(key).is_none())}
        assert_eq!(projected["turnSeat"],Value::Null);
        assert_eq!(projected["result"],Value::Null);
        assert!(script_json(&json!({"entry":"</script><iframe>"})).contains("\\u003c/script>"));
        let mut bad=raw;bad["gameState"]=json!({"constructor":"bad"});assert!(room_projection(&bad).is_none());
    }
}
