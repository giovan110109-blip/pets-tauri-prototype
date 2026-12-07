use std::{sync::atomic::{AtomicU64, Ordering}, thread, time::{Duration, Instant}};
use tauri::{Emitter, Manager, WebviewWindow};

const SAMPLE: Duration = Duration::from_millis(if cfg!(target_os = "macos") { 16 } else { 28 });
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

#[derive(Clone, Copy, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Motion {
    gesture_id: u32,
    action: Option<&'static str>,
}

fn current(run: u64) -> bool {
    RUN.load(Ordering::Acquire) == run
}

fn emit(window: &WebviewWindow, gesture_id: u32, action: Option<&'static str>) -> tauri::Result<()> {
    window.emit(EVENT, Motion { gesture_id, action })
}

fn stop(window: &WebviewWindow, run: u64, gesture_id: u32) {
    if RUN.compare_exchange(run, run.wrapping_add(1), Ordering::AcqRel, Ordering::Acquire).is_ok() {
        let _ = emit(window, gesture_id, None);
    }
}

fn track(
    window: WebviewWindow, initial: (f64, f64), gesture_id: u32,
    mut move_window: impl FnMut(u64, (f64, f64)) + Send + 'static,
) -> u64 {
    let run = RUN.fetch_add(1, Ordering::AcqRel).wrapping_add(1);
    thread::spawn(move || {
        let Some((x, _)) = pointer::held_position() else { stop(&window, run, gesture_id); return };
        let mut meter = Meter { x, motion: direction(initial.0, 2.), last_move: Instant::now() };
        if !current(run) { return; }
        if emit(&window, gesture_id, Some(meter.motion.unwrap_or("idle"))).is_err() {
            stop(&window, run, gesture_id);
            return;
        }
        while current(run) {
            thread::sleep(SAMPLE);
            let Some(point) = pointer::held_position() else { break };
            if !current(run) { return; }
            move_window(run, point);
            if let Some(next) = meter.update(Instant::now(), point.0) {
                if emit(&window, gesture_id, Some(next.unwrap_or("idle"))).is_err() { break; }
            }
        }
        stop(&window, run, gesture_id);
    });
    run
}

#[cfg(any(target_os = "macos", test))]
fn next_origin(origin: (f64, f64), anchor: (f64, f64), pointer: (f64, f64)) -> (f64, f64) {
    // Quartz y increases down; AppKit's screen origin increases up.
    (origin.0 + pointer.0 - anchor.0, origin.1 - (pointer.1 - anchor.1))
}

#[cfg(target_os = "macos")]
pub fn start(window: WebviewWindow, initial: (f64, f64), gesture_id: u32) -> tauri::Result<()> {
    use objc2_app_kit::NSWindow;
    use objc2_foundation::NSPoint;
    use std::sync::{atomic::AtomicBool, Arc};

    // The WebKit IPC can arrive after AppKit's mouse event. Move from the held
    // pointer instead of asking performWindowDragWithEvent to reuse a stale event.
    let handle = window.clone();
    window.run_on_main_thread(move || {
        let abort = || { let _ = emit(&handle, gesture_id, None); };
        let Some(point) = pointer::held_position() else { abort(); return };
        let Ok(raw) = handle.ns_window() else { abort(); return };
        let Some(native) = (unsafe { raw.cast::<NSWindow>().as_ref() }) else { abort(); return };
        if !native.isVisible() { abort(); return; }
        let frame = native.frame();
        let origin = (frame.origin.x, frame.origin.y);
        let anchor = (point.0 - initial.0, point.1 - initial.1);
        let first = next_origin(origin, anchor, point);
        crate::window_position::user_drag(handle.app_handle());
        native.setFrameOrigin(NSPoint::new(first.0, first.1));

        let mut last = point;
        let pending = Arc::new(AtomicBool::new(false));
        track(handle.clone(), initial, gesture_id, move |run, point| {
            if point == last || pending.swap(true, Ordering::AcqRel) { return; }
            let guard = pending.clone();
            let view = handle.clone();
            let target = next_origin(origin, anchor, point);
            let queued = handle.run_on_main_thread(move || {
                if current(run) {
                    if let Ok(raw) = view.ns_window() {
                        if let Some(native) = unsafe { raw.cast::<NSWindow>().as_ref() } {
                            if native.isVisible() {
                                native.setFrameOrigin(NSPoint::new(target.0, target.1));
                            }
                        }
                    }
                }
                guard.store(false, Ordering::Release);
            });
            if queued.is_ok() { last = point; } else { pending.store(false, Ordering::Release); }
        });
    })
}

#[cfg(not(target_os = "macos"))]
pub fn start(window: WebviewWindow, initial: (f64, f64), gesture_id: u32) -> tauri::Result<()> {
    crate::window_position::user_drag(window.app_handle());
    let run = track(window.clone(), initial, gesture_id, |_, _| {});
    window.start_dragging().map_err(|error| {
        stop(&window, run, gesture_id);
        error
    })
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

    pub fn held_position() -> Option<(f64, f64)> {
        unsafe {
            if !CGEventSourceButtonState(0, 0) { return None; }
            let event = CGEventCreate(std::ptr::null());
            if event.is_null() { return None; }
            let p = CGEventGetLocation(event);
            CFRelease(event);
            Some((p.x, p.y))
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
    pub fn held_position() -> Option<(f64, f64)> {
        unsafe {
            // VK_LBUTTON/RBUTTON report physical buttons, so honor a swapped primary button.
            let primary = if GetSystemMetrics(23) != 0 { 2 } else { 1 };
            if GetAsyncKeyState(primary) >= 0 { return None; }
            let mut point = Point { x: 0, y: 0 };
            (GetCursorPos(&mut point) != 0).then_some((f64::from(point.x), f64::from(point.y)))
        }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
mod pointer {
    pub fn held_position() -> Option<(f64, f64)> { None }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mac_window_offset_follows_pointer_without_flipping_displays_or_axes() {
        assert_eq!(next_origin((-210., 450.), (-155., 30.), (-150., 37.)), (-205., 443.));
        assert_eq!(next_origin((-210., 450.), (-155., 30.), (9., -2.)), (-46., 482.));
    }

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
