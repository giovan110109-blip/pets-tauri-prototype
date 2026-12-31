use crate::{accounts::Accounts, chat_sync::Snapshot, public_catalog::asset_id};
use serde_json::{json, Value};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

#[derive(Default)]
pub struct Room {
    state: Mutex<View>,
}

#[derive(Default)]
struct View {
    target: Value, visible: Value, revision: u64,
}
impl View {
    fn route(&mut self, target: Value) {
        self.target=target; self.visible=Value::Null; self.revision=0;
    }
    fn report(&mut self, report: &Value) {
        let Some(id)=report["viewId"].as_u64() else {return};
        let Some(rev)=report["revision"].as_u64() else {return};
        let Some(kind)=report["kind"].as_str().filter(|k|matches!(*k,"gomoku"|"draw")) else {return};
        if self.target["viewId"].as_u64()!=Some(id)||self.target["kind"]!=kind||rev<=self.revision{return;}
        self.revision=rev;
        self.visible=match report["gameId"].as_str().filter(|v|crate::games::game_id(v)){
            Some(g)=>json!({"kind":kind,"gameId":g}), None=>Value::Null,
        };
    }
}

fn player_avatar(directory: &Value, id: &str) -> Option<String> {
    let row = directory["friendships"].as_array()?.iter()
        .find(|row| row["canSend"] == true && row["peer"]["id"] == id)?;
    row["peer"]["avatar"].as_str().map(str::to_owned)
}

fn group_portraits(directory: &Value) -> impl Iterator<Item = (&str, &[Value])> {
    directory["groups"].as_array().into_iter().flatten().filter_map(|group| {
        let id = group["conversationId"].as_str()?;
        crate::chat::group_id(id)?;
        let members = group["members"].as_array()?;
        (members.len() >= 2).then(|| (id, &members[..members.len().min(4)]))
    })
}

fn group_initials(directory: &Value) -> Value {
    Value::Object(group_portraits(directory).map(|(id, members)| {
        let initials = members.iter().map(|member| {
            let initial = ["nickname", "username"].iter()
                .find_map(|key| member[*key].as_str()?.trim().chars().next())
                .unwrap_or('联');
            json!(initial)
        }).collect();
        (id.to_owned(), Value::Array(initials))
    }).collect())
}

fn lobby_avatar(directory: &Value, request: &Value) -> Option<String> {
    if let Some(id) = request.as_str().filter(|id| asset_id(id)) {
        return player_avatar(directory, id);
    }
    let group = request["groupId"].as_str()?;
    let slot = usize::try_from(request["slot"].as_u64()?).ok()?;
    let (_, members) = group_portraits(directory).find(|(id, _)| *id == group)?;
    members.get(slot)?["avatar"].as_str().map(str::to_owned)
}

pub fn targets(directory: &Value) -> Vec<Value> {
    let mut list = Vec::new();
    for row in directory["friendships"].as_array().into_iter().flatten() {
        let peer = &row["peer"];
        if row["canSend"] != true || !peer["id"].as_str().is_some_and(asset_id) {
            continue;
        }
        let name = peer["nickname"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .or(peer["username"].as_str())
            .unwrap_or("好友");
        list.push(json!({"peerId":peer["id"],"label":name}));
    }
    for row in directory["groups"].as_array().into_iter().flatten() {
        if row["conversationId"]
            .as_str()
            .and_then(crate::chat::group_id)
            .is_some()
        {
            list.push(json!({"groupId":row["conversationId"],"label":row["name"]}));
        }
    }
    list
}

pub fn same(a: &Value, b: &Value) -> bool {
    a["peerId"] == b["peerId"] && a["groupId"] == b["groupId"]
}

pub(crate) fn viewing(front:&Value,kind:&Value,id:&str)->bool {
    !id.is_empty() && kind.as_str().is_some() && front["kind"]==*kind && front["gameId"].as_str()==Some(id)
}
pub fn foreground(app: &AppHandle) -> Value {
    if app
        .get_webview_window("games")
        .is_some_and(|w| w.is_focused().unwrap_or(false))
    {
        return app.state::<Room>().state.lock().unwrap().visible.clone();
    }
    Value::Null
}

pub fn open(app: &AppHandle, target: Value) -> tauri::Result<()> {
    app.state::<Room>().state.lock().unwrap().route(target);
    if let Some(w) = app.get_webview_window("games") {
        w.unminimize()?;
        w.show()?;
        w.set_focus()?;
        return w.emit("game-route", ());
    }
    let w = WebviewWindowBuilder::new(app, "games", WebviewUrl::App("ui/games.html".into()))
        .title("醒酒器 · 小游戏")
        .inner_size(462., 636.)
        .min_inner_size(320., 360.)
        .resizable(true)
        .visible(false)
        .on_navigation(|url| {
            matches!(
                (url.scheme(), url.host_str()),
                ("tauri", Some("localhost")) | ("http" | "https", Some("tauri.localhost"))
            ) && url.port().is_none()
                && url.username().is_empty()
                && url.password().is_none()
                && url.path() == "/ui/games.html"
        })
        .build()?;
    crate::placement::show(app, &w)
}

pub fn reset(app: &AppHandle) {
    app.state::<Room>().state.lock().unwrap().route(Value::Null);
    if let Some(w) = app.get_webview_window("games") {
        let _ = w.destroy();
    }
}

#[tauri::command]
pub async fn game_room(
    window: WebviewWindow,
    action: String,
    target: Option<Value>,
) -> Result<Value, String> {
    if action=="close"&&window.label()=="games"{
        window.close().map_err(|e|e.to_string())?;
        return Ok(Value::Null);
    }
    let app = window.app_handle();
    let room = app.state::<Room>();
    let accounts = app.state::<Accounts>();
    let (owner, _) = accounts.role_identity().ok_or("请先登录")?;
    let token = accounts.role_token(&owner).ok_or("请先登录")?;
    if action == "open" && matches!(window.label(), "chat" | "pet" | "bubble") {
        open(app, target.unwrap_or_default()).map_err(|e| e.to_string())?;
        return Ok(Value::Null);
    }
    if window.label() != "games" {
        return Err("请从小游戏窗口操作".into());
    }
    match action.as_str() {
        "avatar" => {
            let Some(request) = target.as_ref() else { return Ok(Value::Null) };
            let url = app.state::<Snapshot>().cached_directory(&token)
                .and_then(|data| lobby_avatar(&data, request))
                .and_then(|url| accounts.avatar_url(&url));
            let Some(url) = url else { return Ok(Value::Null) };
            let cache = app.state::<crate::chat::cache::Cache>();
            if let Some(image) = cache.avatar(&owner, &url) {
                let current = accounts.role_token(&owner).as_ref() == Some(&token);
                return Ok(json!(current.then_some(image)));
            }
            let Some(bytes) = accounts.avatar_bytes(&url).await else { return Ok(Value::Null) };
            if accounts.role_token(&owner).as_ref() != Some(&token) {
                return Ok(Value::Null);
            }
            cache.remember_avatar(&owner, &url, &bytes);
            return Ok(json!(crate::chat::cache::avatar_src(&bytes)));
        }
        "route" => {
            let data = app
                .state::<Snapshot>()
                .cached_directory(&token)
                .unwrap_or_default();
            return Ok(
                json!({"target":room.state.lock().unwrap().target.clone(),"players":targets(&data),
                "groupInitials":group_initials(&data),
                "canInvite":data["gameInviteVersion"]==1,"owner":owner,
                "muted":crate::notifications::game_setting(app,&owner)}),
            );
        }
        "playing" => room.state.lock().unwrap().route(target.unwrap_or_default()),
        "viewed" => {
            let report=target.unwrap_or_default();
            let loaded={
                let mut state=room.state.lock().unwrap();
                let previous=state.revision;
                state.report(&report);
                (state.revision>previous && !state.visible.is_null() &&
                    state.visible["gameId"]==state.target["gameId"]).then(||state.target.clone())
            };
            if let Some(target)=loaded {
                if let (Some(kind),Some(id),Some(version))=(target["kind"].as_str(),target["gameId"].as_str(),target["version"].as_u64()){
                    crate::notifications::viewed_game(app,&owner,&token,kind,id,version);
                }
            }
        },
        "mute" => crate::notifications::save_game_mute(app,&owner,target==Some(json!(true)))?,
        _ => return Err("未知操作".into()),
    }
    Ok(Value::Null)
}

#[cfg(test)]
mod view_tests {
    use super::*;
    #[test]
    fn group_avatar_only_uses_directory_preview() {
        let id = "pet-group:aaaaaaaaaaaaaaaaaaaaaaaa";
        let data = json!({"groups":[{"conversationId":id,"members":[
            {"nickname":" 小明","avatar":"cached"}, {"username":"Anna"}, {}, {}, {"avatar":"hidden"}
        ]}]});
        assert_eq!(group_initials(&data), json!({"pet-group:aaaaaaaaaaaaaaaaaaaaaaaa":["小","A","联","联"]}));
        let request = json!({"groupId":id,"slot":0,"url":"caller"});
        assert_eq!(lobby_avatar(&data, &request).as_deref(), Some("cached"));
        assert_eq!(lobby_avatar(&json!({}), &request), None);
        assert_eq!(lobby_avatar(&data, &json!({"groupId":id,"slot":4})), None);
        assert_eq!(lobby_avatar(&data, &json!({"groupId":"pet-group:bbbbbbbbbbbbbbbbbbbbbbbb","slot":0})), None);
    }

    #[test]
    fn player_avatars_are_limited_to_playable_friends() {
        let directory = json!({"friendships":[
            {"canSend":true,"peer":{"id":"a","avatar":"one"}},
            {"canSend":false,"peer":{"id":"b","avatar":"two"}}
        ]});
        assert_eq!(player_avatar(&directory, "a").as_deref(), Some("one"));
        assert_eq!(player_avatar(&directory, "b"), None);
        assert_eq!(player_avatar(&directory, "unknown"), None);
    }

    #[test]
    fn deep_link_is_not_reported_until_loaded_and_stale_views_cannot_restore_it() {
        let mut room=View::default();
        let a="a".repeat(24);let b="b".repeat(24);
        let route=|n:u64|json!({"kind":"draw","peerId":"friend","gameId":a,"viewId":n});
        let seen=|n:u64,r:u64,g:&str|json!({"kind":"draw","gameId":g,"viewId":n,"revision":r});
        room.route(route(1));
        assert!(room.visible.is_null());
        room.report(&seen(1,1,&a));
        room.report(&seen(1,3,&b));
        room.report(&seen(1,2,&a));
        assert_eq!(room.visible["gameId"],b);
        room.route(route(2));room.report(&seen(1,4,&a));assert!(room.visible.is_null());
        room.report(&seen(2,1,&b));assert_eq!(room.visible["gameId"],b);
        room.route(Value::Null);room.report(&seen(2,2,&b));assert!(room.visible.is_null());
    }
}
