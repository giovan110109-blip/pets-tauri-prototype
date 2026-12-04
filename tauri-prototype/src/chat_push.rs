// The socket only invalidates HTTP data. It never delivers messages or passes credentials to the webview.
use futures_util::{SinkExt,StreamExt};
use reqwest::Url;
use serde_json::{json,Value};
use std::time::{Duration,SystemTime,UNIX_EPOCH};
use tokio::{sync::watch,time::{timeout,timeout_at,Instant}};
use tokio_tungstenite::{connect_async_with_config,tungstenite::{Message,protocol::WebSocketConfig}};

const HANDSHAKE:Duration=Duration::from_secs(8);
const SILENCE:Duration=Duration::from_secs(70);
#[derive(Clone, Copy, Default)]
pub struct Signal {pub ready:bool,pub revision:Option<u64>,pub transitions:u64,pub forced:u64}
impl Signal{
    pub fn needs_pull(&self,previous:Self,cursor:Option<u64>)->bool{
        self.transitions!=previous.transitions||self.forced!=previous.forced||
            self.revision.is_some_and(|revision|Some(revision)!=cursor)
    }
}
#[derive(Debug,PartialEq,Eq)]
enum Frame{Ready,Change(Option<u64>),Ignore}

pub fn endpoint(origin:&Url)->Option<Url>{
    let scheme=match (origin.scheme(),origin.host_str()){
        ("https",Some(_))=>"wss",
        ("http",Some("127.0.0.1"|"[::1]"))=>"ws",
        _=>return None
    };
    if !origin.username().is_empty()||origin.password().is_some(){return None;}
    let mut url=origin.join("/api/pets/chat/push").ok()?;
    url.set_scheme(scheme).ok()?;
    Some(url)
}
fn parse(text:&str, ready:bool)->Frame{
    if text.len()>512 {return Frame::Ignore;}
    let Ok(value)=serde_json::from_str::<Value>(text)else{return Frame::Ignore;};
    match (value["type"].as_str(),ready){
        (Some("ready"),false)=>Frame::Ready,
        (Some("changed"),true)=>Frame::Change(None),
        (Some("revision"),true)=>value["revision"].as_u64().filter(|v|*v<=9_007_199_254_740_991)
            .map(|v|Frame::Change(Some(v))).unwrap_or(Frame::Ignore),
        _=>Frame::Ignore
    }
}
async fn connection(url:&Url,token:&str,out:&watch::Sender<Signal>)->bool{
    let mut deadline=Instant::now()+HANDSHAKE;
    let config=WebSocketConfig::default().max_message_size(Some(512)).max_frame_size(Some(512));
    let Ok(Ok((mut socket,_)))=timeout_at(deadline,connect_async_with_config(url.as_str(),Some(config),true)).await else{return false;};
    let auth=json!({"type":"auth","token":token}).to_string();
    if !matches!(timeout_at(deadline,socket.send(Message::text(auth))).await,Ok(Ok(()))){return false;}
    let mut ready=false;
    let mut sustained=false;
    while let Ok(Some(Ok(message)))=timeout_at(deadline,socket.next()).await{
        match message{
            Message::Text(text)=>match parse(&text,ready){
                Frame::Ready=>{
                    ready=true;
                    deadline=Instant::now()+SILENCE;
                    out.send_modify(|s|{s.ready=true;s.revision=None;s.transitions=s.transitions.wrapping_add(1);});
                },
                Frame::Change(revision)=>{
                    sustained|=revision.is_some();
                    deadline=Instant::now()+SILENCE;
                    out.send_modify(|s|{
                        s.revision=revision;
                        if revision.is_none(){s.forced=s.forced.wrapping_add(1);}
                    });
                },
                Frame::Ignore=>{}
            },
            Message::Ping(_)=>{
                // tungstenite queues the pong; flush it without allowing pings to extend the protocol deadline.
                if !matches!(timeout(Duration::from_secs(2),socket.flush()).await,Ok(Ok(()))){break;}
            },
            Message::Close(_)=>break,
            _=>{}
        }
    }
    if ready{out.send_modify(|s|{s.ready=false;s.revision=None;s.transitions=s.transitions.wrapping_add(1);});}
    sustained
}
fn backoff(failures:u32,jitter:u64)->Duration{
    let base=(1000_u64<<failures.min(6)).min(45_000);
    Duration::from_millis(base+jitter%((base/2).min(1000)))
}
pub async fn run(url:Url,token:String,out:watch::Sender<Signal>){
    let mut failures=0;
    loop{
        if out.is_closed(){return;}
        if connection(&url,&token,&out).await{failures=0;}
        let now=SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().subsec_micros() as u64;
        tokio::time::sleep(backoff(failures,now)).await;
        failures=(failures+1).min(6);
    }
}

#[cfg(test)]
mod tests{
    use super::*;
    use tokio::net::TcpListener;
    #[test]
    fn accepts_only_protocol_signals_and_same_origin(){
        assert_eq!(endpoint(&Url::parse("https://pet.example/old?token=abc").unwrap()).unwrap().as_str(),"wss://pet.example/api/pets/chat/push");
        assert!(endpoint(&Url::parse("http://pet.example/").unwrap()).is_none());
        assert!(endpoint(&Url::parse("https://secret@pet.example/").unwrap()).is_none());
        assert_eq!(parse(r#"{"type":"revision","revision":0}"#,false),Frame::Ignore);
        assert_eq!(parse(r#"{"type":"revision","revision":0}"#,true),Frame::Change(Some(0)));
        assert_eq!(parse(r#"{"type":"revision","revision":9007199254740992}"#,true),Frame::Ignore);
        assert_eq!(backoff(25,0),Duration::from_secs(45));
        let before=Signal{ready:true,revision:Some(7),transitions:1,forced:0};
        assert!(!before.needs_pull(before,Some(7)));
        assert!(before.needs_pull(before,Some(6)));
        assert!(Signal{forced:1,..before}.needs_pull(before,Some(7)));
    }
    #[test]
    fn authenticates_reconnects_and_reports_signals_from_local_server(){
        use futures_util::future::join;
        tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(async{
            let listener=TcpListener::bind("127.0.0.1:0").await.unwrap();
            let url=endpoint(&Url::parse(&format!("http://{}",listener.local_addr().unwrap())).unwrap()).unwrap();
            let (tx,mut rx)=watch::channel(Signal::default());
            let task=tokio::spawn(run(url,"fixture-only-token".into(),tx));
            async fn server_once(listener:&TcpListener){
                let (stream,_)=listener.accept().await.unwrap();
                let mut ws=tokio_tungstenite::accept_async(stream).await.unwrap();
                let msg=ws.next().await.unwrap().unwrap();
                assert_eq!(serde_json::from_str::<Value>(msg.to_text().unwrap()).unwrap(),
                    json!({"type":"auth","token":"fixture-only-token"}));
                ws.send(Message::text(r#"{"type":"ready"}"#)).await.unwrap();
                ws.send(Message::text(r#"{"type":"revision","revision":12}"#)).await.unwrap();
                // Keep the socket open until the observing task sees revision 12.
                tokio::time::sleep(Duration::from_millis(50)).await;
                ws.close(None).await.unwrap();
            }
            let service=async {server_once(&listener).await;server_once(&listener).await;};
            let observation=async {
                for transitions in [1,3]{
                    loop{
                        rx.changed().await.unwrap();
                        let state=*rx.borrow_and_update();
                        if state.ready&&state.revision==Some(12)&&state.transitions==transitions{break;}
                    }
                    loop{
                        rx.changed().await.unwrap();
                        let state=*rx.borrow_and_update();
                        if !state.ready&&state.transitions==transitions+1{break;}
                    }
                }
            };
            timeout(Duration::from_secs(5),join(service,observation)).await.unwrap();
            task.abort();
        });
    }
}
