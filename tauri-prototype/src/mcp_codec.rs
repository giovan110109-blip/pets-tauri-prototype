// The MCP stdio adapter exposes only specific role operations, never a generic URL, shell, or file tool.
use serde_json::{json,Value};
use std::io::{self,BufRead,Write};
pub const LIMIT:usize=16*1024;
const VERSION:&str="2025-11-25";

const ROLE:&str="pets_list_roles";
const REF:&str="pets_get_role_reference";
const VALIDATE:&str="pets_validate_action";
const IMPORT_ROLE:&str="pets_import_role";
const IMPORT_ACTION:&str="pets_import_action";
pub fn action_file(name:&str)->bool{
    name.strip_suffix(".webp").is_some_and(|file|(1..=64).contains(&file.len())&&
        file.bytes().enumerate().all(|(i,b)|b.is_ascii_alphanumeric()||(i>0&&matches!(b,b'-'|b'_'))))
}
pub fn tool(name:&str,args:&Value)->bool{
    let Some(fields)=args.as_object()else{return false;};
    let permitted=match name{
        ROLE=>&[][..],
        REF=>&["roleId","exportPng"],
        VALIDATE=>&["roleId","fileName","frameMs"],
        IMPORT_ROLE=>&["folderName"],
        IMPORT_ACTION=>&["roleId","fileName","frameMs","name"],
        _=>return false,
    };
    if fields.keys().any(|k|!permitted.contains(&k.as_str())){return false;}
    if let Some(id)=fields.get("roleId"){
        if !id.as_str().is_some_and(crate::action_assets::role_ok){return false;}
    }
    match name{
        REF=>fields.get("exportPng").is_none_or(Value::is_boolean),
        IMPORT_ROLE=>args["folderName"].as_str().is_some_and(crate::mcp_import::folder_name),
        VALIDATE|IMPORT_ACTION=>args["fileName"].as_str().is_some_and(action_file)&&
            fields.get("frameMs").is_none_or(|v|v.as_u64().is_some_and(|v|(40..=1000).contains(&v)))&&
            (name!=IMPORT_ACTION||args["name"].as_str().is_some_and(|s|!s.trim().is_empty()&&s.encode_utf16().count()<=24&&!s.chars().any(char::is_control))),
        _=>true
    }
}
fn tools()->Value{
    let schema=|properties:Value,required:Value|json!({"type":"object","properties":properties,"required":required,"additionalProperties":false});
    json!([
        {"name":ROLE,"description":"查看本机角色和素材尺寸。","inputSchema":schema(json!({}),json!([])),
            "annotations":{"readOnlyHint":true,"openWorldHint":false}},
        {"name":REF,"description":"查看已安装角色参考图规格；exportPng=true 只打开本机保存对话框，不返回图片及路径。","inputSchema":schema(
            json!({"roleId":{"type":"string"},"exportPng":{"type":"boolean","default":false}}),json!([])),
            "annotations":{"destructiveHint":false,"openWorldHint":false}},
        {"name":VALIDATE,"description":"校验本机 MCP 收件箱内的 WebP 动作；只接收文件名，不接受路径或 URL。",
            "inputSchema":schema(json!({"roleId":{"type":"string"},"fileName":{"type":"string"},"frameMs":{"type":"integer","minimum":40,"maximum":1000,"default":90}}),json!(["fileName"])),
            "annotations":{"readOnlyHint":true,"openWorldHint":false}},
        {"name":IMPORT_ROLE,"description":"从收件箱的普通文件夹导入一个角色，先在桌宠确认，仅本机可用。",
            "inputSchema":schema(json!({"folderName":{"type":"string"}}),json!(["folderName"])),
            "annotations":{"readOnlyHint":false,"destructiveHint":false,"openWorldHint":false}},
        {"name":IMPORT_ACTION,"description":"从收件箱导入 WebP 动作；只在确认后保存到当前账号的本机动作库。",
            "inputSchema":schema(json!({"roleId":{"type":"string"},"fileName":{"type":"string"},"frameMs":{"type":"integer","minimum":40,"maximum":1000},"name":{"type":"string","minLength":1,"maxLength":24}}),json!(["fileName","name"])),
            "annotations":{"readOnlyHint":false,"destructiveHint":false,"openWorldHint":false}}
    ])
}
#[derive(Default)]
pub struct Protocol{initialized:bool,ready:bool}
impl Protocol{
    pub fn receive(&mut self,line:&[u8],call:&mut impl FnMut(&str,&Value)->Result<Value,String>)->Option<Value>{
        let fail=|id:Value,code:i32,message:&str|Some(json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}}));
        let Ok(request)=serde_json::from_slice::<Value>(line)else{return fail(Value::Null,-32700,"Parse error");};
        let Some(method)=request["method"].as_str().filter(|_|request["jsonrpc"]=="2.0")else{
            return fail(Value::Null,-32600,"Invalid Request");
        };
        let params=&request["params"];
        let Some(id)=request.get("id")else{
            if self.initialized&&method=="notifications/initialized"{self.ready=true;}
            return None;
        };
        if !(id.as_str().is_some_and(|s|s.len()<=128)||id.as_i64().is_some_and(|v|(-9_007_199_254_740_991..=9_007_199_254_740_991).contains(&v))) {
            return fail(Value::Null,-32600,"Invalid Request");
        }
        let result=match method{
            "ping"=>json!({}),
            "initialize" if !self.initialized=>{
                let Some(version)=params["protocolVersion"].as_str()else{return fail(id.clone(),-32602,"Invalid params");};
                self.initialized=true;
                json!({"protocolVersion":if matches!(version,"2025-11-25"|"2025-06-18"|"2025-03-26"|"2024-11-05"){version}else{VERSION},
                    "capabilities":{"tools":{}},"serverInfo":{"name":"giovan-pets","version":"0.1.0"}})
            },
            _ if !self.ready=>return fail(id.clone(),-32000,"MCP 尚未初始化。"),
            "tools/list"=>json!({"tools":tools()}),
            "tools/call"=>{
                let default=json!({});
                let args=params.get("arguments").unwrap_or(&default);
                let Some(name)=params["name"].as_str().filter(|name|tool(name,args))else{return fail(id.clone(),-32602,"工具或参数无效。");};
                match call(name,args){
                    Ok(data)=>json!({"content":[{"type":"text","text":data.to_string()}],"structuredContent":data}),
                    Err(err)=>json!({"isError":true,"content":[{"type":"text","text":err}]}),
                }
            },
            _=>return fail(id.clone(),-32601,"Method not found")
        };
        Some(json!({"jsonrpc":"2.0","id":id,"result":result}))
    }
}
pub fn limited_line(reader:&mut impl BufRead)->io::Result<Option<Vec<u8>>>{
    let mut bytes=Vec::new();
    loop{
        let buffer=reader.fill_buf()?;
        if buffer.is_empty(){return if bytes.is_empty(){Ok(None)}else{Err(io::Error::other("incomplete line"))};}
        let n=buffer.iter().position(|b|*b==b'\n').map(|at|at+1).unwrap_or(buffer.len());
        if bytes.len()+n>LIMIT{return Err(io::Error::other("line too long"));}
        bytes.extend_from_slice(&buffer[..n]);
        reader.consume(n);
        if bytes.last()==Some(&b'\n'){return Ok(Some(bytes));}
    }
}
pub fn stdio(mut call:impl FnMut(&str,&Value)->Result<Value,String>){
    let mut stdin=io::stdin().lock();
    let mut stdout=io::stdout().lock();
    let mut session=Protocol::default();
    while let Ok(Some(line))=limited_line(&mut stdin){
        if let Some(reply)=session.receive(&line,&mut call){
            if writeln!(stdout,"{reply}").and_then(|_|stdout.flush()).is_err(){break;}
        }
    }
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn refuses_path_and_forwards_only_allowed_methods_after_initialization(){
        assert!(!action_file("../a.webp"));assert!(!action_file("x/y.webp"));assert!(action_file("milk-tea_01.webp"));
        assert!(!tool(ROLE,&json!({"extra":"x"})));
        let mut p=Protocol::default();let mut calls=Vec::new();
        let mut call=|name:&str,args:&Value|{calls.push((name.to_owned(),args.clone()));Ok(json!({"roles":[]}))};
        let request=|id,method,params|json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}).to_string();
        assert_eq!(p.receive(request(1,"tools/list",json!({})).as_bytes(),&mut call).unwrap()["error"]["code"],-32000);
        assert_eq!(p.receive(request(2,"initialize",json!({"protocolVersion":"2025-11-25"})).as_bytes(),&mut call).unwrap()["result"]["protocolVersion"],VERSION);
        assert!(p.receive(br#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#,&mut call).is_none());
        assert_eq!(p.receive(request(3,"tools/call",json!({"name":"pets_list_roles","arguments":{}})).as_bytes(),&mut call).unwrap()["result"]["structuredContent"]["roles"],json!([]));
        assert_eq!(p.receive(request(4,"tools/call",json!({"name":"shell","arguments":{}})).as_bytes(),&mut call).unwrap()["error"]["code"],-32602);
        assert_eq!(calls.len(),1);
    }
    #[test]
    fn rejects_long_and_incomplete_lines(){
        assert!(limited_line(&mut &vec![0;LIMIT+1][..]).is_err());
        assert!(limited_line(&mut &b"abc"[..]).is_err());
        assert_eq!(limited_line(&mut &b"one\ntwo\n"[..]).unwrap().unwrap(),b"one\n");
    }
}
