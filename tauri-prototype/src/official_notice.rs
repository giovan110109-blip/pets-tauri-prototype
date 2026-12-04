use crate::{accounts::{Accounts,bounded},role_cache,webp};
use base64::{engine::general_purpose::STANDARD,Engine};
use reqwest::Method;
use serde_json::{json,Value};
use sha2::{Digest,Sha256};
use std::time::{Duration,SystemTime,UNIX_EPOCH};

fn path(role:&str,reference:&Value)->Option<String>{
    if !matches!(role,"chibi-glasses"|"jingjing"|"xingjiuqi") || reference["roleKey"]!=role{return None;}
    let id=reference["id"].as_str().filter(|id|(1..=64).contains(&id.len())&&id.bytes().enumerate().all(
        |(index,b)|b.is_ascii_lowercase()||b.is_ascii_digit()||(index>0&&b==b'-')))?;
    let path=format!("/api/pets/quick-reminders/actions/{id}");
    (reference["manifestPath"]==format!("{path}/manifest")).then_some(path)
}
struct Manifest{width:usize,height:usize,columns:usize,row:usize,frames:Vec<usize>,delays:Vec<usize>,sha:String}
fn n(value:&Value,range:std::ops::RangeInclusive<u64>)->Option<usize>{
    value.as_u64().filter(|value|range.contains(value)).map(|value|value as usize)
}
fn validate(data:&Value,reference:&Value,role:&str,path:&str)->Option<Manifest>{
    if data["id"]!=reference["id"]||data["roleKey"]!=role||data["sheetPath"]!=format!("{path}/sheet.webp"){return None;}
    let width=n(&data["cellWidth"],1..=512)?;
    let height=n(&data["cellHeight"],1..=512)?;
    let columns=n(&data["columns"],1..=32)?;
    let row=n(&data["motion"]["row"],0..=31)?;
    let frames=data["motion"]["frames"].as_array().filter(|frames|(1..=32).contains(&frames.len()))?.iter()
        .map(|value|n(value,0..=(columns-1) as u64)).collect::<Option<Vec<_>>>()?;
    let delay=&data["motion"]["delayMs"];
    let delays=if let Some(array)=delay.as_array(){
        if array.len()!=frames.len(){return None;}
        array.iter().map(|v|n(v,20..=5000)).collect::<Option<Vec<_>>>()?
    }else{vec![n(delay,20..=5000)?;frames.len()]};
    if delays.iter().sum::<usize>()>12_000{return None;}
    let sha=data["sha256"].as_str().filter(|id|id.len()==64&&role_cache::hex(id))?.to_owned();
    Some(Manifest{width,height,columns,row,frames,delays,sha})
}
pub async fn load(account:&Accounts,token:&str,role:&str,reference:&Value)->Option<Value>{
    let path=path(role,reference)?;
    let raw=account.request(Method::GET,&format!("{path}/manifest"),Some(token),None,None).await.ok()?;
    let m=validate(&raw,reference,role,&path)?;
    let (client,origin)=account.public_http();
    let sheet=origin.join(&format!("{path}/sheet.webp")).ok()?;
    let stamp=SystemTime::now().duration_since(UNIX_EPOCH).ok()?.as_millis();
    let response=client.get(sheet).bearer_auth(token).header("x-request-timestamp",stamp.to_string())
        .header("cache-control","no-store").timeout(Duration::from_secs(5)).send().await.ok()?;
    if !response.status().is_success(){return None;}
    let bytes=bounded(response,8*1024*1024).await.ok()?;
    let digest=Sha256::digest(&bytes).iter().map(|b|format!("{b:02x}")).collect::<String>();
    let (w,h)=webp::dimensions(&bytes)?;
    if digest!=m.sha||w!=m.columns*m.width||h%m.height!=0||(m.row+1)*m.height>h||w.checked_mul(h)?>12*1024*1024{return None;}
    Some(json!({"roleId":role,"official":true,"imageUrl":format!("data:image/webp;base64,{}",STANDARD.encode(bytes)),
        "frameWidth":m.width,"frameHeight":m.height,"frameCount":m.frames.len(),"frameMs":m.delays[0],
        "row":m.row,"frames":m.frames,"delays":m.delays}))
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn validates_official_path_and_rejects_unrelated_role_or_invalid_frame(){
        let reference=json!({"id":"motion-coffee","roleKey":"jingjing","manifestPath":"/api/pets/quick-reminders/actions/motion-coffee/manifest"});
        let valid=path("jingjing",&reference).unwrap();
        assert!(path("chibi-glasses",&reference).is_none());
        let mut data=json!({"id":"motion-coffee","roleKey":"jingjing","sheetPath":format!("{valid}/sheet.webp"),
            "cellWidth":192,"cellHeight":208,"columns":6,"motion":{"row":0,"frames":[0,5],"delayMs":[100,200]},
            "sha256":"a".repeat(64)});
        assert!(validate(&data,&reference,"jingjing",&valid).is_some());
        data["motion"]["frames"][1]=json!(6);
        assert!(validate(&data,&reference,"jingjing",&valid).is_none());
    }
}
