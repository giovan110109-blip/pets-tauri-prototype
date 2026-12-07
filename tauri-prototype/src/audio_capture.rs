//! Transient levels from the selected system output; never accesses microphone input.
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    thread,
    time::{Duration, Instant, SystemTime},
};

const POLL: Duration = Duration::from_millis(50);
const RECHECK: Duration = Duration::from_secs(1);

fn stopped(stop: &AtomicBool) -> bool {
    stop.load(Ordering::Acquire)
}

pub fn supported() -> bool {
    platform::supported()
}

/// Own platform handles on the caller's worker thread and release them before returning.
/// A `None` event means prior activity is invalid (output changed or the worker resumed).
pub fn run_with_reset(
    stop: Arc<AtomicBool>,
    mut on_sample: impl FnMut(Option<f32>),
) -> Result<(), String> {
    if stopped(&stop) {
        return Ok(());
    }
    platform::run(&stop, |level| {
        if !stopped(&stop) {
            on_sample(level.map(|value| {
                if value.is_finite() {
                    value.clamp(0.0, 1.0)
                } else {
                    0.0
                }
            }));
        }
    })
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn poll_gap(last: &mut SystemTime) -> bool {
    // Wall clock includes suspension on platforms whose monotonic clock does not.
    let now = SystemTime::now();
    let previous = std::mem::replace(last, now);
    now.duration_since(previous)
        .is_ok_and(|elapsed| elapsed > RECHECK)
}

#[cfg(any(target_os = "macos", test))]
fn transient_output_error(status: i32) -> bool {
    // The Bluetooth endpoint can become the default before HAL has finished
    // publishing its streams. These are transport errors, not permissions.
    [*b"stop", *b"!obj", *b"!dev", *b"!str", *b"nrdy"].map(i32::from_be_bytes).contains(&status)
}

#[cfg(target_os = "macos")]
mod platform {
    use super::*;
    use std::{ffi::c_void, ptr::NonNull};

    unsafe extern "C" {
        fn pets_system_audio_supported() -> i32;
        fn pets_system_audio_default_output() -> u32;
        fn pets_system_audio_output_muted(device: u32) -> i32;
        fn pets_system_audio_open(device: u32, error: *mut i32) -> *mut c_void;
        fn pets_system_audio_poll(capture: *mut c_void) -> f32;
        fn pets_system_audio_close(capture: *mut c_void);
    }

    pub(super) fn supported() -> bool {
        unsafe { pets_system_audio_supported() != 0 }
    }

    struct Capture(NonNull<c_void>);
    fn error_message(status: i32) -> String {
        format!("无法读取系统声音。请在系统设置的「隐私与安全性」中允许醒酒器桌宠录制系统音频，并确认输出设备可用。（{status}）")
    }
    impl Capture {
        fn open(device: u32) -> Result<Self, i32> {
            let mut status = 0;
            let handle = unsafe { pets_system_audio_open(device, &mut status) };
            NonNull::new(handle).map(Self).ok_or(status)
        }
    }
    impl Drop for Capture {
        fn drop(&mut self) {
            unsafe { pets_system_audio_close(self.0.as_ptr()) };
        }
    }

    pub(super) fn run(
        stop: &AtomicBool,
        mut sample: impl FnMut(Option<f32>),
    ) -> Result<(), String> {
        if !supported() {
            return Err("系统声音联动需要 macOS 14.2 或更新版本。".into());
        }
        let mut endpoint = unsafe { pets_system_audio_default_output() };
        let mut capture = None;
        let mut last_check = Instant::now();
        let mut last_poll = SystemTime::now();
        let mut next_attempt = last_check;
        let mut retries = 0u8;
        while !stopped(stop) {
            let now = Instant::now();
            let resumed = poll_gap(&mut last_poll);
            if resumed || now.duration_since(last_check) >= RECHECK {
                last_check = now;
                let current = unsafe { pets_system_audio_default_output() };
                if current != endpoint || resumed {
                    sample(None);
                    drop(capture.take());
                    endpoint = current;
                    retries = 0;
                    next_attempt = now;
                }
            }
            if capture.is_none() && endpoint != 0 && now >= next_attempt && !stopped(stop) {
                match Capture::open(endpoint) {
                    Ok(opened) => capture = Some(opened),
                    Err(status) if transient_output_error(status) => {
                        // Brief retry after reconnect, then wait for a different
                        // endpoint or wake. Don't spin or retry a permission denial.
                        retries = retries.saturating_add(1);
                        next_attempt = now + Duration::from_millis(700);
                        if retries >= 3 { next_attempt = now + Duration::from_secs(60); }
                    }
                    Err(status) => return Err(error_message(status)),
                }
            }
            sample(Some(capture.as_ref().map_or(0.0, |capture| unsafe {
                let peak = pets_system_audio_poll(capture.0.as_ptr());
                if pets_system_audio_output_muted(endpoint) != 0 {
                    0.0
                } else {
                    peak
                }
            })));
            thread::sleep(POLL);
        }
        Ok(())
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use super::*;
    use windows::{
        core::Error,
        Win32::{
            Media::Audio::{
                eConsole, eRender,
                Endpoints::{IAudioEndpointVolume, IAudioMeterInformation},
                IMMDevice, IMMDeviceEnumerator, MMDeviceEnumerator,
            },
            System::Com::{
                CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
                COINIT_MULTITHREADED,
            },
        },
    };

    pub(super) fn supported() -> bool {
        true
    }

    struct Com;
    impl Drop for Com {
        fn drop(&mut self) {
            unsafe { CoUninitialize() };
        }
    }

    type Output = (IAudioMeterInformation, Option<IAudioEndpointVolume>);
    fn default_device(enumerator: &IMMDeviceEnumerator) -> Result<(Vec<u16>, IMMDevice), Error> {
        // Query the render endpoint only. Endpoint metering does not copy PCM.
        unsafe {
            let device = enumerator.GetDefaultAudioEndpoint(eRender, eConsole)?;
            let raw = device.GetId()?;
            let id = raw.as_wide().to_vec();
            CoTaskMemFree(Some(raw.as_ptr().cast()));
            Ok((id, device))
        }
    }

    fn meter(device: &IMMDevice) -> Result<Output, Error> {
        unsafe {
            Ok((
                device.Activate(CLSCTX_ALL, None)?,
                device.Activate(CLSCTX_ALL, None).ok(),
            ))
        }
    }

    pub(super) fn run(
        stop: &AtomicBool,
        mut sample: impl FnMut(Option<f32>),
    ) -> Result<(), String> {
        unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok() }
            .map_err(|err| format!("无法初始化 Windows 音频输出检测：{err}"))?;
        let _com = Com;
        let enumerator: IMMDeviceEnumerator =
            unsafe { CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL) }
                .map_err(|err| format!("无法访问 Windows 音频输出设备：{err}"))?;
        let mut endpoint = None;
        let mut endpoint_id = None;
        let mut last_poll = SystemTime::now();
        let mut last_check = None::<Instant>;
        while !stopped(stop) {
            let now = Instant::now();
            let resumed = poll_gap(&mut last_poll);
            if resumed || last_check.is_none_or(|last| now.duration_since(last) >= RECHECK) {
                let device = default_device(&enumerator).ok();
                let id = device.as_ref().map(|(id, _)| id);
                let changed = endpoint_id.as_ref() != id;
                if resumed || (last_check.is_some() && changed) {
                    sample(None);
                }
                if resumed || changed || endpoint.is_none() {
                    endpoint = device.as_ref().and_then(|(_, device)| meter(device).ok());
                }
                endpoint_id = device.map(|(id, _)| id);
                last_check = Some(now);
            }
            let level = endpoint
                .as_ref()
                .and_then(|(meter, volume)| unsafe {
                    if volume.as_ref().is_some_and(|volume| {
                        volume.GetMute().is_ok_and(|muted| muted.as_bool())
                            || volume
                                .GetMasterVolumeLevelScalar()
                                .is_ok_and(|gain| gain == 0.0)
                    }) {
                        Some(0.0)
                    } else {
                        meter.GetPeakValue().ok()
                    }
                })
                .unwrap_or(0.0);
            sample(Some(level));
            thread::sleep(POLL);
        }
        Ok(())
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
mod platform {
    use super::*;
    pub(super) fn supported() -> bool {
        false
    }
    pub(super) fn run(_: &AtomicBool, _: impl FnMut(Option<f32>)) -> Result<(), String> {
        Err("当前系统不支持系统声音联动。".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pre_cancelled_worker_does_not_open_the_device() {
        assert!(run_with_reset(Arc::new(AtomicBool::new(true)), |_| {
            panic!("a cancelled worker must not emit levels")
        })
        .is_ok());
    }
    #[test]
    fn reconnect_only_retries_route_errors_not_permission_or_unknown_failures() {
        for code in [*b"stop", *b"!obj", *b"!dev", *b"!str", *b"nrdy"] {
            assert!(transient_output_error(i32::from_be_bytes(code)));
        }
        for code in [*b"!hog", *b"nope", *b"unop", *b"what"] {
            assert!(!transient_output_error(i32::from_be_bytes(code)));
        }
    }

}
