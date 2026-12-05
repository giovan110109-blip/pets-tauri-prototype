use std::{sync::atomic::{AtomicU64, Ordering}, thread, time::{Duration, Instant}};
use tauri::{Emitter, WebviewWindow};

const SAMPLE: Duration = Duration::from_millis(28);
const COAST: Duration = Duration::from_millis(150);
const EVENT: &str = "prototype-drag-motion";
static RUN: AtomicU64 = AtomicU64::new(0);

fn direction(dx: f64, threshold: f64) -> Option<&'static str> {
    if !dx.is_finite() || dx.abs() < threshold { return None; }
    Some(if dx > 0. { "runRight" } else { "runLeft" })
}

struct Meter {
    x: f64,
    motion: Option<&'static str>,
    last_move: Instant,
}
impl Meter {
    fn update(&mut self, now: Instant, x: f64) -> Option<Option<&'static str>> {
        let old = self.motion;
        if let Some(next) = direction(x - self.x, 1.5) {
            self.x = x;
            self.last_move = now;
            self.motion = Some(next);
        } else if now.saturating_duration_since(self.last_move) >= COAST {
            self.motion = None;
        }
        (old != self.motion).then_some(self.motion)
    }
}

pub fn stop(window: &WebviewWindow, run: u64) {
    if RUN.compare_exchange(run, run.wrapping_add(1), Ordering::AcqRel, Ordering::Acquire).is_ok() {
        let _ = window.emit(EVENT, Option::<&str>::None);
    }
}

pub fn track(window: WebviewWindow, initial_dx: f64) -> u64 {
    let run = RUN.fetch_add(1, Ordering::AcqRel).wrapping_add(1);
    thread::spawn(move || {
        let Some(x) = pointer::held_x() else { stop(&window, run); return };
        let mut meter = Meter { x, motion: direction(initial_dx, 4.), last_move: Instant::now() };
        if RUN.load(Ordering::Acquire) != run { return; }
        if window.emit(EVENT, meter.motion.unwrap_or("idle")).is_err() { stop(&window, run); return; }
        while RUN.load(Ordering::Acquire) == run {
            thread::sleep(SAMPLE);
            let Some(x) = pointer::held_x() else { break };
            if RUN.load(Ordering::Acquire) != run { return; }
            if let Some(next) = meter.update(Instant::now(), x) {
                if window.emit(EVENT, next.unwrap_or("idle")).is_err() { break; }
            }
        }
        stop(&window, run);
    });
    run
}

#[cfg(target_os = "macos")]
mod pointer {
    use std::ffi::c_void;
    #[repr(C)]
    struct Point { x: f64, y: f64 }
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventSourceButtonState(state: i32, button: u32) -> bool;
        fn CGEventCreate(source: *const c_void) -> *const c_void;
        fn CGEventGetLocation(event: *const c_void) -> Point;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" { fn CFRelease(value: *const c_void); }

    pub fn held_x() -> Option<f64> {
        unsafe {
            if !CGEventSourceButtonState(0, 0) { return None; }
            let event = CGEventCreate(std::ptr::null());
            if event.is_null() { return None; }
            let p = CGEventGetLocation(event);
            CFRelease(event);
            Some(p.x)
        }
    }
}

#[cfg(target_os = "windows")]
mod pointer {
    #[repr(C)]
    struct Point { x: i32, y: i32 }
    #[link(name = "user32")]
    extern "system" {
        fn GetCursorPos(point: *mut Point) -> i32;
        fn GetAsyncKeyState(key: i32) -> i16;
        fn GetSystemMetrics(index: i32) -> i32;
    }
    pub fn held_x() -> Option<f64> {
        unsafe {
            // VK_LBUTTON/RBUTTON report physical buttons, so honor a swapped primary button.
            let primary = if GetSystemMetrics(23) != 0 { 2 } else { 1 };
            if GetAsyncKeyState(primary) >= 0 { return None; }
            let mut point = Point { x: 0, y: 0 };
            (GetCursorPos(&mut point) != 0).then_some(f64::from(point.x))
        }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
mod pointer {
    pub fn held_x() -> Option<f64> { None }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn tracks_right_left_and_pauses_on_still_or_vertical_motion() {
        let t = Instant::now();
        let mut meter = Meter { x: 10., motion: None, last_move: t };
        assert_eq!(meter.update(t + SAMPLE, 16.), Some(Some("runRight")));
        assert_eq!(meter.update(t + SAMPLE * 2, 21.), None);
        assert_eq!(meter.update(t + SAMPLE * 3, 16.), Some(Some("runLeft")));
        assert_eq!(meter.update(t + SAMPLE * 4, 16.), None);
        assert_eq!(meter.update(t + SAMPLE * 3 + COAST, 16.), Some(None));
        assert_eq!(meter.update(t + SAMPLE * 4 + COAST, 11.), Some(Some("runLeft")));
        assert_eq!(direction(f64::NAN, 4.), None);
        assert_eq!(direction(1., 4.), None);
    }
}
