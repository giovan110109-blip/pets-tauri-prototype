use crate::{accounts::Accounts,chat,public_catalog::asset_id};
use reqwest::{Method,Url};
use serde_json::{json,Value};
use std::sync::Mutex;
use tauri::{AppHandle,Emitter,Manager,WebviewWindow};

const ROOT:&str="/api/pets/games";
const MAX_BODY:usize=72_000;

#[derive(Default)]
pub struct Notices(Mutex<Option<(String,Value)>>);

fn failed(message:&str)->Value{json!({"ok":false,"message":message})}
fn valid_target(key:&str,id:&str)->bool{
    match key {"peerId"=>asset_id(id),"groupId"=>chat::group_id(id).is_some()||asset_id(id),_=>false}
}
fn route(input:&str,body:Option<&Value>)->Option<(Method,String)>{
    let max_len=if input.starts_with("draw/records?"){320}else{144};
    if input.len()>max_len || input.chars().any(|c|c.is_control()||c.is_whitespace()) {return None;}
    let (name,query)=input.split_once('?').map_or((input,None),|(name,query)|(name,Some(query)));
    match (name,query,body){
        ("draw/records",query,None)=>{
            let Some(q)=query else{return Some((Method::GET,format!("{ROOT}/{name}")))};
            if q.is_empty()||q.contains('#'){return None;}
            let parsed=Url::parse(&format!("http://localhost{ROOT}/{name}?{q}")).ok()?;
            let mut allowed=std::collections::BTreeSet::new();
            let mut encoded=Url::parse(&format!("http://localhost{ROOT}/{name}")).ok()?;
            for (k,v) in parsed.query_pairs(){
                if !allowed.insert(k.to_string()){return None;}
                let valid=match k.as_ref(){
                    "kind"=>matches!(v.as_ref(),"gomoku"|"draw"),
                    "peerId"|"groupId"=>valid_target(&k,&v),
                    "from"|"to"=>!v.is_empty()&&v.len()<=13&&v.bytes().all(|x|x.is_ascii_digit()),
                    "cursor"=>v.len()<=64&&v.split_once('~').is_some_and(|(ms,t)| !ms.is_empty()&&ms.len()<=13&&ms.bytes().all(|x|x.is_ascii_digit())&&t.split_once(':').is_some_and(|(kind,id)|matches!(kind,"draw"|"gomoku")&&game_id(id))),
                    _=>false};
                if !valid{return None;} encoded.query_pairs_mut().append_pair(&k,&v);
            }
            if (allowed.contains("peerId")&&allowed.contains("groupId"))||allowed.contains("from")!=allowed.contains("to"){return None;}
            Some((Method::GET,format!("{}?{}",encoded.path(),encoded.query()?)))
        },
        ("draw/terms"|"draw/overview"|"gomoku/overview",None,None)=>Some((Method::GET,format!("{ROOT}/{name}"))),
        ("gomoku"|"draw"|"gomoku/history"|"draw/history",Some(query),None)=>{
            if query.contains('#'){return None;}
            let parsed=Url::parse(&format!("http://localhost{ROOT}/{name}?{query}")).ok()?;
            let mut parts=parsed.query_pairs();
            let (k,id)=parts.next()?;
            let extra=parts.next();
            if parts.next().is_some()||!valid_target(&k,&id)||name.starts_with("gomoku")&&k!="peerId"{return None;}
            if let Some((param,value)) = &extra {
                let allowed = (name.ends_with("/history") && param=="gameId") ||
                    (name=="draw" && k=="peerId" && matches!(param.as_ref(),"gameId"|"cursor"));
                if !allowed || !game_id(value){return None;}
            }
            let mut encoded=Url::parse(&format!("http://localhost{ROOT}/{name}")).ok()?;
            encoded.query_pairs_mut().append_pair(&k,&id);
            if let Some((k,v))=extra{encoded.query_pairs_mut().append_pair(&k,&v);}
            Some((Method::GET,format!("{}?{}",encoded.path(),encoded.query()?)))
        },
        ("gomoku/start"|"gomoku/move"|"gomoku/cancel"|"gomoku/decline"|"gomoku/resign"|"gomoku/offer"|"draw/cancel"|"draw/start"|"draw/guess"|"draw/reveal"|"draw/next-turn"|"draw/competition",None,Some(body))=>{
            let fields=body.as_object()?;
            let mut targets=["peerId","groupId"].into_iter().filter_map(|k|fields.get(k).map(|v|(k,v)));
            let (key,id)=targets.next()?;
            if targets.next().is_some()||!valid_target(key,id.as_str()?)||name.starts_with("gomoku")&&key!="peerId"||body.to_string().len()>MAX_BODY{return None;}
            Some((Method::POST,format!("{ROOT}/{name}")))
        },
        _=>None,
    }
}
fn ceased_action<'a>(kind:&str,game:&'a Value)->Option<(&'a str,u64)>{
    let id=game["id"].as_str().filter(|id|game_id(id))?;
    let version=game["version"].as_u64()?;
    let status=game["status"].as_str()?;
    let done=match kind {
        "draw"=>matches!(status,"cancelled"|"expired"|"revealed"|"ended"|"finished")
            || status=="active"&&game["myCanGuess"]==false,
        "gomoku"=>matches!(status,"won"|"draw"|"cancelled"|"declined"|"expired") && game["offer"].is_null()
            || status=="active"&&game["turn"].as_str().zip(game["you"].as_str()).is_some_and(|(turn,you)|turn!=you),
        _=>false,
    };
    done.then_some((id,version))
}
#[tauri::command]
pub async fn pet_game_request(window:WebviewWindow,path:String,body:Option<Value>)->Value{
    if !matches!(window.label(),"chat"|"games"){return failed("请从互动窗口操作。");}
    request(&window,&path,body).await
}
pub(crate) async fn request(window:&WebviewWindow,path:&str,body:Option<Value>)->Value{
    let Some((method,path))=route(path,body.as_ref())else{return failed("互动游戏请求无效。");};
    let accounts=window.state::<Accounts>();
    let Some((owner,_))=accounts.role_identity()else{return failed("请登录桌宠。");};
    let Some(token)=accounts.role_token(&owner)else{return failed("请登录桌宠。");};
    let response=accounts.request(method,&path,Some(&token),body,None).await;
    if accounts.role_identity().is_none_or(|(id,_)|id!=owner)||accounts.role_token(&owner).as_deref()!=Some(token.as_str()){
        return failed("账号已切换。");
    }
    match response{
        Ok(data) if data.is_object()=>{
            let relative=path.strip_prefix(ROOT).unwrap_or("").trim_start_matches('/');
            let kind=relative.split(['/', '?']).next().unwrap_or("");
            if !relative.contains("/history") {
                if let Some((id,version))=ceased_action(kind,&data["game"]){
                    crate::notifications::consume_game(window.app_handle(),&owner,&token,kind,id,version);
                }
            }
            let message=&data["gameMessage"];
            if message["gameNotice"]==true && message["sender"]=="pet" && message["senderId"]==owner &&
                message["id"].as_str().is_some_and(asset_id) && message["conversationId"].as_str().is_some_and(chat::conversation){
                let rows=std::slice::from_ref(message);
                window.state::<chat::cache::Cache>().remember_live(&owner,rows);
                if let Some(chat)=window.get_webview_window("chat"){let _=chat.emit("prototype-chat-messages",rows);}
            }
            json!({"ok":true,"data":data})
        },
        Ok(_)=>failed("互动游戏响应无效。"),
        Err(e) if e.status()==404=>json!({"ok":false,"status":404,"message":e.message}),
        Err(e)=>json!({"ok":false,"status":e.status(),"message":e.message}),
    }
}

pub(crate) fn game_id(id:&str)->bool{
    (16..=64).contains(&id.len())&&id.bytes().all(|b|b.is_ascii_hexdigit()||b==b'-')
}
pub(crate) fn clean(input:&Value)->Vec<Value>{
    input.as_array().into_iter().flatten().take(20).filter_map(|row|{
        let kind=row["kind"].as_str().filter(|kind|matches!(*kind,"gomoku"|"draw"))?;
        let id=row["gameId"].as_str().filter(|id|game_id(id))?;
        let version=row["version"].as_u64().filter(|n|*n<=9_007_199_254_740_991)?;
        let mut notice=json!({"kind":kind,"gameId":id,"version":version});
        if let Some(peer)=row["peerId"].as_str().filter(|id|asset_id(id)){
            if !row["groupId"].is_null(){return None;}
            notice["peerId"]=json!(peer);
        }else if kind=="draw" && row["peerId"].is_null(){
            let group=row["groupId"].as_str().filter(|id|valid_target("groupId",id))?;
            notice["groupId"]=if group.starts_with("pet-group:"){json!(group)}else{json!(format!("pet-group:{group}"))};
        }else{return None;}
        if matches!(row["event"].as_str(),Some("invite"|"turn"|"guess")){notice["event"]=row["event"].clone();}
        Some(notice)
    }).collect()
}
fn emit(app:&AppHandle,data:&Value){
    for label in ["pet","chat","games"]{
        if let Some(window)=app.get_webview_window(label){let _=window.emit("prototype-game-notices",data);}
    }
}
pub fn publish(app:&AppHandle,owner:&str,input:&Value){
    let data=json!(clean(input));
    let state=app.state::<Notices>();
    let changed=if let Ok(mut previous)=state.0.lock(){
        if previous.as_ref().is_some_and(|(p_owner,p_data)|p_owner==owner&&p_data==&data){false}
        else{*previous=Some((owner.into(),data.clone()));true}
    }else{false};
    if changed{emit(app,&data);}
}
pub fn clear(app:&AppHandle){
    crate::game_room::reset(app);
    let state=app.state::<Notices>();
    if let Ok(mut data)=state.0.lock(){*data=None;}
    emit(app,&json!([]));
}
#[tauri::command]
pub fn pet_game_notices(window:WebviewWindow)->Value{
    if !matches!(window.label(),"pet"|"chat"|"games"){return json!([]);}
    let Some((owner,_))=window.state::<Accounts>().role_identity()else{return json!([]);};
    let state=window.state::<Notices>();
    let data=state.0.lock().ok().and_then(|v|v.as_ref().filter(|(id,_)|id==&owner).map(|(_,data)|data.clone()));
    data.unwrap_or_else(||json!([]))
}
#[cfg(test)]
#[test]
fn waiting_or_finished_game_no_longer_requires_me(){
    let id="a111111111111111";
    let draw=|can:bool,left:u64,status:&str|json!({"id":id,"version":8,"status":status,"myCanGuess":can,"myAttemptsLeft":left});
    assert_eq!(ceased_action("draw",&draw(false,0,"active")),Some((id,8)));
    assert_eq!(ceased_action("draw",&draw(false,2,"active")),Some((id,8)));
    assert_eq!(ceased_action("draw",&draw(false,0,"revealed")),Some((id,8)));
    assert_eq!(ceased_action("draw",&draw(true,2,"active")),None);
    assert_eq!(ceased_action("gomoku",&json!({"id":id,"version":8,"status":"active","you":"white","turn":"black"})),Some((id,8)));
    assert_eq!(ceased_action("gomoku",&json!({"id":id,"version":9,"status":"active","you":"white","turn":"white"})),None);
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn game_ipc_only_allows_expected_paths_and_target_scope(){
        let id="a".repeat(24);
        assert!(route(&format!("draw?groupId=pet-group:{id}"),None).is_some());
        assert!(route(&format!("gomoku?peerId={id}"),None).is_some());
        assert!(route("draw/terms",None).is_some());
        for path in ["draw/records","draw/records?kind=draw&from=1000&to=2000","draw/records?cursor=123~draw:0123456789abcdef01234567"]{assert!(route(path,None).is_some());}
        for path in ["draw/records?owner=other","draw/records?kind=draw&kind=gomoku","draw/records?from=100","draw/records?cursor=bad"]{assert!(route(path,None).is_none());}
        for path in ["draw/overview","gomoku/overview"]{assert!(route(path,None).is_some());}
        assert!(route(&format!("draw/history?groupId=pet-group:{id}&gameId={id}"),None).is_some());
        assert!(route(&format!("gomoku/history?peerId={id}&gameId={id}"),None).is_some());
        assert!(route(&format!("draw?peerId={id}&gameId={id}"),None).is_some());
        assert!(route(&format!("draw?peerId={id}&cursor={id}"),None).is_some());
        assert!(route(&format!("draw?groupId={id}&gameId={id}"),None).is_none());
        assert!(route(&format!("draw?peerId={id}&cursor=bad"),None).is_none());
        assert!(route(&format!("draw?peerId={id}&gameId={id}&cursor={id}"),None).is_none());
        assert!(route(&format!("gomoku?peerId={id}&gameId={id}"),None).is_none());
        assert!(route(&format!("draw/history?peerId={id}&gameId=123"),None).is_none());
        assert!(route("draw/competition",Some(&json!({"groupId":id,"command":"ready"}))).is_some());
        assert!(route("gomoku/cancel",Some(&json!({"peerId":id}))).is_some());
        assert!(route("draw/cancel",Some(&json!({"groupId":id}))).is_some());
        assert!(route("gomoku/cancel",Some(&json!({"groupId":id}))).is_none());
        assert!(route("gomoku/decline",Some(&json!({"peerId":id,"gameId":"game"}))).is_some());
        assert!(route("gomoku/decline",Some(&json!({"groupId":id}))).is_none());
        assert!(route("gomoku/decline",None).is_none());
        assert!(route("gomoku/resign",Some(&json!({"peerId":id,"gameId":"game","version":2}))).is_some());
        assert!(route("gomoku/resign",Some(&json!({"groupId":id}))).is_none());
        assert!(route("gomoku/resign",None).is_none());
        assert!(route("draw/guess",Some(&json!({"peerId":id,"answer":"x"}))).is_some());
        for path in [format!("gomoku?groupId={id}"),format!("draw?peerId={id}&groupId={id}"),format!("draw?peerId={id}%2f"),"../auth/session".into(),"draw/guess".into()] {
            assert!(route(&path,None).is_none(),"{path}");
        }
        assert!(route("gomoku/start",Some(&json!({"groupId":id}))).is_none());
        assert!(route("draw/start",Some(&json!({"groupId":id,"peerId":id}))).is_none());
        assert!(route("draw/start",Some(&json!({"peerId":id,"strokes":"x".repeat(MAX_BODY)}))).is_none());
    }
    #[test]
    fn notice_payload_keeps_only_game_ids_and_targets(){
        let id="a".repeat(24);
        let valid=json!({"kind":"draw","gameId":id,"version":1,"groupId":id,"answer":"should not arrive"});
        let invalid=json!({"kind":"gomoku","gameId":id,"version":1,"groupId":id});
        let notices=clean(&json!([valid,invalid]));
        assert_eq!(json!(notices),json!([{"kind":"draw","gameId":id,"version":1,"groupId":format!("pet-group:{id}")}]));
    }
}
