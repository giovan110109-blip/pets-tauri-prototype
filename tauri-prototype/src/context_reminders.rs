// Private, on-device timing. Only elapsed time is read: no event stream,
// keystrokes, app titles, screen contents, recordings or server requests.
use chrono::{Datelike, Timelike};
use serde::{Deserialize, Serialize};

const MIN: i64 = 60_000;
const COOLDOWN: i64 = 45 * MIN;
const BREAK_AFTER: i64 = 50 * MIN;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub daytime: bool,
    pub evening: bool,
    pub welcome: bool,
    pub wind_down: String,
}
impl Default for Settings {
    fn default() -> Self { Self { daytime: true, evening: true, welcome: true, wind_down: "23:30".into() } }
}
impl Settings {
    pub fn wind_down_minutes(&self) -> Option<i64> {
        let bytes=self.wind_down.as_bytes();
        if bytes.len()!=5 || bytes[2]!=b':' || [0,1,3,4].into_iter().any(|i|!bytes[i].is_ascii_digit()) { return None; }
        let (h,m)=(self.wind_down[..2].parse::<i64>().ok()?,self.wind_down[3..].parse::<i64>().ok()?);
        let elapsed=h*60+m;
        (h<24 && m<60 && !(390..1350).contains(&elapsed)).then_some(if elapsed<420 {elapsed+1440} else {elapsed})
    }
}

pub fn night_clock(time: &chrono::DateTime<chrono::Local>) -> (i32,i64) {
    let minute=i64::from(time.hour())*60+i64::from(time.minute());
    let day=time.num_days_from_ce();
    if minute<420 { (day-1,minute+1440) } else { (day,minute) }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct History {
    night: i32,
    night_count: u8,
    night_last: i64,
    wind_down_done: bool,
    last_break: i64,
}

#[derive(Clone,Copy,Debug,PartialEq,Eq)]
pub enum Cue { DayBreak, NightBreak, WindDown, Welcome, FocusEnd }
impl Cue {
    pub fn content(self) -> Option<(&'static str,&'static str,&'static str)> {
        Some(match self {
            Self::DayBreak=>("起来动一动","忙了挺久，起来走两步，活动一下肩膀吧。","stretch"),
            Self::NightBreak=>("夜里休息一下","忙了挺久，抬头看看远处吧。我在这儿等你。","look-away"),
            Self::WindDown=>("睡前收个尾","还在忙呀。保存一下，剩下的留给明天也行。","end-of-day"),
            Self::FocusEnd=>("专注结束","这一段忙完啦。换口气，再决定做下一件什么。","cheer"),
            Self::Welcome=>return None,
        })
    }
}

#[derive(Clone,Copy)]
pub struct Input {
    pub at: i64,
    pub night: i32,
    pub minute: i64,
    pub idle_seconds: Option<u64>, // None = locked, asleep or inactive session.
    pub occupied: bool,           // A bubble, music, or another foreground effect.
}

#[derive(Default)]
pub struct Runtime {
    last: Option<i64>,
    active_ms: i64,
    was_away: bool,
    pub focus_until: Option<i64>,
}
impl Runtime {
    pub fn step(&mut self, prefs: &Settings, history: &mut History, input: Input) -> Option<Cue> {
        let delta=self.last.replace(input.at).map_or(0,|t|input.at-t);
        let gap=!(0..=18_000).contains(&delta);
        let focus_done=self.focus_until.is_some_and(|until|input.at>=until);
        let Some(idle)=input.idle_seconds.filter(|_|!gap) else {
            self.active_ms=0; self.was_away=false;
            if focus_done { self.focus_until=None; }
            return None;
        };
        if focus_done {
            if idle>25 || self.focus_until.is_some_and(|until|input.at-until>2*MIN) { self.focus_until=None; }
            else if !input.occupied { self.focus_until=None; self.active_ms=0; return Some(Cue::FocusEnd); }
            return None;
        }
        if idle>=300 { self.active_ms=0; }
        else if idle<=120 { self.active_ms=self.active_ms.saturating_add(delta); }
        if idle>=900 { self.was_away=true; }
        if idle>25 { return None; }
        let welcomed=std::mem::take(&mut self.was_away);
        let at_night=input.minute>=1350;
        if input.occupied { return None; }
        if history.night!=input.night {
            history.night=input.night; history.night_count=0; history.night_last=0; history.wind_down_done=false;
        }
        if at_night && (history.night_count>=2 || input.at-history.night_last<COOLDOWN) {
            return None;
        }
        let since_break=input.at-history.last_break;
        let cue=if self.focus_until.is_some() { None }
            else if at_night && prefs.evening && !history.wind_down_done
                && prefs.wind_down_minutes().is_some_and(|t|input.minute>=t+30)
                && self.active_ms>=30*MIN { Some(Cue::WindDown) }
            else if at_night && prefs.evening && self.active_ms>=BREAK_AFTER && since_break>=COOLDOWN { Some(Cue::NightBreak) }
            else if !at_night && prefs.daytime && self.active_ms>=BREAK_AFTER && since_break>=COOLDOWN { Some(Cue::DayBreak) }
            else if welcomed && prefs.welcome { Some(Cue::Welcome) }
            else { None };
        if let Some(cue)=cue.filter(|cue|*cue!=Cue::Welcome) {
            self.active_ms=0;
            history.last_break=input.at;
            if at_night { history.night_count+=1; history.night_last=input.at; }
            if cue==Cue::WindDown { history.wind_down_done=true; }
        }
        cue
    }
}

#[cfg(target_os="macos")]
pub fn idle_seconds() -> Option<u64> {
    use std::ffi::{c_char, c_void};
    #[link(name="CoreGraphics",kind="framework")]
    unsafe extern "C" {
        fn CGEventSourceSecondsSinceLastEventType(state: i32, kind: u32) -> f64;
        fn CGSessionCopyCurrentDictionary() -> *const c_void;
    }
    #[link(name="CoreFoundation",kind="framework")]
    unsafe extern "C" {
        fn CFStringCreateWithCString(alloc:*const c_void,key:*const c_char,encoding:u32)->*const c_void;
        fn CFDictionaryGetValue(dict:*const c_void,key:*const c_void)->*const c_void;
        fn CFGetTypeID(value:*const c_void)->usize;
        fn CFBooleanGetTypeID()->usize;
        fn CFBooleanGetValue(value:*const c_void)->u8;
        fn CFRelease(value:*const c_void);
    }
    unsafe {
        let dict=CGSessionCopyCurrentDictionary();
        if dict.is_null() { return None; }
        let read = |name:&std::ffi::CStr| {
            let key=CFStringCreateWithCString(std::ptr::null(),name.as_ptr(),0x08000100);
            if key.is_null() { return None; }
            let value=CFDictionaryGetValue(dict,key);
            CFRelease(key);
            (!value.is_null() && CFGetTypeID(value)==CFBooleanGetTypeID()).then(||CFBooleanGetValue(value)!=0)
        };
        let available=read(c"kCGSessionOnConsoleKey")!=Some(false)
            && read(c"kCGSessionLoginDoneKey")==Some(true)
            && read(c"CGSSessionScreenIsLocked")!=Some(true);
        CFRelease(dict);
        if !available {return None;}
        let idle=CGEventSourceSecondsSinceLastEventType(0,u32::MAX);
        (idle.is_finite() && idle>=0.).then_some(idle as u64)
    }
}
#[cfg(target_os="windows")]
pub fn idle_seconds() -> Option<u64> {
    use std::ffi::c_void;
    #[repr(C)]
    struct LastInput { size: u32, time: u32 }
    #[link(name="user32")]
    unsafe extern "system" {
        fn OpenInputDesktop(flags:u32,inherit:i32,access:u32)->*mut c_void;
        fn CloseDesktop(desktop:*mut c_void)->i32;
        fn GetUserObjectInformationW(object:*mut c_void,index:i32,value:*mut c_void,size:u32,needed:*mut u32)->i32;
        fn GetLastInputInfo(info:*mut LastInput)->i32;
    }
    #[link(name="kernel32")]
    unsafe extern "system" { fn GetTickCount()->u32; }
    unsafe {
        let desktop=OpenInputDesktop(0,0,1);
        if desktop.is_null(){return None;}
        let mut name=[0u16;64];
        let mut needed=0;
        let ok=GetUserObjectInformationW(desktop,2,name.as_mut_ptr().cast(),128,&mut needed)!=0;
        CloseDesktop(desktop);
        let len=name.iter().position(|n|*n==0).unwrap_or(name.len());
        if !ok || !String::from_utf16_lossy(&name[..len]).eq_ignore_ascii_case("Default") {return None;}
        let mut info=LastInput{size:std::mem::size_of::<LastInput>() as u32,time:0};
        (GetLastInputInfo(&mut info)!=0).then(||u64::from(GetTickCount().wrapping_sub(info.time))/1000)
    }
}
#[cfg(not(any(target_os="macos",target_os="windows")))]
pub fn idle_seconds() -> Option<u64> { None }

#[cfg(test)]
mod tests {
    use super::*;
    fn input(at:i64,minute:i64,idle:Option<u64>)->Input { Input{at:at+6000*MIN,night:42,minute,idle_seconds:idle,occupied:false} }
    fn work(r:&mut Runtime,h:&mut History,seconds:i64,minute:i64,p:&Settings)->Vec<Cue>{
        let start=r.last.unwrap_or(6000*MIN)-6000*MIN;
        (0..=seconds).step_by(5).filter_map(|s|r.step(p,h,input(start+s*1000,minute,Some(0)))).collect()
    }
    #[test]
    fn daytime_break_requires_continuous_activity_and_welcome_has_no_bubble(){
        let (mut r,mut h)=(Runtime::default(),History::default());let p=Settings::default();
        assert!(work(&mut r,&mut h,2900,600,&p).is_empty());
        assert_eq!(work(&mut r,&mut h,150,600,&p),[Cue::DayBreak]);
        let t=r.last.unwrap()-6000*MIN;
        assert_eq!(r.step(&p,&mut h,input(t+5000,600,Some(900))),None);
        assert_eq!(r.step(&p,&mut h,input(t+10000,600,Some(0))),Some(Cue::Welcome));
        assert_eq!(Cue::Welcome.content(),None);
    }
    #[test]
    fn night_caps_across_midnight_and_never_backfills_on_wake(){
        let (mut r,mut h)=(Runtime::default(),History::default());let p=Settings::default();
        assert_eq!(work(&mut r,&mut h,3150,1370,&p),[Cue::NightBreak]);
        assert_eq!(work(&mut r,&mut h,3600,1460,&p),[Cue::WindDown]);
        assert!(work(&mut r,&mut h,3600,1530,&p).is_empty());
        let t=r.last.unwrap()-6000*MIN;
        r.focus_until=Some(6000*MIN+t+MIN);
        assert_eq!(r.step(&p,&mut h,input(t+2*MIN,1540,None)),None);
        assert_eq!(r.step(&p,&mut h,input(t+2*MIN+5000,1540,Some(0))),None);
        assert_eq!(r.focus_until,None);
    }
    #[test]
    fn music_defers_context_and_lock_discards_pending_cues(){
        let (mut r,mut h)=(Runtime::default(),History::default());let p=Settings::default();
        r.active_ms=BREAK_AFTER;r.last=Some(6000*MIN);
        let mut x=input(5000,1370,Some(0));x.occupied=true;
        assert_eq!(r.step(&p,&mut h,x),None);
        assert_eq!(r.step(&p,&mut h,input(10_000,1370,Some(0))),Some(Cue::NightBreak));
        let before_lock=10_000+COOLDOWN;
        r.last=Some(6000*MIN+before_lock);
        r.active_ms=BREAK_AFTER;
        r.was_away=true;
        assert_eq!(r.step(&p,&mut h,input(before_lock+5_000,1370,None)),None);
        assert_eq!(r.active_ms,0);
        assert_eq!(r.step(&p,&mut h,input(before_lock+10_000,1370,Some(0))),None);
        assert_eq!(h.night_count,1);
    }
    #[test]
    fn focus_finishes_once_when_user_is_present(){
        let (mut r,mut h)=(Runtime::default(),History::default());let p=Settings::default();
        r.focus_until=Some(6000*MIN+5_000);
        assert_eq!(r.step(&p,&mut h,input(0,600,Some(0))),None);
        assert_eq!(r.step(&p,&mut h,input(5_000,600,Some(0))),Some(Cue::FocusEnd));
        assert_eq!(r.step(&p,&mut h,input(10_000,600,Some(0))),None);
    }
}
