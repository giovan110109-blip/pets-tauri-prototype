// The visualizer runs only after macOS has authorized input monitoring. Its listen-only tap
// returns the original event unchanged; it emits only a static keycap label to the pet.
use std::{
    ffi::c_void,
    ptr::null_mut,
    sync::atomic::{AtomicBool, Ordering},
    thread,
};
use tauri::{Emitter, EventTarget, Manager, WebviewWindow};

type Ref = *mut c_void;
type Callback = extern "C" fn(Ref, u32, Ref, Ref) -> Ref;
const KEY_DOWN: u32 = 10;
const AUTOREPEAT: u32 = 8;
const FLAGS_CHANGED: u32 = 12;
const KEYCODE: u32 = 9;
const PET: &str = "pet";
static ENABLED: AtomicBool = AtomicBool::new(false);
static RUNNING: AtomicBool = AtomicBool::new(false);

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGPreflightListenEventAccess() -> bool;
    fn CGRequestListenEventAccess() -> bool;
    fn CGEventTapCreate(
        location: u32,
        placement: u32,
        options: u32,
        mask: u64,
        callback: Callback,
        context: Ref,
    ) -> Ref;
    fn CGEventTapEnable(tap: Ref, enable: bool);
    fn CGEventTapIsEnabled(tap: Ref) -> bool;
    fn CGEventGetFlags(event: Ref) -> u64;
    fn CGEventGetIntegerValueField(event: Ref, field: u32) -> i64;

}
#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    static kCFRunLoopDefaultMode: Ref;
    fn CFRunLoopGetCurrent() -> Ref;
    fn CFMachPortCreateRunLoopSource(allocator: Ref, port: Ref, order: isize) -> Ref;
    fn CFMachPortInvalidate(port: Ref);
    fn CFRunLoopAddSource(run_loop: Ref, source: Ref, mode: Ref);
    fn CFRunLoopRemoveSource(run_loop: Ref, source: Ref, mode: Ref);
    fn CFRunLoopRunInMode(mode: Ref, seconds: f64, return_after_source: u8) -> i32;
    fn CFRelease(object: *const c_void);
}
#[link(name = "Carbon", kind = "framework")]
extern "C" {
    fn IsSecureEventInputEnabled() -> u8;
}

pub fn enabled() -> bool {
    ENABLED.load(Ordering::Acquire)
}

pub fn stop(window: &WebviewWindow) {
    ENABLED.store(false, Ordering::Release);
    clear(window);
}

pub fn permission_allowed() -> bool { unsafe { CGPreflightListenEventAccess() } }

pub fn request_permission() -> bool {
    unsafe { CGPreflightListenEventAccess() || CGRequestListenEventAccess() }
}

pub fn start_if_allowed(window: WebviewWindow) -> Result<bool, &'static str> {
    if enabled() {
        return Ok(true);
    }
    // Startup only checks permission. Only an explicit menu click can request it.
    if !unsafe { CGPreflightListenEventAccess() } {
        return Ok(false);
    }
    if RUNNING.swap(true, Ordering::AcqRel) {
        return Err("落砖监听正在关闭，请稍后再开启。");
    }
    ENABLED.store(true, Ordering::Release);
    thread::spawn(move || {
        let result = run(&window);
        ENABLED.store(false, Ordering::Release);
        RUNNING.store(false, Ordering::Release);
        clear(&window);
        let app = window.app_handle().clone();
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            crate::desktop_menu::refresh(&handle);
            if let Err(message) = result {
                crate::mcp_import::toast(&handle, message, "warning");
            }
        });
    });
    Ok(true)
}

fn clear(window: &WebviewWindow) {
    let _ = window.emit_to(
        EventTarget::webview_window(PET),
        "prototype-keycaps-clear",
        (),
    );
}

fn safe() -> bool {
    enabled()
        && crate::typing_activity::keycaps_active()
        && unsafe { IsSecureEventInputEnabled() == 0 }
}

// Fixed physical key labels; never read the text an application receives.
fn physical_label(code: i64) -> Option<&'static str> {
    Some(match code {
        0x00 => "A",
        0x01 => "S",
        0x02 => "D",
        0x03 => "F",
        0x04 => "H",
        0x05 => "G",
        0x06 => "Z",
        0x07 => "X",
        0x08 => "C",
        0x09 => "V",
        0x0B => "B",
        0x0C => "Q",
        0x0D => "W",
        0x0E => "E",
        0x0F => "R",
        0x10 => "Y",
        0x11 => "T",
        0x12 | 0x53 => "1",
        0x13 | 0x54 => "2",
        0x14 | 0x55 => "3",
        0x15 | 0x56 => "4",
        0x16 | 0x58 => "6",
        0x17 | 0x57 => "5",
        0x18 | 0x51 => "=",
        0x19 | 0x5C => "9",
        0x1A | 0x59 => "7",
        0x1B | 0x4E => "-",
        0x1C | 0x5B => "8",
        0x1D | 0x52 => "0",
        0x1E => "]",
        0x1F => "O",
        0x20 => "U",
        0x21 => "[",
        0x22 => "I",
        0x23 => "P",
        0x25 => "L",
        0x26 => "J",
        0x27 => "'",
        0x28 => "K",
        0x29 => ";",
        0x2A => "\\",
        0x2B | 0x5F => ",",
        0x2C | 0x4B => "/",
        0x2D => "N",
        0x2E => "M",
        0x2F | 0x41 => ".",
        0x32 => "`",
        0x43 => "*",
        0x45 => "+",
        0x47 => "Clr",
        0x4C | 0x24 => "↵",
        0x30 => "⇥",
        0x31 => "␣",
        0x33 => "⌫",
        0x35 => "Esc",
        0x40 => "F17",
        0x48 => "Vol+",
        0x49 => "Vol−",
        0x4A => "Mute",
        0x4F => "F18",
        0x50 => "F19",
        0x5A => "F20",
        0x60 => "F5",
        0x61 => "F6",
        0x62 => "F7",
        0x63 => "F3",
        0x64 => "F8",
        0x65 => "F9",
        0x67 => "F11",
        0x69 => "F13",
        0x6A => "F16",
        0x6B => "F14",
        0x6D => "F10",
        0x6E => "Menu",
        0x6F => "F12",
        0x71 => "F15",
        0x72 => "Help",
        0x73 => "Home",
        0x74 => "PgUp",
        0x75 => "⌦",
        0x76 => "F4",
        0x77 => "End",
        0x78 => "F2",
        0x79 => "PgDn",
        0x7A => "F1",
        0x7B => "←",
        0x7C => "→",
        0x7D => "↓",
        0x7E => "↑",
        0x0A => "§",
        0x5D => "¥",
        0x5E => "_",
        0x66 => "英数",
        0x68 => "かな",
        _ => return None,
    })
}

fn modifier_label(code: i64, flags: u64) -> Option<&'static str> {
    let (label, side, both, group) = match code {
        0x37 => ("Cmd", 0x08, 0x18, 1 << 20),
        0x36 => ("Cmd", 0x10, 0x18, 1 << 20),
        0x38 => ("Shift", 0x02, 0x06, 1 << 17),
        0x3c => ("Shift", 0x04, 0x06, 1 << 17),
        0x3a => ("Alt", 0x20, 0x60, 1 << 19),
        0x3d => ("Alt", 0x40, 0x60, 1 << 19),
        0x3b => ("Ctrl", 0x01, 0x2001, 1 << 18),
        0x3e => ("Ctrl", 0x2000, 0x2001, 1 << 18),
        0x39 => return Some("Caps"), // macOS sends a change on each toggle.
        0x3f => ("Fn", 0, 0, 1 << 23),
        _ => return None,
    };
    (flags & side != 0 || (flags & both == 0 && flags & group != 0)).then_some(label)
}

fn keycap(kind: u32, code: i64, flags: u64, repeat: bool) -> Option<&'static str> {
    match kind {
        KEY_DOWN if !repeat => physical_label(code),
        FLAGS_CHANGED => modifier_label(code, flags),
        _ => None,
    }
}

extern "C" fn on_event(_: Ref, kind: u32, event: Ref, info: Ref) -> Ref {
    if !matches!(kind, KEY_DOWN | FLAGS_CHANGED) || event.is_null() || info.is_null() || !safe() {
        return event;
    }
    let window = unsafe { &*info.cast::<WebviewWindow>() };
    let code = unsafe { CGEventGetIntegerValueField(event, KEYCODE) };
    let flags = unsafe { CGEventGetFlags(event) };
    let repeat = kind == KEY_DOWN && unsafe { CGEventGetIntegerValueField(event, AUTOREPEAT) != 0 };
    if let Some(label) = keycap(kind, code, flags, repeat) {
        let _ = window.emit_to(EventTarget::webview_window(PET), "prototype-keycap", label);
    }
    event
}

fn run(window: &WebviewWindow) -> Result<(), &'static str> {
    unsafe {
        // Session tap, tail append, listen-only.
        let tap = CGEventTapCreate(
            1,
            1,
            1,
            (1 << KEY_DOWN) | (1 << FLAGS_CHANGED),
            on_event,
            (window as *const WebviewWindow).cast_mut().cast(),
        );
        if tap.is_null() {
            return Err("无法读取按键。请检查桌宠的输入监控权限。");
        }
        let source = CFMachPortCreateRunLoopSource(null_mut(), tap, 0);
        if source.is_null() {
            CFMachPortInvalidate(tap);
            CFRelease(tap);
            return Err("无法启动跨应用按键落砖。");
        }
        let run_loop = CFRunLoopGetCurrent();
        let mode = kCFRunLoopDefaultMode;
        CFRunLoopAddSource(run_loop, source, mode);
        let mut listening = false;
        while enabled() {
            if !CGPreflightListenEventAccess() {
                break;
            }
            let allowed = safe();
            if allowed != listening {
                listening = allowed;
                CGEventTapEnable(tap, listening);
                if !listening {
                    clear(window);
                }
            }
            if listening && !CGEventTapIsEnabled(tap) {
                CGEventTapEnable(tap, true);
            }
            if CFRunLoopRunInMode(mode, 0.12, 0) == 1 {
                // A removed source would otherwise cause a tight loop.
                break;
            }
        }
        CFMachPortInvalidate(tap);
        CFRunLoopRemoveSource(run_loop, source, mode);
        CFRelease(source);
        CFRelease(tap);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mac_keycaps_cover_printable_navigation_numpad_and_function_keys() {
        for (code, label) in [
            (0x00, "A"),
            (0x12, "1"),
            (0x2c, "/"),
            (0x31, "␣"),
            (0x53, "1"),
            (0x4c, "↵"),
            (0x7b, "←"),
            (0x7a, "F1"),
            (0x5a, "F20"),
        ] {
            assert_eq!(keycap(KEY_DOWN, code, 0, false), Some(label));
        }
        assert_eq!(keycap(KEY_DOWN, 0x00, 1 << 18, false), Some("A"));
        assert_eq!(keycap(KEY_DOWN, 0x00, 0, true), None);
        assert_eq!(keycap(KEY_DOWN, 0xffff, 0, false), None);
    }
    #[test]
    fn mac_keycaps_only_show_modifier_presses_not_releases() {
        assert_eq!(keycap(FLAGS_CHANGED, 0x3b, 0x40001, false), Some("Ctrl"));
        assert_eq!(keycap(FLAGS_CHANGED, 0x3b, 0x42000, false), None);
        assert_eq!(keycap(FLAGS_CHANGED, 0x3e, 0x42000, false), Some("Ctrl"));
        assert_eq!(keycap(FLAGS_CHANGED, 0x3e, 0, false), None);
        assert_eq!(keycap(FLAGS_CHANGED, 0x3f, 1 << 23, false), Some("Fn"));
        assert_eq!(keycap(FLAGS_CHANGED, 0x39, 0, false), Some("Caps"));
    }
}
