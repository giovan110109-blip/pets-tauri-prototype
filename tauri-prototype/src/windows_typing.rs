// Count keyboard make events only. Never forward key identity, device ID or timestamp.
use crate::typing_activity::{self, TypingActivity};
use std::{
    ffi::c_void,
    mem::{size_of, MaybeUninit},
    ptr::null_mut,
    thread,
    time::{Duration, Instant},
};
use tauri::{Emitter, Manager, Runtime, WebviewWindow};

type Hwnd = *mut c_void;
const WM_INPUT: u32 = 0xff;
const PM_REMOVE: u32 = 1;
const RIDEV_REMOVE: u32 = 1;
const RIDEV_INPUTSINK: u32 = 0x100;
const RID_INPUT: u32 = 0x1000_0003;
const RIM_TYPEKEYBOARD: u32 = 1;
const RI_KEY_BREAK: u16 = 1;

#[repr(C)]
struct Device {
    usage_page: u16,
    usage: u16,
    flags: u32,
    target: Hwnd,
}

#[repr(C)]
struct Message {
    window: Hwnd,
    message: u32,
    wparam: usize,
    lparam: isize,
    time: u32,
    x: i32,
    y: i32,
    private: u32,
}

#[repr(C)]
struct Header {
    kind: u32,
    size: u32,
    device: *mut c_void,
    wparam: usize,
}

#[repr(C)]
struct Packet {
    header: Header,
    keyboard: [u32; 4],
}

#[link(name = "user32")]
extern "system" {
    fn CreateWindowExW(
        ex: u32,
        class: *const u16,
        name: *const u16,
        style: u32,
        x: i32,
        y: i32,
        width: i32,
        height: i32,
        parent: Hwnd,
        menu: Hwnd,
        instance: Hwnd,
        param: *const c_void,
    ) -> Hwnd;
    fn DestroyWindow(hwnd: Hwnd) -> i32;
    fn PeekMessageW(msg: *mut Message, hwnd: Hwnd, min: u32, max: u32, remove: u32) -> i32;
    fn DefWindowProcW(hwnd: Hwnd, msg: u32, wparam: usize, lparam: isize) -> isize;
    fn RegisterRawInputDevices(device: *const Device, count: u32, size: u32) -> i32;
    fn GetRawInputData(
        input: *mut c_void,
        command: u32,
        data: *mut c_void,
        size: *mut u32,
        header_size: u32,
    ) -> u32;
}

struct InputWindow(Hwnd);
impl InputWindow {
    fn open() -> Option<Self> {
        let class = [83u16, 84, 65, 84, 73, 67, 0]; // Win32 STATIC
                                                    // HWND_MESSAGE is -3. No visible window, focus, or keyboard interception.
        let hwnd = unsafe {
            CreateWindowExW(
                0,
                class.as_ptr(),
                std::ptr::null(),
                0,
                0,
                0,
                0,
                0,
                -3isize as Hwnd,
                null_mut(),
                null_mut(),
                std::ptr::null(),
            )
        };
        if hwnd.is_null() {
            return None;
        }
        let device = Device {
            usage_page: 1,
            usage: 6,
            flags: RIDEV_INPUTSINK,
            target: hwnd,
        };
        if unsafe { RegisterRawInputDevices(&device, 1, size_of::<Device>() as u32) } == 0 {
            unsafe { DestroyWindow(hwnd) };
            return None;
        }
        Some(Self(hwnd))
    }

    fn drain(&self) -> usize {
        let mut count = 0;
        // Bound per-poll work so busy input does not monopolize the thread.
        for _ in 0..256 {
            let mut message = MaybeUninit::<Message>::zeroed();
            if unsafe { PeekMessageW(message.as_mut_ptr(), self.0, WM_INPUT, WM_INPUT, PM_REMOVE) }
                == 0
            {
                break;
            }
            let msg = unsafe { message.assume_init() };
            if msg.message != WM_INPUT {
                break;
            }
            let mut packet = MaybeUninit::<Packet>::zeroed();
            let header_size = size_of::<Header>() as u32;
            let mut length = size_of::<Packet>() as u32;
            let got = unsafe {
                GetRawInputData(
                    msg.lparam as *mut c_void,
                    RID_INPUT,
                    packet.as_mut_ptr().cast(),
                    &mut length,
                    header_size,
                )
            };
            if got == size_of::<Packet>() as u32 {
                // Read only the device class and make/break flag; never read the virtual key.
                let raw = packet.as_ptr().cast::<u8>();
                let kind = unsafe { raw.cast::<u32>().read() };
                let flags = unsafe { raw.add(header_size as usize + 2).cast::<u16>().read() };
                if kind == RIM_TYPEKEYBOARD && flags & RI_KEY_BREAK == 0 {
                    count += 1;
                }
            }
            if msg.wparam & 0xff == 0 {
                unsafe { DefWindowProcW(self.0, msg.message, msg.wparam, msg.lparam) };
            }
        }
        count
    }
}

impl Drop for InputWindow {
    fn drop(&mut self) {
        let device = Device {
            usage_page: 1,
            usage: 6,
            flags: RIDEV_REMOVE,
            target: null_mut(),
        };
        unsafe {
            RegisterRawInputDevices(&device, 1, size_of::<Device>() as u32);
            DestroyWindow(self.0);
        }
    }
}

pub fn start<R: Runtime>(window: WebviewWindow<R>) {
    thread::spawn(move || loop {
        let epoch = typing_activity::wait_active();
        let Some(input) = InputWindow::open() else {
            eprintln!("prototype: Unable to register keyboard activity");
            return;
        };
        let mut activity = TypingActivity::default();
        while typing_activity::current(epoch) {
            let count = input.drain();
            // One anonymous pulse per batch. Key identities never leave Raw Input.
            if count > 0
                && window.state::<crate::desktop_appearance::Appearance>().cross_app_keycaps()
                && window.emit_to(
                    tauri::EventTarget::webview_window("pet"), "prototype-typing-brick", ()
                ).is_err()
            {
                return;
            }
            if let Some(next) = activity.update(Instant::now(), true, count) {
                if window.emit("prototype-typing", next).is_err() {
                    return;
                }
            }
            typing_activity::wait_poll(epoch, Duration::from_millis(40));
        }
        drop(input);
        if window.emit("prototype-typing", false).is_err() {
            return;
        }
    });
}
