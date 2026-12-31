use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{multipart, Client, Method, Response, Url};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    sync::{Mutex, MutexGuard},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

const PROD: &str = "https://pets-api.giovan.cn";
const MIB: usize = 1024 * 1024;
type Result<T> = std::result::Result<T, Failure>;

#[derive(Debug)]
pub struct Failure {
    status: u16,
    transport: bool,
    pub message: String,
    pub retry_after:Option<u64>,
}

impl Failure {
    pub(crate) fn status(&self)->u16{self.status}
    pub(crate) fn is_transport(&self)->bool{self.transport}
    pub fn invalid(message: &str) -> Self {
        Self { status: 0, transport:false, message: message.into(), retry_after:None }
    }

    fn network() -> Self {
        Self { transport:true, ..Self::invalid("无法连接桌宠服务，请稍后重试。") }
    }

    fn invalid_session() -> Self {
        Self::invalid("账号已切换，请重新打开窗口。")
    }
}

#[derive(Clone, Deserialize)]
struct Account {
    id: String,
    username: String,
    nickname: Option<String>,
    bio: Option<String>,
    avatar: Option<String>,
    #[serde(rename = "roleId")]
    role: Option<String>,
}

fn read_account(value: &Value) -> Result<Account> {
    let mut account = serde_json::from_value::<Account>(value.clone())
        .map_err(|_| Failure::invalid("服务返回了无效的桌宠账号。"))?;
    if account.id.len() != 24 || !account.id.bytes().all(|b| b.is_ascii_hexdigit()) ||
        account.username.trim().is_empty() || account.username.len() > 512 {
        return Err(Failure::invalid("服务返回了无效的桌宠账号。"));
    }
    account.id.make_ascii_lowercase();
    account.avatar = account.avatar.filter(|value| value.len() <= 2048);
    account.bio = account.bio.filter(|value| value.chars().count() <= 120);
    Ok(account)
}

#[derive(Clone)]
struct Session {
    token: String,
    account: Account,
    avatar_cache: Option<(String, String)>,
}

#[derive(Default)]
struct Memory {
    generation: u64,
    session: Option<Session>,
}

pub struct Accounts {
    http: Client,
    origin: Url,
    state: Mutex<Memory>,
    session_changes:tokio::sync::watch::Sender<u64>,
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    keychain: Option<keyring::Entry>,
    isolated: bool,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Change { Nickname, Bio, Avatar, Password }

#[derive(Deserialize)]
pub struct AvatarInput {
    mime: String,
    base64: String,
}

pub(crate) fn image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() < 12 { return None; }
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") { Some("image/png") }
    else if bytes.starts_with(&[255, 216, 255]) { Some("image/jpeg") }
    else if bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" { Some("image/webp") }
    else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") { Some("image/gif") }
    else { None }
}

impl AvatarInput {
    fn validate(&self, max: usize) -> Result<Vec<u8>> {
        let err = || Failure::invalid("请选择大小符合要求的 PNG、JPG 或 WebP 图片。");
        if self.base64.len() > max.div_ceil(3) * 4 { return Err(err()); }
        let bytes = STANDARD.decode(&self.base64).map_err(|_| err())?;
        if bytes.len() > max || !matches!(self.mime.as_str(), "image/png" | "image/jpeg" | "image/webp") ||
            image_mime(&bytes) != Some(self.mime.as_str()) {
            return Err(err());
        }
        Ok(bytes)
    }
}

pub(crate) async fn bounded(mut response: Response, max: usize) -> Result<Vec<u8>> {
    if response.content_length().is_some_and(|size| size > max as u64) {
        return Err(Failure::invalid("服务器响应过大。"));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| Failure::network())? {
        if chunk.len() > max - bytes.len() { return Err(Failure::invalid("服务器响应过大。")); }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

impl Accounts {
    pub fn new(override_url: Option<String>) -> Result<Self> {
        let origin = Url::parse(override_url.as_deref().unwrap_or(PROD))
            .map_err(|_| Failure::invalid("桌宠服务地址无效。"))?;
        if override_url.is_some() && !(origin.scheme() == "http" && matches!(origin.host_str(), Some("127.0.0.1" | "[::1]")) &&
            origin.username().is_empty() && origin.password().is_none() && origin.path() == "/" &&
            origin.query().is_none() && origin.fragment().is_none()) {
            return Err(Failure::invalid("实验环境只允许指定本机回环测试服务。"));
        }
        let mut client = Client::builder().redirect(reqwest::redirect::Policy::none()).timeout(Duration::from_secs(8));
        if override_url.is_some() { client = client.no_proxy(); }
        let http = client.build().map_err(|_| Failure::network())?;
        let isolated = override_url.is_some();
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        let keychain = if isolated { None } else {
            keyring::Entry::new("cn.giovan.pets-tauri-prototype", "desktop-session").ok()
        };
        Ok(Self { http, origin, state: Mutex::new(Memory::default()), session_changes:tokio::sync::watch::channel(0).0,
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            keychain, isolated })

    }

    pub(crate) fn session_changes(&self)->tokio::sync::watch::Receiver<u64>{
        self.session_changes.subscribe()
    }
    fn notify_session(&self){self.session_changes.send_modify(|n|*n=n.wrapping_add(1));}

    fn memory(&self) -> MutexGuard<'_, Memory> {
        self.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn signed_in(&self) -> bool {
        self.memory().session.is_some()
    }

    pub(crate) fn menu_name(&self) -> Option<String> {
        let state=self.memory();
        let account=&state.session.as_ref()?.account;
        Some(account.nickname.as_deref().filter(|s|!s.trim().is_empty()).unwrap_or(&account.username).to_owned())
    }

    pub fn role_identity(&self) -> Option<(String, Option<String>)> {
        let memory = self.memory();
        let account = &memory.session.as_ref()?.account;
        Some((account.id.clone(), account.role.clone()))
    }

    pub(crate) fn role_token(&self, owner: &str) -> Option<String> {
        let state=self.memory();
        let current=state.session.as_ref().filter(|session|session.account.id==owner)?;
        Some(current.token.clone())
    }

    pub fn is_isolated(&self) -> bool { self.isolated }
    pub(crate) fn public_http(&self) -> (&Client, &Url) { (&self.http, &self.origin) }

    pub async fn report_role(&self, owner: &str, role: &str) -> Result<()> {
        let account = self.session()?;
        if account.account.id != owner { return Err(Failure::invalid_session()); }
        self.request(Method::PUT, "/api/pets/quick-reminders/active-role", Some(&account.token),
            Some(json!({ "roleKey": role, "source": "selection" })), None).await?;
        Ok(())
    }

    pub fn cancel_login(&self) {
        self.memory().generation += 1;
    }

    fn remember_token(&self, _token: Option<&str>) {
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        if let Some(entry) = &self.keychain {
            let result = match _token {
                Some(token) => entry.set_password(token),
                None => entry.delete_credential(),
            };
            if !matches!(result, Ok(()) | Err(keyring::Error::NoEntry)) {
                // Never fall back to plaintext, or expose the credential/error payload.
                eprintln!("prototype system credential store is unavailable");
            }
        }
    }

    pub async fn restore(&self) {
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        {
            let generation = self.memory().generation;
            let Some(token) = self.keychain.as_ref().and_then(|entry| entry.get_password().ok()) else { return; };
            if !valid_token(&token) { self.remember_token(None); return; }
            let result = self.request(Method::GET, "/api/pets/auth/session", Some(&token), None, None).await;
            let mut state = self.memory();
            if state.generation != generation || state.session.is_some() { return; }
            match result {
                Ok(data) => {
                    if let Ok(account) = read_account(&data["account"]) {
                        state.session = Some(Session { token, account, avatar_cache: None });
                        self.notify_session();
                    } else { self.remember_token(None); }
                }
                Err(error) if matches!(error.status, 401 | 403) => self.remember_token(None),
                Err(_) => {}
            }
        }
    }

    pub(crate) async fn request(&self, method: Method, path: &str, token: Option<&str>,
        body: Option<Value>, image: Option<(String, Vec<u8>)>) -> Result<Value> {
        self.request_with_limit(method,path,token,body,image,MIB).await
    }

    #[cfg(all(target_os="macos",debug_assertions))]
    pub(crate) async fn local_plugin_room_bundle(&self, id:&str, token:&str) -> Result<Value> {
        if !crate::local_plugin_window::enabled(self) || id.len()!=40 || !id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
            return Err(Failure::invalid("无效的本机游戏包请求。"));
        }
        self.request_with_limit(Method::GET,&format!("/api/pets/game-plugins/rooms/{id}/bundle"),Some(token),None,None,21*MIB).await
    }

    async fn request_with_limit(&self, method:Method,path:&str,token:Option<&str>,body:Option<Value>,image:Option<(String,Vec<u8>)>,limit:usize)->Result<Value>{
        let url = self.origin.join(path).map_err(|_| Failure::network())?;
        let timestamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis();
        let mut call = self.http.request(method, url)
            .header("x-request-timestamp", timestamp.to_string()).header("cache-control", "no-store");
        if let Some(token) = token { call = call.bearer_auth(token); }
        if path == "/api/admin/register" { call = call.header("x-pets-registration", "1"); }
        if let Some((mime, bytes)) = image {
            let part = multipart::Part::bytes(bytes).file_name("avatar")
                .mime_str(&mime).map_err(|_| Failure::invalid("头像格式无效。"))?;
            call = call.header("x-pets-avatar", "1").multipart(multipart::Form::new().part("file", part));
        } else if let Some(body) = body { call = call.json(&body); }
        let response = call.send().await.map_err(|_| Failure::network())?;
        let status = response.status();
        let retry_header=response.headers().get(reqwest::header::RETRY_AFTER)
            .and_then(|value|value.to_str().ok()).and_then(|value|value.parse::<u64>().ok());
        let bytes = bounded(response, limit).await?;
        let payload = serde_json::from_slice::<Value>(&bytes).unwrap_or(Value::Null);
        if !status.is_success() || payload["success"] != true {
            let retry_after=if status.as_u16()==429 {
                let value=&payload["details"]["retryAfterSeconds"];
                value.as_u64().or_else(||value.as_str().and_then(|n|n.parse::<u64>().ok()))
                    .or(retry_header).filter(|n|(1..=300).contains(n))
            } else {None};
            return Err(Failure { status: status.as_u16(), transport:false, retry_after, message: payload["message"].as_str()
                .filter(|text| !text.is_empty()).map(|text| text.chars().take(160).collect())
                .unwrap_or_else(|| "无法验证桌宠账号，请稍后重试。".into()) });
        }
        Ok(payload["data"].clone())
    }

    pub async fn register(&self, username: &str, nickname: &str, password: &str, avatar: AvatarInput) -> Result<()> {
        let username = username.trim().to_ascii_lowercase();
        let nickname = nickname.trim();
        let valid_name = (3..=32).contains(&username.len()) && username.as_bytes()[0].is_ascii_alphanumeric()
            && username.bytes().all(|b| b.is_ascii_alphanumeric() || b.is_ascii() && b"._-".contains(&b));
        if !valid_name || !(1..=30).contains(&nickname.chars().count()) || !valid_password(password) {
            return Err(Failure::invalid("请检查账号、昵称和密码。"));
        }
        avatar.validate(MIB)?;
        let result = self.request(Method::POST, "/api/admin/register", None,
            Some(json!({ "username": username, "nickname": nickname, "password": password,
                "avatar": { "mime": avatar.mime, "base64": avatar.base64 } })), None).await?;
        if read_account(&result["account"])?.username != username {
            return Err(Failure::invalid("服务返回了无效的注册响应。"));
        }
        Ok(())
    }

    pub async fn login(&self, username: &str, password: &str) -> Result<()> {
        let username = username.trim();
        if username.is_empty() || username.encode_utf16().count() > 128 || password.is_empty() ||
            password.encode_utf16().count() > 256 {
            return Err(Failure::invalid("请输入有效的账号和密码。"));
        }
        let generation = {
            let mut state = self.memory();
            state.generation += 1;
            state.generation
        };
        let data = self.request(Method::POST, "/api/pets/auth/login", None,
            Some(json!({ "username": username, "password": password })), None).await?;
        let token = data["token"].as_str().filter(|value| valid_token(value))
            .ok_or_else(|| Failure::invalid("服务返回了无效的桌宠会话。"))?.to_owned();
        let account = read_account(&data["account"])?;
        let (stale, old) = {
            let mut state = self.memory();
            if state.generation != generation { (true, None) }
            else {
                self.remember_token(Some(&token));
                (false, state.session.replace(Session { token: token.clone(), account, avatar_cache: None }))
            }
        };
        if stale {
            let token_is_current = self.memory().session.as_ref().is_some_and(|session| session.token == token);
            if !token_is_current { self.revoke(&token).await; }
            return Err(Failure::invalid("登录请求已取消。"));
        }
        self.notify_session();
        if let Some(old) = old.filter(|old| old.token != token) { self.revoke(&old.token).await; }
        Ok(())
    }

    async fn revoke(&self, token: &str) {
        let _ = self.request(Method::POST, "/api/pets/auth/logout", Some(token), None, None).await;
    }

    pub async fn logout(&self) {
        let old = {
            let mut state = self.memory();
            state.generation += 1;
            self.remember_token(None);
            state.session.take()
        };
        self.notify_session();
        if let Some(old) = old { self.revoke(&old.token).await; }
    }

    fn session(&self) -> Result<Session> {
        self.memory().session.clone().ok_or_else(|| Failure::invalid("请先登录桌宠账号。"))
    }

    pub async fn update(&self, change: Change, value: Option<String>, old_password: Option<String>,
        avatar: Option<AvatarInput>) -> Result<Option<String>> {
        let current = self.session()?;
        let value = value.unwrap_or_default();
        let mut image = None;
        let (method, path, body) = match change {
            Change::Nickname if (1..=30).contains(&value.trim().chars().count()) =>
                (Method::PUT, "/api/admin/profile", Some(json!({ "nickname": value.trim() }))),
            Change::Bio if value.trim().chars().count() <= 120 && value.len() <= 960 =>
                (Method::POST, "/api/pets/auth/profile/bio", Some(json!({ "bio": value.trim() }))),
            Change::Password => {
                let old = old_password.unwrap_or_default();
                if old.is_empty() || old.len() > 256 || old == value || !valid_password(&value) {
                    return Err(Failure::invalid("新密码至少 8 个字符，且不能与原密码相同。"));
                }
                (Method::PUT, "/api/admin/profile", Some(json!({ "oldPassword": old, "newPassword": value })))
            }
            Change::Avatar => {
                let avatar = avatar.ok_or_else(|| Failure::invalid("请选择头像。"))?;
                let bytes = avatar.validate(3 * MIB)?;
                image = Some((avatar.mime, bytes));
                (Method::POST, "/api/upload", None)
            }
            _ => return Err(Failure::invalid("请检查个人资料的长度。")),
        };
        let result = self.request(method, path, Some(&current.token), body, image).await;
        let mut state = self.memory();
        if state.session.as_ref().is_none_or(|session| session.token != current.token) {
            return Err(Failure::invalid_session());
        }
        let data = match result {
            Ok(data) => data,
            Err(err) => {
                if matches!(err.status, 401 | 403) {
                    self.remember_token(None);
                    state.session = None;
                    state.generation += 1;
                    self.notify_session();
                }
                return Err(err);
            }
        };
        if change == Change::Password {
            if data["signedOut"] != true { return Err(Failure::invalid("无效的改密响应。")); }
            self.remember_token(None);
            state.session = None;
            state.generation += 1;
            self.notify_session();
            return Ok(Some(current.account.username));
        }
        let mut account = read_account(&data["account"])?;
        if account.id != current.account.id { return Err(Failure::invalid_session()); }
        let session = state.session.as_mut().unwrap();
        if change != Change::Bio && account.bio.is_none() { account.bio = session.account.bio.clone(); }
        if account.role.is_none() { account.role = session.account.role.clone(); }
        if account.avatar != session.account.avatar || change == Change::Avatar { session.avatar_cache = None; }
        session.account = account;
        Ok(None)
    }

    fn allowed_avatar(&self,value:&str) -> Option<Url> {
        if value.is_empty() || value.len()>2048{return None;}
        let url=self.origin.join(value).ok()?;
        let origin = url.origin().ascii_serialization();
        if !(url.origin() == self.origin.origin() || (!self.isolated &&
            (matches!(origin.as_str(),"https://serve.giovan.cn"|"https://file.giovan.cn"|"https://www.giovan.cn")))) || !url.username().is_empty() || url.password().is_some() ||
            !(url.path().starts_with("/upload/") || url.path().starts_with("/uploads/")) {
            return None;
        }
        Some(url)
    }

    pub(crate) fn avatar_url(&self,value:&str)->Option<String>{
        self.allowed_avatar(value).map(|url|url.into())
    }

    pub(crate) async fn avatar_bytes(&self, value:&str) -> Option<Vec<u8>> {
        let url=self.allowed_avatar(value)?;
        let reply=self.http.get(url).timeout(Duration::from_millis(3500)).send().await.ok()?;
        if !reply.status().is_success(){return None;}
        let bytes=bounded(reply,MIB).await.ok()?;
        image_mime(&bytes)?;
        Some(bytes)
    }

    pub(crate) async fn avatar_src(&self, value: &str) -> Option<String> {
        crate::chat::cache::avatar_src(&self.avatar_bytes(value).await?)
    }

    pub async fn profile(&self) -> Result<Value> {
        let session = self.session()?;
        let mut avatar_src = None;
        if let Some(url) = &session.account.avatar {
            avatar_src = match session.avatar_cache {
                Some((key, data)) if key == *url => Some(data),
                _ => self.avatar_src(url).await,
            };
        }
        let mut state = self.memory();
        let current = state.session.as_mut().filter(|record| record.token == session.token)
            .ok_or_else(Failure::invalid_session)?;
        if current.account.avatar != session.account.avatar {
            return Err(Failure::invalid("头像已更新，请重新打开个人资料。"));
        }
        if let (Some(url), Some(src)) = (&current.account.avatar, &avatar_src) {
            current.avatar_cache = Some((url.clone(), src.clone()));
        }
        Ok(json!({ "ok": true, "username": current.account.username,
            "nickname": current.account.nickname.as_deref().unwrap_or(""),
            "bio": current.account.bio.as_deref().unwrap_or(""), "avatarSrc": avatar_src }))
    }
}

fn valid_token(value: &str) -> bool {
    (16..=1024).contains(&value.len()) &&
        value.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"_.~-".contains(&byte))
}

fn valid_password(password: &str) -> bool {
    password.len() <= 72 && password.chars().count() >= 8
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{Read, Write},
        net::{TcpListener, TcpStream},
        thread,
    };

    const TOKEN: &str = "pets_fixture_token_123";
    const PNG: &[u8] = b"\x89PNG\r\n\x1a\nTEST";
    fn account(nickname: &str, bio: Option<&str>) -> Value {
        let mut value = json!({ "id": "aaaaaaaabbbbbbbbcccccccc", "username":"fixture",
            "nickname": nickname, "avatar": "/uploads/pet.png" });
        if let Some(bio) = bio { value["bio"] = json!(bio); }
        value
    }

    fn read_request(mut socket: &TcpStream) -> (String, Vec<u8>) {
        let mut bytes = Vec::new();
        let mut block = [0; 2048];
        loop {
            let count = socket.read(&mut block).unwrap();
            assert!(count > 0);
            bytes.extend_from_slice(&block[..count]);
            if let Some(index) = bytes.windows(4).position(|piece| piece == b"\r\n\r\n") {
                let header = String::from_utf8(bytes[..index].to_vec()).unwrap();
                let size = header.lines().find_map(|line| {
                    let (name, value) = line.split_once(':')?;
                    name.eq_ignore_ascii_case("content-length").then(|| value.trim().parse::<usize>().unwrap())
                }).unwrap_or(0);
                if bytes.len() >= index + 4 + size { return (header, bytes.split_off(index + 4)); }
            }
        }
    }

    fn send(mut socket: &TcpStream, status: &str, mime: &str, bytes: &[u8]) {
        write!(socket, "HTTP/1.1 {status}\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", bytes.len()).unwrap();
        socket.write_all(bytes).unwrap();
    }

    #[test]
    fn account_and_profile_run_against_a_private_fixture() {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", server.local_addr().unwrap());
        let thread = thread::spawn(move || {
            let cases = [
                ("POST /api/admin/register", json!({"account":account("阿强", None)})),
                ("POST /api/pets/auth/login", json!({"account":account("阿强", Some("初始简介")),"token":TOKEN})),
                ("GET /uploads/pet.png", Value::Null),
                ("PUT /api/admin/profile", json!({"account":account("新昵称", None)})),
                ("POST /api/pets/auth/profile/bio", json!({"account":account("新昵称", Some("新简介"))})),
                ("POST /api/upload", json!({"account":account("新昵称", Some("新简介"))})),
                ("GET /uploads/pet.png", Value::Null),
                ("PUT /api/admin/profile", json!({"signedOut":true})),
                ("POST /api/pets/auth/login", json!({"account":account("新昵称", Some("新简介")),"token":TOKEN})),
                ("PUT /api/pets/quick-reminders/active-role", json!({})),
                ("POST /api/pets/auth/logout", json!({})),
            ];
            for (index, (request, data)) in cases.into_iter().enumerate() {
                let (socket, _) = server.accept().unwrap();
                socket.set_read_timeout(Some(Duration::from_secs(4))).unwrap();
                let (header, body) = read_request(&socket);
                assert!(header.starts_with(&format!("{request} HTTP/1.1")), "{header}");
                let lower = header.to_ascii_lowercase();
                if index != 2 && index != 6 { assert!(lower.contains("x-request-timestamp:")); }
                if [3, 4, 5, 7, 9, 10].contains(&index) { assert!(lower.contains(&format!("authorization: bearer {TOKEN}"))); }
                if [0, 1, 2, 6, 8].contains(&index) { assert!(!lower.contains("authorization:")); }
                if index == 0 {
                    assert!(lower.contains("x-pets-registration: 1"));
                    let body: Value = serde_json::from_slice(&body).unwrap();
                    assert_eq!(body["username"], "fixture");
                    assert_eq!(body["avatar"]["mime"], "image/png");
                }
                if index == 5 {
                    assert!(lower.contains("x-pets-avatar: 1"));
                    assert!(lower.contains("multipart/form-data"));
                    assert!(body.windows(PNG.len()).any(|piece| piece == PNG));
                }
                if index == 7 {
                    let body: Value = serde_json::from_slice(&body).unwrap();
                    assert_eq!(body["oldPassword"], "password1");
                    assert_eq!(body["newPassword"], "password2");
                }
                if index == 9 {
                    let body: Value = serde_json::from_slice(&body).unwrap();
                    assert_eq!(body, json!({ "roleKey": "jingjing", "source": "selection" }));
                }
                if [2, 6].contains(&index) { send(&socket, "200 OK", "image/png", PNG); }
                else { send(&socket, "200 OK", "application/json",
                    json!({"success":true,"data":data}).to_string().as_bytes()); }
            }
        });
        tauri::async_runtime::block_on(async {
            let svc = Accounts::new(Some(origin)).unwrap();
            let image = || AvatarInput { mime: "image/png".into(), base64: STANDARD.encode(PNG) };
            assert!(svc.register("x", "阿强", "short", image()).await.is_err());
            svc.register("Fixture", "阿强", "password1", image()).await.unwrap();
            assert!(!svc.signed_in());
            svc.login("fixture", "password1").await.unwrap();
            let view = svc.profile().await.unwrap();
            assert_eq!(view["avatarSrc"], format!("data:image/png;base64,{}", STANDARD.encode(PNG)));
            assert!(!view.to_string().contains(TOKEN));
            svc.update(Change::Nickname, Some("新昵称".into()), None, None).await.unwrap();
            assert_eq!(svc.profile().await.unwrap()["bio"], "初始简介");
            svc.update(Change::Bio, Some("新简介".into()), None, None).await.unwrap();
            assert_eq!(svc.profile().await.unwrap()["bio"], "新简介");
            svc.update(Change::Avatar, None, None, Some(image())).await.unwrap();
            assert!(svc.profile().await.unwrap()["avatarSrc"].is_string());
            let signed_out = svc.update(Change::Password, Some("password2".into()), Some("password1".into()), None).await.unwrap();
            assert_eq!(signed_out.as_deref(), Some("fixture"));
            assert!(svc.profile().await.is_err());
            svc.login("fixture", "password2").await.unwrap();
            assert!(svc.report_role("bbbbbbbbbbbbbbbbbbbbbbbb", "jingjing").await.is_err());
            svc.report_role("aaaaaaaabbbbbbbbcccccccc", "jingjing").await.unwrap();
            svc.logout().await;
            assert!(!svc.signed_in());
        });
        thread.join().unwrap();
    }

    #[test]
    fn public_roles_use_bounded_unauthenticated_catalog_and_thumbnail_routes() {
        const ASSET: &str = "abcdef0123456789abcdef12";
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", server.local_addr().unwrap());
        let svc = Accounts::new(Some(origin)).unwrap();
        let worker = thread::spawn(move || {
            for (index, request) in [format!("GET /api/pets/assets?kind=role&before={ASSET} HTTP/1.1"),
                format!("GET /api/pets/assets/{ASSET}/thumbnail HTTP/1.1")].into_iter().enumerate() {
                let (socket, _) = server.accept().unwrap();
                socket.set_read_timeout(Some(Duration::from_secs(4))).unwrap();
                let (header, _) = read_request(&socket);
                assert!(header.starts_with(&request));
                assert!(!header.to_ascii_lowercase().contains("authorization:"));
                if index == 0 {
                    let reply = json!({"success":true,"data":{"items":[{"id":ASSET,
                        "kind":"role","roleId":"public-abc","name":"示例","frameWidth":192,"frameHeight":208}]}});
                    send(&socket,"200 OK","application/json",reply.to_string().as_bytes());
                } else {
                    send(&socket,"200 OK","image/webp",b"RIFF\x04\x00\x00\x00WEBP");
                }
            }
        });
        tauri::async_runtime::block_on(async {
            let (client, origin) = svc.public_http();
            assert!(crate::public_catalog::page(client, origin, Some("bad&kind=action")).await.is_err());
            let result = crate::public_catalog::page(client, origin, Some(ASSET)).await.unwrap();
            assert_eq!(serde_json::to_value(result).unwrap()["items"][0]["name"], "示例");
            let thumb = crate::public_catalog::thumbnail(client, origin, ASSET).await.unwrap().unwrap();
            assert!(thumb.starts_with("data:image/webp;base64,"));
        });
        worker.join().unwrap();
    }

    #[test]
    fn role_publication_uses_the_catalog_probe_and_original_multipart_contract() {
        use sha2::{Digest,Sha256};
        use std::collections::BTreeMap;
        const ASSET:&str="abcdabcdabcdabcdabcdabcd";
        const ROLE:&str="public-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        let sprite=include_bytes!("../../assets/roles/jingjing/spritesheet.webp").to_vec();
        let digest:String=Sha256::digest(&sprite).iter().map(|byte|format!("{byte:02x}")).collect();
        let frame=json!({"sheet":"spritesheet.webp","row":0,"frames":[0,1],"delayMs":120});
        let manifest=json!({"id":"local-role","displayName":"测试角色","cellWidth":192,"cellHeight":208,
            "motions":{"idle":frame,"runRight":frame,"runLeft":frame}});
        let public={let mut manifest=manifest.clone();manifest["id"]=json!(ROLE);manifest};
        let sample=sprite.clone();
        let server=TcpListener::bind("127.0.0.1:0").unwrap();
        let svc=Accounts::new(Some(format!("http://{}",server.local_addr().unwrap()))).unwrap();
        let worker=thread::spawn(move||{
            for index in 0..2 {
                let (socket,_)=server.accept().unwrap();
                socket.set_read_timeout(Some(Duration::from_secs(4))).unwrap();
                let (headers,body)=read_request(&socket);
                if index==0 {
                    assert!(headers.starts_with("GET /api/pets/assets?kind=role HTTP/1.1"));
                    assert!(!headers.to_ascii_lowercase().contains("authorization:"));
                    send(&socket,"200 OK","application/json",br#"{"success":true,"data":{"items":[]}}"#);
                } else {
                    assert!(headers.starts_with("POST /api/upload HTTP/1.1"));
                    let lower=headers.to_ascii_lowercase();
                    assert!(lower.contains("x-pets-public-asset: 1"));
                    assert!(lower.contains(&format!("authorization: bearer {TOKEN}")));
                    let metadata=String::from_utf8_lossy(&body[..body.len().min(1300)]);
                    assert!(metadata.contains("local-role") && metadata.contains("metadata"));
                    assert!(body.windows(sample.len()).any(|bytes|bytes==sample));
                    let response=json!({"success":true,"data":{
                        "id":ASSET,"kind":"role","roleId":ROLE,"name":"测试角色","frameWidth":192,"frameHeight":208,
                        "files":[{"name":"spritesheet.webp","path":format!("/uploads/pet-community-{ASSET}-0.webp"),
                            "bytes":sample.len(),"sha256":digest}],"manifest":public}});
                    send(&socket,"200 OK","application/json",response.to_string().as_bytes());
                }
            }
        });
        tauri::async_runtime::block_on(async {
            let (client,origin)=svc.public_http();
            let parts=BTreeMap::from([("spritesheet.webp".into(),sprite)]);
            let pack=crate::role_cache::validate_package("local-role",manifest,parts).unwrap();
            let (id,cache,marker)=crate::public_catalog::publish_role(client,origin,TOKEN,pack,||true).await.unwrap();
            assert_eq!(id,ROLE);
            assert!(cache.is_some());
            assert!(!marker.downloaded);
        });
        worker.join().unwrap();
    }

    #[test]
    fn friend_permission_update_uses_role_and_revision_and_exposes_conflict() {
        let server=TcpListener::bind("127.0.0.1:0").unwrap();
        let svc=Accounts::new(Some(format!("http://{}",server.local_addr().unwrap()))).unwrap();
        let worker=thread::spawn(move || {
            for index in 0..2 {
                let (socket,_)=server.accept().unwrap();
                socket.set_read_timeout(Some(Duration::from_secs(4))).unwrap();
                let (header,body)=read_request(&socket);
                let method=if index==0{"GET"}else{"PUT"};
                assert!(header.starts_with(&format!("{method} /api/pets/quick-reminders/role-preferences/jingjing HTTP/1.1")));
                assert!(header.to_ascii_lowercase().contains(&format!("authorization: bearer {TOKEN}")));
                if index==0{
                    send(&socket,"200 OK","application/json",br#"{"success":true,"data":{"roleKey":"jingjing","items":[{"id":"motion-water"}],"revision":7}}"#);
                }else{
                    let data:Value=serde_json::from_slice(&body).unwrap();
                    assert_eq!(data,json!({"items":[{"id":"motion-water","hidden":true}],"revision":7}));
                    send(&socket,"409 Conflict","application/json",br#"{"success":false,"message":"revision mismatch"}"#);
                }
            }
        });
        tauri::async_runtime::block_on(async{
            let current=crate::action_preferences::preferences(&svc,TOKEN,"jingjing",None).await;
            assert_eq!(current["data"]["revision"],7);
            let reply=crate::action_preferences::preferences(&svc,TOKEN,"jingjing",
                Some(json!({"items":[{"id":"motion-water","hidden":true}],"revision":7}))).await;
            assert_eq!(reply,json!({"ok":false,"message":"revision mismatch"}));
        });
        worker.join().unwrap();
    }

    #[test]
    fn chat_calls_existing_endpoints_and_preserves_rate_limit_feedback() {
        let server=TcpListener::bind("127.0.0.1:0").unwrap();
        let account=Accounts::new(Some(format!("http://{}",server.local_addr().unwrap()))).unwrap();
        let owner="aaaaaaaaaaaaaaaaaaaaaaaa";
        let conv="pet-friends:aaaaaaaaaaaaaaaaaaaaaaaa:bbbbbbbbbbbbbbbbbbbbbbbb";
        let worker=thread::spawn(move||{
            for index in 0..3 {
                let (socket,_)=server.accept().unwrap();
                socket.set_read_timeout(Some(Duration::from_secs(4))).unwrap();
                let (headers,body)=read_request(&socket);
                assert!(headers.to_ascii_lowercase().contains(&format!("authorization: bearer {TOKEN}")));
                match index{
                    0=>{
                        assert!(headers.starts_with("GET /api/pets/friends?groups=1 "));
                        send(&socket,"200 OK","application/json",br#"{"success":true,"data":{"friendships":[],"requests":[],"groups":[]}}"#);
                    },
                    1=>{
                        assert!(headers.starts_with("GET /api/pets/chat/messages?conversationId=pet-friends%3A"));
                        send(&socket,"200 OK","application/json",br#"{"success":true,"data":{"messages":[],"more":false}}"#);
                    },
                    _=>{
                        assert!(headers.starts_with("POST /api/pets/chat/messages "));
                        let value:Value=serde_json::from_slice(&body).unwrap();
                        assert_eq!(value["conversationId"],conv);
                        assert_eq!(value["clientId"],"aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa");
                        assert_eq!(value["kind"],"text");
                        send(&socket,"429 Too Many Requests","application/json",
                            br#"{"success":false,"details":{"retryAfterSeconds":8}}"#);
                    }
                }
            }
        });
        tauri::async_runtime::block_on(async{
            let wire=crate::chat::wire;
            let directory=wire(&account,TOKEN,owner,"directory",json!({})).await;
            assert_eq!(directory["data"]["selfId"],owner);
            let history=wire(&account,TOKEN,owner,"history",json!({"conversationId":conv})).await;
            assert_eq!(history["data"]["more"],false);
            let send=wire(&account,TOKEN,owner,"send",json!({"kind":"text","text":"你好","conversationId":conv,
                "clientId":"aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"})).await;
            assert_eq!(send["ok"],false);
            assert_eq!(send["retryAfterSeconds"],8);
        });
        worker.join().unwrap();
    }

    #[test]
    fn social_record_uses_existing_private_route_and_rejects_mismatched_response(){
        let server=TcpListener::bind("127.0.0.1:0").unwrap();
        let account=Accounts::new(Some(format!("http://{}",server.local_addr().unwrap()))).unwrap();
        let conv="pet-friends:aaaaaaaaaaaaaaaaaaaaaaaa:bbbbbbbbbbbbbbbbbbbbbbbb";
        let id="cccccccccccccccccccccccc";
        let worker=thread::spawn(move||{
            for index in 0..2{
                let (socket,_)=server.accept().unwrap();
                socket.set_read_timeout(Some(Duration::from_secs(4))).unwrap();
                let (head,_)=read_request(&socket);
                assert!(head.starts_with("GET /api/pets/social/record?conversationId=pet-friends%3A"));
                assert!(head.contains(&format!("&id={id} ")));
                assert!(head.to_ascii_lowercase().contains(&format!("authorization: bearer {TOKEN}")));
                let data=json!({"success":true,"data":{"id":id,"conversationId":if index==0{conv}else{"wrong"},
                    "roleId":"jingjing","type":"photo","mine":true,"status":"accepted","canExport":true}});
                send(&socket,"200 OK","application/json",data.to_string().as_bytes());
            }
        });
        tauri::async_runtime::block_on(async{
            let first=crate::social::record(&account,TOKEN,conv,id).await.unwrap();
            assert_eq!(first["status"],"accepted");
            assert!(crate::social::record(&account,TOKEN,conv,id).await.is_err());
        });
        worker.join().unwrap();
    }

    #[test]
    fn rejects_remote_test_origins_and_mislabeled_images() {
        for url in ["http://192.168.1.1", "https://example.com", "http://127.0.0.1/fake", "http://x@127.0.0.1"] {
            assert!(Accounts::new(Some(url.into())).is_err());
        }
        let wrong = AvatarInput { mime: "image/webp".into(), base64: STANDARD.encode(PNG) };
        assert!(wrong.validate(MIB).is_err());
    }
}
