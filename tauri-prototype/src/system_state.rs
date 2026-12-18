// Local desktop signals only: no input or audio capture, server calls, or new permissions.
use std::{
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    time::{Duration, Instant, SystemTime},
};
use tauri::{Emitter, Manager, PhysicalPosition, WebviewWindow};

type Area = (i64, i64, i64, i64);

#[derive(Clone, Copy, Default, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct State {
    asleep: bool,
    low_power: bool,
}

#[derive(Default)]
pub struct Desktop(Mutex<State>);

#[tauri::command]
pub fn desktop_system_state(window: WebviewWindow) -> State {
    if window.label() != "pet" {
        return State::default();
    }
    *window.state::<Desktop>().0.lock().unwrap()
}

pub(crate) fn is_asleep(app: &tauri::AppHandle) -> bool {
    app.state::<Desktop>().0.lock().map(|state|state.asleep).unwrap_or(true)
}

fn low_battery(percent: Option<u8>, external_power: bool, previously_low: bool) -> bool {
    !external_power && percent.is_some_and(|n| n <= if previously_low { 23 } else { 20 })
}

fn fits((x, y, w, h): Area, (ax, ay, aw, ah): Area) -> bool {
    x >= ax
        && y >= ay
        && (x + w <= ax + aw || (w > aw && x == ax))
        && (y + h <= ay + ah || (h > ah && y == ay))
}

fn clamp((x, y, w, h): Area, (ax, ay, aw, ah): Area) -> PhysicalPosition<i32> {
    PhysicalPosition::new(
        x.clamp(ax, ax + (aw - w).max(0)) as i32,
        y.clamp(ay, ay + (ah - h).max(0)) as i32,
    )
}

fn target(rect: Area, areas: &[Area], primary: Option<Area>) -> Option<PhysicalPosition<i32>> {
    if areas.iter().any(|&a| fits(rect, a)) {
        return None;
    }
    let (x, y, w, h) = rect;
    let overlap = |(ax, ay, aw, ah): Area| {
        ((x + w).min(ax + aw) - x.max(ax)).max(0) * ((y + h).min(ay + ah) - y.max(ay)).max(0)
    };
    let nearest = areas
        .iter()
        .copied()
        .max_by_key(|&area| overlap(area))
        .filter(|&a| overlap(a) > 0);
    nearest
        .or(primary)
        .or_else(|| areas.first().copied())
        .map(|a| clamp(rect, a))
}

fn work(monitor: &tauri::Monitor) -> Area {
    let a = monitor.work_area();
    (
        a.position.x.into(),
        a.position.y.into(),
        a.size.width.into(),
        a.size.height.into(),
    )
}

fn rescue(pet: &WebviewWindow, areas: &[Area], primary: Option<Area>) {
    let app = pet.app_handle();
    let recover = |w: &WebviewWindow, is_pet: bool| {
        if !w.is_visible().unwrap_or(false)
            || w.is_minimized().unwrap_or(false)
            || w.is_maximized().unwrap_or(false)
            || w.is_fullscreen().unwrap_or(false)
        {
            return;
        }
        let (Ok(pos), Ok(size)) = (w.outer_position(), w.outer_size()) else {
            return;
        };
        let rect = (
            pos.x.into(),
            pos.y.into(),
            size.width.into(),
            size.height.into(),
        );
        if let Some(destination) = target(rect, areas, primary) {
            if is_pet || crate::placement::position(app, w).is_err() {
                let _ = w.set_position(destination);
            }
        }
    };
    recover(pet, true);
    for (label, w) in app.webview_windows() {
        // Transient overlays have their own anchoring; never show or focus a window here.
        if !matches!(
            label.as_str(),
            "pet" | "bubble" | "visitor" | "desktop-feedback"
        ) {
            recover(&w, false);
        }
    }
}

static DISPLAY_CHANGE: AtomicU64 = AtomicU64::new(1);
fn display_changed() {
    DISPLAY_CHANGE.fetch_add(1, Ordering::Release);
}
fn monitor_due(applied: u64, generation: u64, waking: bool, fallback: bool) -> bool {
    applied != generation || waking || fallback
}

pub fn start(pet: WebviewWindow) {
    platform::subscribe(&pet);
    tauri::async_runtime::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(3));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut previous = (Vec::new(), None);
        let mut battery_low = false;
        let mut applied = 0;
        let mut checked = Instant::now();
        let mut last = SystemTime::now();
        loop {
            tick.tick().await;
            let now = SystemTime::now();
            let wake_gap = now
                .duration_since(last)
                .is_ok_and(|gap| gap > Duration::from_secs(8));
            last = now;
            let desktop = pet.state::<Desktop>();
            let power = platform::battery();
            battery_low = low_battery(power.0,power.1,battery_low);
            let (new, old) = {
                let mut state = desktop.0.lock().unwrap();
                let old = *state;
                let new = State {
                    asleep: platform::asleep(),
                    low_power: pet.state::<crate::desktop_appearance::Appearance>().prefer_economy() || battery_low,
                };
                *state = new;
                (new, old)
            };
            if new != old {
                if new.asleep && !old.asleep{crate::visitor::recover(pet.app_handle());}
                #[cfg(any(target_os = "macos", target_os = "windows"))]
                crate::typing_activity::awake(!new.asleep);
                #[cfg(target_os = "macos")]
                crate::typing_activity::keycaps_low_power(new.low_power);
                let _ = pet.emit("prototype-desktop-system", new);
            }
            let waking = old.asleep || wake_gap;
            let generation = DISPLAY_CHANGE.load(Ordering::Acquire);
            if new.asleep
                || !monitor_due(
                    applied,
                    generation,
                    waking,
                    checked.elapsed() >= Duration::from_secs(60),
                )
            {
                continue;
            }
            let (send, recv) = tokio::sync::oneshot::channel();
            let w = pet.clone();
            let old = std::mem::take(&mut previous);
            if pet
                .run_on_main_thread(move || {
                    let current = w.available_monitors().ok().and_then(|list| {
                        let mut marks: Vec<_> = list
                            .iter()
                            .map(|m| (work(m), m.scale_factor().to_bits()))
                            .collect();
                        marks.sort_unstable();
                        if marks.is_empty() {
                            return None;
                        }
                        let primary = w.primary_monitor().ok().flatten().as_ref().map(work);
                        if waking || (marks.as_slice(), primary) != (old.0.as_slice(), old.1) {
                            rescue(&w, &marks.iter().map(|m| m.0).collect::<Vec<_>>(), primary);
                        }
                        Some((marks, primary))
                    });
                    let success = current.is_some();
                    let _ = send.send((current.unwrap_or(old), success));
                })
                .is_err()
            {
                break;
            }
            match recv.await {
                Ok((marks, success)) => {
                    previous = marks;
                    if success {
                        applied = generation;
                        checked = Instant::now();
                    }
                }
                Err(_) => break,
            }
        }
    });
}

#[cfg(target_os = "macos")]
mod platform {
    use std::ffi::{c_char, c_void};
    type Ref = *const c_void;

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGMainDisplayID() -> u32;
        fn CGDisplayRegisterReconfigurationCallback(
            callback: unsafe extern "C" fn(u32, u32, *mut c_void),
            user: *mut c_void,
        ) -> i32;
        fn CGDisplayIsAsleep(display: u32) -> u32;
        fn CGSessionCopyCurrentDictionary() -> Ref;
    }
    #[link(name = "IOKit", kind = "framework")]
    extern "C" {
        fn IOPSCopyPowerSourcesInfo() -> Ref;
        fn IOPSCopyPowerSourcesList(info: Ref) -> Ref;
        fn IOPSGetPowerSourceDescription(info: Ref, source: Ref) -> Ref;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFRelease(value: Ref);
        fn CFArrayGetCount(array: Ref) -> isize;
        fn CFArrayGetValueAtIndex(array: Ref, index: isize) -> Ref;
        fn CFStringCreateWithCString(allocator: Ref, text: *const c_char, encoding: u32) -> Ref;
        fn CFDictionaryGetValue(dict: Ref, key: Ref) -> Ref;
        fn CFEqual(a: Ref, b: Ref) -> u8;
        fn CFBooleanGetTypeID() -> usize;
        fn CFBooleanGetValue(value: Ref) -> u8;
        fn CFNumberGetTypeID() -> usize;
        fn CFGetTypeID(value: Ref) -> usize;
        fn CFNumberGetValue(value: Ref, kind: isize, out: *mut c_void) -> u8;
    }
    struct Owned(Ref);
    impl Drop for Owned {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { CFRelease(self.0) }
            }
        }
    }
    impl Owned {
        fn string(text: &std::ffi::CStr) -> Self {
            Self(unsafe { CFStringCreateWithCString(std::ptr::null(), text.as_ptr(), 0x08000100) })
        }
    }
    fn get(dict: Ref, key: &std::ffi::CStr) -> Ref {
        let key = Owned::string(key);
        if key.0.is_null() {
            return std::ptr::null();
        }
        unsafe { CFDictionaryGetValue(dict, key.0) }
    }
    fn equals(value: Ref, text: &std::ffi::CStr) -> bool {
        let text = Owned::string(text);
        !value.is_null() && !text.0.is_null() && unsafe { CFEqual(value, text.0) != 0 }
    }
    fn number(value: Ref) -> Option<i32> {
        let mut n = 0i32;
        if value.is_null() {
            return None;
        }
        unsafe {
            (CFGetTypeID(value) == CFNumberGetTypeID()
                && CFNumberGetValue(value, 3, (&mut n as *mut i32).cast()) != 0)
                .then_some(n)
        }
    }
    unsafe extern "C" fn display_event(_: u32, flags: u32, _: *mut c_void) {
        // Ignore begin-configuration; only query once the change has settled.
        if flags & 1 == 0 {
            super::display_changed();
        }
    }
    pub fn subscribe(_: &tauri::WebviewWindow) {
        // Callback has no captured state and lives for the lifetime of the process.
        unsafe {
            CGDisplayRegisterReconfigurationCallback(display_event, std::ptr::null_mut());
        }
    }
    fn boolean(value:Ref)->Option<bool>{
        if value.is_null(){return None;}
        unsafe{(CFGetTypeID(value)==CFBooleanGetTypeID()).then(||CFBooleanGetValue(value)!=0)}
    }
    pub fn asleep() -> bool {
        if unsafe{CGDisplayIsAsleep(CGMainDisplayID())!=0}{return true;}
        let session=Owned(unsafe{CGSessionCopyCurrentDictionary()});
        if session.0.is_null(){return false;}
        // Only inspect booleans; no user name, screen content, or permissions.
        // The optional lock flag can be absent on some OS versions.
        boolean(get(session.0,c"CGSSessionScreenIsLocked"))==Some(true)||
            // The SDK defines kCGSessionOnConsoleKey as a CFSTR macro, not an exported symbol.
            boolean(get(session.0,c"kCGSSessionOnConsoleKey"))==Some(false)
    }
    pub fn battery() -> (Option<u8>, bool) {
        let info = Owned(unsafe { IOPSCopyPowerSourcesInfo() });
        if info.0.is_null() {
            return (None, false);
        }
        let list = Owned(unsafe { IOPSCopyPowerSourcesList(info.0) });
        if list.0.is_null() {
            return (None, false);
        }
        for i in 0..unsafe { CFArrayGetCount(list.0) } {
            let d =
                unsafe { IOPSGetPowerSourceDescription(info.0, CFArrayGetValueAtIndex(list.0, i)) };
            if d.is_null() || !equals(get(d, c"Type"), c"InternalBattery") {
                continue;
            }
            let current = number(get(d, c"Current Capacity"));
            let max = number(get(d, c"Max Capacity"));
            let percent = current
                .zip(max)
                .filter(|&(n, m)| m > 0 && (0..=m).contains(&n))
                .map(|(n, m)| (i64::from(n) * 100 / i64::from(m)) as u8);
            return (
                percent,
                !equals(get(d, c"Power Source State"), c"Battery Power"),
            );
        }
        (None, false)
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use std::{
        ffi::c_void,
        sync::atomic::{AtomicBool, AtomicUsize, Ordering::Relaxed},
    };
    type Handle = *mut c_void;
    static SUSPENDED: AtomicBool = AtomicBool::new(false);
    static DISPLAY_OFF: AtomicBool = AtomicBool::new(false);
    static SESSION_LOCKED:AtomicBool=AtomicBool::new(false);
    static SESSION_REGISTERED:AtomicBool=AtomicBool::new(false);
    static NOTIFICATION: AtomicUsize = AtomicUsize::new(0);
    // GUID_SESSION_DISPLAY_STATUS, in native little-endian GUID layout.
    #[repr(align(4))]
    struct Guid([u8; 16]);
    static DISPLAY: Guid = Guid([
        0x0e, 0xc2, 0x84, 0x2b, 0x23, 0xad, 0xdf, 0x4d, 0x93, 0xdb, 0x05, 0xff, 0xbd, 0x7e, 0xfc,
        0xa5,
    ]);
    #[repr(C)]
    struct Power {
        ac: u8,
        flags: u8,
        percent: u8,
        saver: u8,
        remaining: u32,
        full: u32,
    }
    type Proc = unsafe extern "system" fn(Handle, u32, usize, isize, usize, usize) -> isize;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetSystemPowerStatus(out: *mut Power) -> i32;
    }
    #[link(name = "user32")]
    extern "system" {
        fn RegisterPowerSettingNotification(window: Handle, guid: *const u8, flags: u32) -> Handle;
        fn UnregisterPowerSettingNotification(handle: Handle) -> i32;
    }
    #[link(name="wtsapi32")]
    extern "system" {
        fn WTSRegisterSessionNotification(window:Handle,flags:u32)->i32;
        fn WTSUnRegisterSessionNotification(window:Handle)->i32;
    }
    #[link(name = "comctl32")]
    extern "system" {
        fn SetWindowSubclass(w: Handle, proc: Proc, id: usize, data: usize) -> i32;
        fn RemoveWindowSubclass(w: Handle, proc: Proc, id: usize) -> i32;
        fn DefSubclassProc(w: Handle, msg: u32, wp: usize, lp: isize) -> isize;
    }
    unsafe extern "system" fn callback(
        w: Handle,
        msg: u32,
        wp: usize,
        lp: isize,
        id: usize,
        _: usize,
    ) -> isize {
        if matches!(msg, 0x007e | 0x001a | 0x02e0) {
            super::display_changed();
        }
        if msg == 0x0218 {
            // WM_POWERBROADCAST
            match wp {
                4 => SUSPENDED.store(true, Relaxed), // PBT_APMSUSPEND
                7 | 18 => SUSPENDED.store(false, Relaxed),
                0x8013 if lp != 0 => {
                    let data = lp as *const u8;
                    let guid = std::ptr::read_unaligned(data.cast::<[u8; 16]>());
                    let len = std::ptr::read_unaligned(data.add(16).cast::<u32>());
                    if guid == DISPLAY.0 && len >= 4 {
                        DISPLAY_OFF.store(
                            std::ptr::read_unaligned(data.add(20).cast::<u32>()) == 0,
                            Relaxed,
                        );
                    }
                }
                _ => {}
            }
        } else if msg==0x02B1 {
            // WM_WTSSESSION_CHANGE: this window subscribes only to its own session.
            match wp{7=>SESSION_LOCKED.store(true,Relaxed),8=>SESSION_LOCKED.store(false,Relaxed),_=>{}}
        } else if msg == 0x0082 {
            // WM_NCDESTROY
            let handle = NOTIFICATION.swap(0, Relaxed) as Handle;
            if !handle.is_null() {
                UnregisterPowerSettingNotification(handle);
            }
            if SESSION_REGISTERED.swap(false,Relaxed){WTSUnRegisterSessionNotification(w);}
            SESSION_LOCKED.store(false,Relaxed);
            RemoveWindowSubclass(w, callback, id);
        }
        DefSubclassProc(w, msg, wp, lp)
    }
    pub fn subscribe(w: &tauri::WebviewWindow) {
        let Ok(hwnd) = w.hwnd() else {
            return;
        };
        unsafe {
            if SetWindowSubclass(hwnd.0, callback, 571, 0) != 0 {
                SESSION_REGISTERED.store(WTSRegisterSessionNotification(hwnd.0,0)!=0,Relaxed);
                NOTIFICATION.store(
                    RegisterPowerSettingNotification(hwnd.0, DISPLAY.0.as_ptr(), 0) as usize,
                    Relaxed,
                );
            }
        }
    }
    pub fn asleep() -> bool {
        SUSPENDED.load(Relaxed) || DISPLAY_OFF.load(Relaxed) || SESSION_LOCKED.load(Relaxed)
    }
    pub fn battery() -> (Option<u8>, bool) {
        let mut p = std::mem::MaybeUninit::<Power>::uninit();
        if unsafe { GetSystemPowerStatus(p.as_mut_ptr()) } == 0 {
            return (None, false);
        }
        let p = unsafe { p.assume_init() };
        (
            (p.flags & 128 == 0 && p.percent <= 100).then_some(p.percent),
            p.ac != 0,
        )
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
mod platform {
    pub fn subscribe(_: &tauri::WebviewWindow) {}
    pub fn asleep() -> bool {
        false
    }
    pub fn battery() -> (Option<u8>, bool) {
        (None, false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn steady_state_skips_monitor_reads_and_wake_or_native_change_triggers_them() {
        assert!(!monitor_due(2, 2, false, false));
        assert!(monitor_due(2, 3, false, false));
        assert!(monitor_due(2, 2, true, false));
        assert!(monitor_due(2, 2, false, true));
    }
    #[test]
    fn recovers_removed_secondary_without_moving_windows_that_fit() {
        let primary = (0, 30, 1800, 990);
        let second = (-1920, 0, 1920, 1080);
        let rect = (-500, 560, 110, 170);
        assert_eq!(target(rect, &[primary, second], Some(primary)), None);
        assert_eq!(
            target(rect, &[primary], Some(primary)),
            Some(PhysicalPosition::new(0, 560))
        );
        assert_eq!(target(rect, &[], None), None);
    }
    #[test]
    fn work_area_resize_clamps_to_its_current_monitor() {
        let main = (0, 50, 1600, 900);
        let side = (1600, 36, 800, 600);
        assert_eq!(
            target((2340, 590, 200, 160), &[main, side], Some(main)),
            Some(PhysicalPosition::new(2200, 476))
        );
        assert_eq!(
            target((1600, 36, 1000, 800), &[main, side], Some(main)),
            None
        );
    }
    #[test]
    fn saves_on_real_low_battery_not_desktops_and_recovers_with_hysteresis() {
        assert!(!low_battery(None, false, false));
        assert!(low_battery(Some(20), false, false));
        assert!(low_battery(Some(23), false, true));
        assert!(!low_battery(Some(24), false, true));
        assert!(!low_battery(Some(1), true, true));
    }
}
