// Local presentation signals only; never inspect window titles, app lists, microphones or screen content.
use chrono::{Local,TimeZone,Timelike};
use serde::{Serialize,Deserialize};
use std::sync::atomic::{AtomicU8,AtomicI64,Ordering};
use tauri::AppHandle;
#[derive(Clone,PartialEq,Serialize,Deserialize)]
#[serde(default,rename_all="camelCase")]
pub struct Policy{pub scheduled:bool,pub start:u16,pub end:u16,pub fullscreen:bool,pub meeting:bool,pub presentation:bool,pub important:bool,pub local:bool,pub desktop:DesktopTypes}
impl Default for Policy{fn default()->Self{Self{scheduled:false,start:1320,end:480,fullscreen:false,meeting:false,presentation:false,important:false,local:true,desktop:DesktopTypes::default()}}}
#[derive(Clone,Copy)]
pub(crate) enum DesktopNotice{Private,Group,GameTurn,GameResult}
#[derive(Clone,Copy,PartialEq,Serialize,Deserialize)]
#[serde(default,rename_all="camelCase")]
pub(crate) struct DesktopTypes{private:bool,group:bool,game_turn:bool,game_result:bool}
impl Default for DesktopTypes{
    fn default()->Self{Self{private:true,group:true,game_turn:true,game_result:true}}
}
impl DesktopTypes{
    pub(crate) fn allows(self,kind:DesktopNotice)->bool{
        match kind{
            DesktopNotice::Private=>self.private, DesktopNotice::Group=>self.group,
            DesktopNotice::GameTurn=>self.game_turn, DesktopNotice::GameResult=>self.game_result,
        }
    }
    pub(crate) fn set(&mut self,key:&str,value:bool)->bool{
        let field=match key{
            "private"=>&mut self.private,"group"=>&mut self.group,
            "gameTurn"=>&mut self.game_turn,"gameResult"=>&mut self.game_result,_=>return false,
        };
        *field=value;true
    }
}
pub fn minute(s:&str)->Option<u16>{
    let b=s.as_bytes();if b.len()!=5||b[2]!=b':'||![b[0],b[1],b[3],b[4]].iter().all(u8::is_ascii_digit){return None;}
    let h=s[..2].parse::<u16>().ok()?;let m=s[3..].parse::<u16>().ok()?;(h<24&&m<60).then_some(h*60+m)
}
fn inside(s:u16,e:u16,m:u16)->bool{s!=e&&s<1440&&e<1440&&if s<e{s<=m&&m<e}else{m>=s||m<e}}
impl Policy{pub fn active(&self,t:i64,scene:u8)->bool{
    self.meeting || (self.fullscreen && scene&1!=0) || (self.presentation && scene&2!=0) ||
    self.scheduled && Local.timestamp_millis_opt(t).single().is_some_and(|l|inside(self.start,self.end,(l.hour()*60+l.minute()) as u16))
}}
static SCENE:AtomicU8=AtomicU8::new(0);
static LAST:AtomicI64=AtomicI64::new(0);
pub fn scene()->u8{let age=chrono::Utc::now().timestamp_millis().saturating_sub(LAST.load(Ordering::Relaxed));if (0..8000).contains(&age){SCENE.load(Ordering::Relaxed)}else{0}}
pub fn poll(app:&AppHandle){
    let t=chrono::Utc::now().timestamp_millis();let prev=LAST.load(Ordering::Relaxed);
    if (0..2000).contains(&t.saturating_sub(prev))||LAST.compare_exchange(prev,t,Ordering::Relaxed,Ordering::Relaxed).is_err(){return;}
    #[cfg(target_os="macos")]
    {let _=app.run_on_main_thread(||{
        use objc2_app_kit::{NSApplication,NSApplicationPresentationOptions as Opt};
        if let Some(mtm)=objc2_foundation::MainThreadMarker::new(){
            let options=NSApplication::sharedApplication(mtm).currentSystemPresentationOptions();
            SCENE.store(if options.contains(Opt::FullScreen){1}else{0},Ordering::Relaxed);
        }
    });}
    #[cfg(target_os="windows")]
    {#[link(name="shell32")] unsafe extern "system"{fn SHQueryUserNotificationState(out:*mut i32)->i32;}
     let mut state=0;let ok=unsafe{SHQueryUserNotificationState(&mut state)}>=0;
     SCENE.store(if !ok{0}else{match state{3=>1,4=>2,_=>0}},Ordering::Relaxed);let _=app;}
    #[cfg(not(any(target_os="windows",target_os="macos")))] let _=app;
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test] fn schedules_include_start_exclude_end_and_cross_midnight(){assert!(inside(1320,480,1320));assert!(inside(1320,480,60));assert!(!inside(1320,480,480));assert!(!inside(100,100,100));assert_eq!(minute("23:59"),Some(1439));assert_eq!(minute("12:60"),None);}
    #[test] fn scene_switches_are_independent(){let mut p=Policy::default();p.fullscreen=true;assert!(p.active(0,1));assert!(!p.active(0,2));p.fullscreen=false;p.presentation=true;assert!(p.active(0,2));p.presentation=false;p.meeting=true;assert!(p.active(0,0));}
}
