use std::{collections::{BTreeMap, BTreeSet}, fs::{self, DirBuilder}, io::Write, path::{Path, PathBuf}, sync::Mutex};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use base64::{Engine, engine::general_purpose::STANDARD};

const HISTORY_BYTES:u64=4*1024*1024;
const AVATAR_BYTES:u64=1024*1024;
const MAX_AVATARS_BYTES:u64=24*1024*1024;
const MAX_AVATARS:usize=96;
const MAX_ACCOUNTS:usize=8;
const MAX_CONVERSATIONS:usize=40;
const MAX_MESSAGES:usize=60;
const LEGACY:&str="legacy";

#[derive(Default,Clone,Serialize,Deserialize)]
struct Saved {
    directory:Option<Value>,
    history:BTreeMap<String,Value>,
    previews:BTreeMap<String,Value>,
    tick:u64,
    order:BTreeMap<String,u64>,
}
#[derive(Default)]
pub struct Cache {
    root:Option<PathBuf>,
    active:Mutex<Option<(String,Saved)>>,
    avatars:Mutex<()>,
}
fn regular_dir(path:&Path)->bool {
    let Ok(info)=fs::symlink_metadata(path) else{return false;};
    if !info.is_dir() {return false;}
    #[cfg(unix)] {
        use std::os::unix::fs::MetadataExt;
        if info.uid()!=unsafe{libc::geteuid()} || info.mode()&0o077!=0 {return false;}
    }
    #[cfg(windows)] {
        use std::os::windows::fs::MetadataExt;
        if info.file_attributes()&0x400!=0 {return false;}
    }
    true
}
fn mkdir(path:&Path)->bool {
    if regular_dir(path){return true;}
    if fs::symlink_metadata(path).is_ok(){return false;}
    let mut builder=DirBuilder::new();
    #[cfg(unix)] {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    let _=builder.create(path);
    regular_dir(path)
}
fn digest(value:&str)->String {
    Sha256::digest(value.as_bytes()).iter().map(|byte|format!("{byte:02x}")).collect()
}
fn write_atomic(location:&Path,bytes:&[u8])->Option<()> {
    let mut file=tempfile::NamedTempFile::new_in(location.parent()?).ok()?;
    file.write_all(bytes).ok()?;
    file.persist(location).ok()?;
    Some(())
}
fn key(id:Option<&str>)->Option<&str>{
    match id {
        Some(id) if super::conversation(id)=>Some(id),
        Some(_)=>None,
        None=>Some(LEGACY),
    }
}
fn safe_payload(data:&Value, allowed:&[&str])->Value {
    let mut out=json!({});
    for field in allowed {
        if let Some(value)=data.get(*field){out[*field]=value.clone();}
    }
    out
}
fn newer(row:&Value, prior:&Value)->bool{
    match (row["seq"].as_u64(),prior["seq"].as_u64()){
        (Some(a),Some(b)) if a!=b=>a>b,
        _=>(row["createdAt"].as_str(),row["id"].as_str()) >=(prior["createdAt"].as_str(),prior["id"].as_str()),
    }
}
fn valid_row(row:&Value)->bool{
    row["id"].as_str().is_some_and(crate::public_catalog::asset_id) &&
    row["createdAt"].as_str().is_some_and(|s|s.len()<=64) &&
    matches!(row["sender"].as_str(),Some("pet"|"admin"))
}
fn clean_row(row:&Value)->Value {
    let mut out=safe_payload(row,&["id","conversationId","seq","sender","kind","text","createdAt","senderId","senderName",
        "gameNotice","gameResult","gameOutcome","gameGuess","gameTerm","gameBoard","gameLeader","gameId","gameKind","clientId","confirmedAt","mentionIds","mentionAll","social","preset","reminderId","reminderRole","replyTo","recalledAt"]);
    if row["kind"]=="text"&&row["interaction"]=="knock"{out["interaction"]=json!("knock");}
    if row["kind"]=="text"&&row["interaction"]=="football"{
        out["interaction"]=json!("football");
        if row["footballReplyTo"].as_str().is_some_and(crate::public_catalog::asset_id){out["footballReplyTo"]=row["footballReplyTo"].clone();}
        if row["footballReplied"]==true{out["footballReplied"]=json!(true);}
    }
    out
}
#[cfg(test)]
#[test]
fn cached_knock_keeps_only_the_existing_server_marker(){
    let row=json!({"kind":"text","interaction":"knock","text":"敲敲你"});
    assert_eq!(clean_row(&row)["interaction"],"knock");
    assert!(clean_row(&json!({"kind":"text","text":"敲敲你"}))["interaction"].is_null());
    assert!(clean_row(&json!({"kind":"text","interaction":"unexpected"}))["interaction"].is_null());
}
fn remember_peek(saved:&mut Saved,row:&Value){
    let Some(id)=row["conversationId"].as_str().filter(|id|super::conversation(id)) else{return;};
    if !valid_row(row){return;}
    if saved.previews.get(id).is_none_or(|prior|newer(row,prior)&&!(row["id"]==prior["id"]&&prior["recalledAt"].is_string()&&row["recalledAt"].is_null())){
        saved.previews.insert(id.to_owned(),clean_row(row));
    }
    while saved.previews.len()>MAX_CONVERSATIONS {
        if let Some(old)=saved.previews.iter().min_by_key(|(_,r)|r["createdAt"].as_str()).map(|(id,_)|id.clone()) {
            saved.previews.remove(&old);
        } else {break;}
    }
}
impl Cache {
    pub fn new(root:Option<PathBuf>)->Self { Self{root,..Default::default()} }
    fn account_dir(&self,owner:&str)->Option<PathBuf>{
        if !crate::public_catalog::asset_id(owner){return None;}
        let root=self.root.as_ref()?;
        if !root.parent()?.is_dir(){fs::create_dir_all(root.parent()?).ok()?;}
        if !mkdir(root){return None;}
        let path=root.join(digest(owner));
        if !regular_dir(&path) &&
            (fs::read_dir(root).ok()?.take(MAX_ACCOUNTS).count()>=MAX_ACCOUNTS || !mkdir(&path)){return None;}
        Some(path)
    }
    fn access<R>(&self,owner:&str,edit:bool,f:impl FnOnce(&mut Saved)->R)->Option<R>{
        if !crate::public_catalog::asset_id(owner){return None;}
        let mut active=self.active.lock().ok()?;
        let path=self.account_dir(owner).map(|p|p.join("chat.json"));
        if active.as_ref().is_none_or(|(prior,_)|prior!=owner){
            let saved=path.as_deref().and_then(|path|crate::role_cache::read_regular(path,HISTORY_BYTES as usize).ok())
                .and_then(|bytes|serde_json::from_slice(&bytes).ok()).unwrap_or_default();
            *active=Some((owner.into(),saved));
        }
        let saved=&mut active.as_mut()?.1;
        let result=f(saved);
        if edit {
            while saved.history.len()>MAX_CONVERSATIONS || serde_json::to_vec(saved).is_ok_and(|bytes|bytes.len() as u64>HISTORY_BYTES) {
                let Some(id)=saved.order.iter().min_by_key(|(_,t)|*t).map(|(id,_)|id.clone()) else{break;};
                saved.order.remove(&id);
                saved.history.remove(&id);
            }
            if let Some(path)=path {
                if let Ok(bytes)=serde_json::to_vec(saved) {
                    if bytes.len() as u64<=HISTORY_BYTES {let _=write_atomic(&path,&bytes);}
                }
            }
        }
        Some(result)
    }
    // Enumerate only entries the avatar writer itself creates. No recursion into
    // unrelated directories, no symlinks/reparse points, no secret material.
    fn removable_entries(&self,owner:&str)->Vec<(String,PathBuf,u64)>{
        let Some(avatars)=self.account_dir(owner).map(|d|d.join("avatars")).filter(|d|regular_dir(d))else{return vec![]};
        let Ok(iter)=fs::read_dir(avatars) else{return vec![]};
        let mut entries=iter.flatten().filter_map(|e|{
            let name=e.file_name().into_string().ok()?;
            if name.len()!=64 || !name.bytes().all(|c|c.is_ascii_digit() || (b'a'..=b'f').contains(&c)){return None;}
            let p=e.path();let info=fs::symlink_metadata(&p).ok()?;
            if !info.is_file(){return None;}
            #[cfg(windows)] { use std::os::windows::fs::MetadataExt; if info.file_attributes()&0x400!=0{return None;} }
            Some((name,p,info.len()))
        }).collect::<Vec<_>>();
        entries.sort_by(|a,b|a.0.cmp(&b.0));entries
    }
    fn manifest(owner:&str,entries:&[(String,PathBuf,u64)])->String{
        let mut h=Sha256::new();h.update(owner.as_bytes());for (key,_,size) in entries{h.update(key.as_bytes());h.update(size.to_be_bytes());}
        h.finalize().iter().map(|b|format!("{b:02x}")).collect()
    }
    pub(crate) fn cache_usage(&self,owner:&str)->Value{
        let Ok(_avatar)=self.avatars.lock()else{return Value::Null;};
        let entries=self.removable_entries(owner);
        let history=self.account_dir(owner).and_then(|p|fs::symlink_metadata(p.join("chat.json")).ok()).filter(|s|s.is_file()).map_or(0,|s|s.len());
        let count=self.access(owner,false,|s|s.history.values().map(|page|page["messages"].as_array().map_or(0,Vec::len)).sum::<usize>()).unwrap_or(0);
        json!({"avatarBytes":entries.iter().map(|x|x.2).sum::<u64>(),"avatarCount":entries.len(),"preview":Self::manifest(owner,&entries),"historyBytes":history,"historyCount":count})
    }
    pub(crate) fn clear_previewed_avatars(&self,owner:&str,expected:&str)->Result<u64,String>{
        let _lock=self.avatars.lock().map_err(|_|"缓存暂不可用")?;
        let entries=self.removable_entries(owner);
        if expected!=Self::manifest(owner,&entries){return Err("缓存已变化，请重新查看清理范围。".into());}
        let mut removed=0;
        for (_,p,size) in entries{fs::remove_file(p).map_err(|_|"部分缓存未能清理，请刷新后重试。")?;removed+=size;}
        Ok(removed)
    }
    fn conversation_stamp(owner:&str,id:&str,page:&Value,preview:Option<&Value>)->String {
        digest(&serde_json::to_string(&(owner,id,page,preview)).unwrap_or_default())
    }
    pub(crate) fn stored_conversations(&self,owner:&str)->Value{
        self.access(owner,false,|s|{
            let mut rows=s.history.iter().map(|(id,page)|{
                let dir=s.directory.as_ref();
                let found=dir.into_iter().flat_map(|d|d["groups"].as_array().into_iter().flatten().chain(d["friendships"].as_array().into_iter().flatten())).find(|row|row["conversationId"].as_str()==Some(id));
                let name=found.and_then(|r|[&r["name"],&r["peer"]["nickname"],&r["peer"]["username"]].into_iter().filter_map(Value::as_str).find(|s|!s.trim().is_empty())).unwrap_or(if id==LEGACY{"桌宠聊天"}else if id.starts_with("pet-group:"){"群聊"}else{"好友会话"});
                let count=page["messages"].as_array().map_or(0,Vec::len);
                (s.order.get(id).copied().unwrap_or(0),json!({"id":id,"name":name,"count":count,"preview":Self::conversation_stamp(owner,id,page,s.previews.get(id))}))
            }).collect::<Vec<_>>();rows.sort_by(|a,b|b.0.cmp(&a.0));json!(rows.into_iter().map(|(_,row)|row).collect::<Vec<_>>())
        }).unwrap_or_else(||json!([]))
    }
    pub(crate) fn clear_previewed_history(&self,owner:&str,id:&str,expected:&str)->Result<(),String>{
        if id!=LEGACY&&!super::conversation(id){return Err("无效会话。".into());}
        let path=self.account_dir(owner).ok_or("存储不可用。")?.join("chat.json");
        self.access(owner,false,|s|->Result<(),String>{
            let page=s.history.get(id).ok_or("本机记录已变化，请刷新。")?;
            if expected!=Self::conversation_stamp(owner,id,page,s.previews.get(id)){return Err("有新消息，请重新确认。".into());}
            let mut next=s.clone();next.history.remove(id);next.order.remove(id);next.previews.remove(id);
            let bytes=serde_json::to_vec(&next).map_err(|_|"无法保存。")?;
            write_atomic(&path,&bytes).ok_or("没有完成清理，请重试。")?;*s=next;Ok(())
        }).ok_or("存储不可用。")?
    }
    pub(crate) fn stored_sync(&self,owner:&str)->Option<u64>{
        let b=crate::role_cache::read_regular(&self.account_dir(owner)?.join("last-sync"),32).ok()?;
        std::str::from_utf8(&b).ok()?.parse().ok()
    }
    pub(crate) fn save_sync(&self,owner:&str,at:u64){if let Some(p)=self.account_dir(owner){let _=write_atomic(&p.join("last-sync"),at.to_string().as_bytes());}}
    pub fn clear_memory(&self){
        if let Ok(mut cache)=self.active.lock(){*cache=None;}
    }
    pub fn remember_directory(&self,owner:&str,data:&Value){
        let clean=safe_payload(data,&["selfId","code","friendships","requests","groups","groupInvitations","legacy",
            "interactions","friendProfiles","gamesVersion","footballVersion","pushVersion","mentionsVersion","mentionAllVersion","personalReminderVersion","roleReminderVersion","conversations"]);
        if serde_json::to_vec(&clean).is_ok_and(|bytes|bytes.len()<=1024*1024){
            self.access(owner,true,|s|{
                if clean["legacy"]!=true {
                    let valid:BTreeSet<&str>=clean["friendships"].as_array().into_iter().flatten()
                        .chain(clean["groups"].as_array().into_iter().flatten())
                        .filter(|row|row.get("canSend")!=Some(&Value::Bool(false)))
                        .filter_map(|row|row["conversationId"].as_str()).collect();
                    s.history.retain(|id,_|valid.contains(id.as_str()));
                    s.order.retain(|id,_|valid.contains(id.as_str()));
                    s.previews.retain(|id,_|valid.contains(id.as_str()));
                }
                s.directory=Some(clean);
            });
        }
    }
    pub fn directory(&self,owner:&str)->Option<Value>{
        self.access(owner,false,|s|s.directory.clone()).flatten()
    }
    pub fn apply_previews(&self,owner:&str,data:&mut Value){
        if let Some(previews)=self.access(owner,false,|s|s.previews.values().cloned().collect::<Vec<_>>()){
            if let Some(rows)=data["previews"].as_array_mut(){rows.extend(previews);}
            else {data["previews"]=json!(previews);}
        }
    }
    pub fn remember_history(&self,owner:&str,conv:Option<&str>,page:&Value){
        let Some(id)=key(conv) else{return;};
        let Some(rows)=page["messages"].as_array() else{return;};
        if rows.iter().any(|r|!valid_row(r) || (conv.is_some() && r["conversationId"].as_str().is_some_and(|v|Some(v)!=conv))){
            return;
        }
        let rows=rows.iter().skip(rows.len().saturating_sub(MAX_MESSAGES)).map(clean_row).collect::<Vec<_>>();
        let mut copy=safe_payload(page,&["participants","more"]);
        copy["messages"]=json!(rows);
        copy["more"]=json!(page["more"]==true || page["messages"].as_array().is_some_and(|rows|rows.len()>MAX_MESSAGES));
        self.access(owner,true,|s|{
            s.tick=s.tick.saturating_add(1);
            s.order.insert(id.into(),s.tick);
            for row in copy["messages"].as_array().into_iter().flatten() {remember_peek(s,row);}
            s.history.insert(id.into(),copy);
        });
    }
    pub fn history(&self,owner:&str,conv:Option<&str>)->Option<Value>{
        let id=key(conv)?;
        self.access(owner,false,|s|s.history.get(id).cloned()).flatten()
    }
    pub fn remember_live(&self,owner:&str,rows:&[Value]){
        if rows.is_empty(){return;}
        self.access(owner,true,|s|{
            for row in rows {
                remember_peek(s,row);
                let Some(id)=key(row["conversationId"].as_str()) else{continue;};
                let Some(page)=s.history.get_mut(id) else{continue;};
                let Some(messages)=page["messages"].as_array_mut() else{continue;};
                if !valid_row(row){continue;}
                if let Some(current)=messages.iter_mut().find(|old|old["id"]==row["id"]){
                    if row["recalledAt"].is_string(){*current=clean_row(row);continue;}
                    if row["confirmedAt"].is_string(){current["confirmedAt"]=row["confirmedAt"].clone();}
                    continue;
                }
                messages.push(clean_row(row));
                messages.sort_by(|a,b|if a["id"]==b["id"]{std::cmp::Ordering::Equal}else if newer(a,b){std::cmp::Ordering::Greater}else{std::cmp::Ordering::Less});
                if messages.len()>MAX_MESSAGES {
                    let _=messages.remove(0);
                    page["more"]=json!(true);
                }
            }
        });
    }
    pub fn forbid(&self,owner:&str,conv:Option<&str>){
        self.access(owner,true,|s|{
            if let Some(id)=conv.and_then(|c|key(Some(c))){
                s.history.remove(id);s.order.remove(id);s.previews.remove(id);
            } else {*s=Saved::default();}
        });
    }
    pub fn avatar(&self,owner:&str,url:&str)->Option<String>{
        let _lock=self.avatars.lock().ok()?;
        let directory=self.account_dir(owner)?.join("avatars");
        if !regular_dir(&directory){return None;}
        let data=crate::role_cache::read_regular(&directory.join(digest(url)),AVATAR_BYTES as usize).ok()?;
        avatar_src(&data)
    }
    pub fn remember_avatar(&self,owner:&str,url:&str,bytes:&[u8]){
        if bytes.len() as u64>AVATAR_BYTES || crate::accounts::image_mime(bytes).is_none(){return;}
        let Ok(_lock)=self.avatars.lock() else{return;};
        let Some(dir)=self.account_dir(owner).map(|p|p.join("avatars")).filter(|d|mkdir(d)) else{return;};
        let path=dir.join(digest(url));
        let Ok(entries)=fs::read_dir(&dir) else{return;};
        let mut retained=entries.flatten().filter_map(|entry|{
            let name=entry.file_name();
            let name=name.to_str()?;
            let metadata=fs::symlink_metadata(entry.path()).ok()?;
            (entry.path()!=path && name.len()==64 && name.bytes().all(|c|c.is_ascii_hexdigit()) && metadata.is_file())
                .then(||(entry.path(),metadata.len(),metadata.modified().ok()))
        }).collect::<Vec<_>>();
        retained.sort_by_key(|entry|entry.2);
        let mut used=retained.iter().map(|entry|entry.1).sum::<u64>();
        let mut count=retained.len();
        for (old,size,_) in retained {
            if used+bytes.len() as u64<=MAX_AVATARS_BYTES && count<MAX_AVATARS {break;}
            if fs::remove_file(old).is_ok(){used=used.saturating_sub(size);count=count.saturating_sub(1);}
        }
        if used+bytes.len() as u64<=MAX_AVATARS_BYTES && count<MAX_AVATARS {
            let _=write_atomic(&path,bytes);
        }
    }
}
#[cfg(test)]
mod settings_hub_tests {
    use super::*;
    const A:&str="aaaaaaaaaaaaaaaaaaaaaaaa";const B:&str="bbbbbbbbbbbbbbbbbbbbbbbb";
    #[test] fn safe_cleanup(){
        let t=tempfile::tempdir().unwrap();let c=Cache::new(Some(t.path().join("chat")));let icon=include_bytes!("../../assets/icon.png");
        for owner in [A,B]{c.remember_avatar(owner,"one",icon);}
        c.remember_directory(A,&json!({"selfId":A,"friendships":[]}));
        let dir=c.account_dir(A).unwrap();let avatars=dir.join("avatars");
        fs::write(dir.join("private-action"),"persist").unwrap();fs::write(avatars.join("draft"),"persist").unwrap();fs::create_dir(avatars.join("nested")).unwrap();
        #[cfg(unix)] std::os::unix::fs::symlink(dir.join("private-action"),avatars.join("c".repeat(64))).unwrap();
        let before=c.cache_usage(A);assert_eq!(before["avatarCount"],1);assert_eq!(before["avatarBytes"],icon.len());assert!(before["historyBytes"].as_u64().unwrap()>0);
        let old=before["preview"].as_str().unwrap();assert!(c.clear_previewed_avatars(B,old).is_err());
        c.remember_avatar(A,"two",icon);assert!(c.clear_previewed_avatars(A,old).is_err());assert!(c.avatar(A,"one").is_some());
        let preview=c.cache_usage(A);assert_eq!(c.clear_previewed_avatars(A,preview["preview"].as_str().unwrap()).unwrap(),(icon.len()*2) as u64);
        assert_eq!(c.cache_usage(A)["avatarCount"],0);assert!(c.avatar(B,"one").is_some());assert!(c.directory(A).is_some());
        assert!(dir.join("private-action").exists()&&avatars.join("draft").exists()&&avatars.join("nested").is_dir());
    }
    #[test] fn clear_only_previewed_conversation_and_never_touch_other_accounts(){
        let t=tempfile::tempdir().unwrap();let c=Cache::new(Some(t.path().join("chat")));
        let group="pet-group:aaaaaaaaaaaaaaaaaaaaaaaa";let other="pet-group:bbbbbbbbbbbbbbbbbbbbbbbb";
        for who in [A,B]{for conv in [group,other]{c.remember_history(who,Some(conv),&json!({"messages":[]}));}}
        let rows=c.stored_conversations(A);let token=rows.as_array().unwrap().iter().find(|x|x["id"]==group).unwrap()["preview"].as_str().unwrap();
        assert!(c.clear_previewed_history(B,group,token).is_err());
        c.remember_history(A,Some(group),&json!({"messages":[{"id":"cccccccccccccccccccccccc","sender":"admin","kind":"text","createdAt":"2026-01-02T00:00:00Z","text":"more"}]}));
        assert!(c.clear_previewed_history(A,group,token).is_err());let latest=c.stored_conversations(A);
        let token=latest.as_array().unwrap().iter().find(|x|x["id"]==group).unwrap()["preview"].as_str().unwrap();
        c.clear_previewed_history(A,group,token).unwrap();assert!(c.history(A,Some(group)).is_none());assert!(c.history(A,Some(other)).is_some());assert!(c.history(B,Some(group)).is_some());
    }
    #[test] fn sync_restart_isolation(){
        let t=tempfile::tempdir().unwrap();let root=t.path().join("chat");let c=Cache::new(Some(root.clone()));assert_eq!(c.stored_sync(A),None);
        c.save_sync(A,8932);drop(c);let c=Cache::new(Some(root));assert_eq!(c.stored_sync(B),None);assert_eq!(c.stored_sync(A),Some(8932));
    }
}
pub fn avatar_src(bytes:&[u8])->Option<String> {
    Some(format!("data:{};base64,{}",crate::accounts::image_mime(bytes)?, STANDARD.encode(bytes)))
}

#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn chat_and_avatars_survive_restart_without_cross_account_leaks() {
        let temp=tempfile::tempdir().unwrap();
        let root=temp.path().join("chat");
        let owner="aaaaaaaaaaaaaaaaaaaaaaaa";
        let other="bbbbbbbbbbbbbbbbbbbbbbbb";
        let conv="pet-friends:aaaaaaaaaaaaaaaaaaaaaaaa:bbbbbbbbbbbbbbbbbbbbbbbb";
        let url="https://serve.giovan.cn/uploads/photos/valid.webp";
        let bytes=include_bytes!("../../assets/roles/jingjing/spritesheet.webp");
        // The cache accepts a bounded upload with a valid image type.
        let avatar=include_bytes!("../../assets/icon.png");
        assert!(avatar.len() as u64<=AVATAR_BYTES);
        let cache=Cache::new(Some(root.clone()));
        cache.remember_directory(owner,&json!({"selfId":owner,"token":"do not write","friendships":[{"conversationId":conv}]}));
        cache.remember_history(owner,Some(conv),&json!({"more":false,"messages":[{
            "id":"cccccccccccccccccccccccc","sender":"admin","kind":"text","createdAt":"2026-12-04T00:00:00Z",
            "conversationId":conv,"text":"本地聊天","sessionToken":"discard"}]}));
        cache.remember_avatar(owner,url,avatar);
        cache.remember_avatar(owner,"bad",&bytes[..4]);
        drop(cache);
        let reopened=Cache::new(Some(root));
        let mut directory=reopened.directory(owner).unwrap();
        reopened.apply_previews(owner,&mut directory);
        assert_eq!(directory["previews"][0]["text"],"本地聊天");
        assert!(directory.get("token").is_none());
        let page=reopened.history(owner,Some(conv)).unwrap();
        assert!(page["messages"][0].get("sessionToken").is_none());
        assert!(reopened.directory(other).is_none());
        assert!(reopened.history(other,Some(conv)).is_none());
        assert!(reopened.avatar(other,url).is_none());
        assert!(reopened.avatar(owner,"bad").is_none());
        assert!(reopened.avatar(owner,&format!("{url}?v=2")).is_none());
        assert_eq!(reopened.avatar(owner,url),avatar_src(avatar));
        reopened.remember_directory(owner,&json!({"selfId":owner,"friendships":[]}));
        assert!(reopened.history(owner,Some(conv)).is_none());
    }
}
