use std::{
    collections::VecDeque,
    sync::{atomic::{AtomicBool, Ordering}, Arc, Mutex},
    time::{Duration, Instant},
};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

pub(crate) const MOTION: &str = "enjoyMusic";
const START_LEVEL: f32 = 0.012;
const STOP_LEVEL: f32 = 0.006;
const START_AFTER: Duration = Duration::from_secs(1);
// Use a bounded window for rhythmic or packet-shaped dips. Sparse beeps
// cannot build up over a long session, and an individual sample is capped.
const START_WINDOW: Duration = Duration::from_millis(1400);
const START_SILENCE_RESET: Duration = Duration::from_millis(350);
const MAX_AUDIBLE_SAMPLE: Duration = Duration::from_millis(100);
const MIN_AUDIBLE_DURING_START: Duration = Duration::from_millis(650);
const STOP_AFTER: Duration = Duration::from_secs(2);
const MAX_SAMPLE_GAP: Duration = Duration::from_millis(600);

#[derive(Default)]
struct SoundGate {
    active: bool,
    audible: VecDeque<(Instant, Duration)>,
    quiet: Option<Instant>,
    last: Option<Instant>,
}

impl SoundGate {
    fn reset(&mut self) -> Option<bool> {
        let was_active = self.active;
        *self = Self::default();
        was_active.then_some(false)
    }

    fn update(&mut self, now: Instant, level: f32) -> Option<bool> {
        let before = self.active;
        let interval = self.last.replace(now).map_or(Duration::ZERO, |last| now.saturating_duration_since(last));
        if interval > MAX_SAMPLE_GAP {
            self.active = false;
            self.audible.clear();
            self.quiet = None;
        }
        let level = if level.is_finite() { level.clamp(0., 1.) } else { 0. };
        if self.active {
            if level > STOP_LEVEL { self.quiet = None; }
            else if now.saturating_duration_since(*self.quiet.get_or_insert(now)) >= STOP_AFTER {
                self.active = false;
                self.audible.clear();
                self.quiet = None;
            }
        } else {
            // A poll returns the peak since the last poll. Credit the sample's
            // own interval rather than requiring both adjacent polls to be loud.
            while self.audible.front().is_some_and(|(at, _)| now.saturating_duration_since(*at) >= START_WINDOW) {
                self.audible.pop_front();
            }
            if self.audible.back().is_some_and(|(last, _)| now.saturating_duration_since(*last) > START_SILENCE_RESET) {
                self.audible.clear();
            }
            if level >= START_LEVEL {
                self.audible.push_back((now, interval.min(MAX_AUDIBLE_SAMPLE)));
                let audible_time: Duration = self.audible.iter().map(|(at, width)| {
                    (*width).min(START_WINDOW.saturating_sub(now.saturating_duration_since(*at)))
                }).sum();
                if self.audible.front().is_some_and(|(first, _)| now.saturating_duration_since(*first) >= START_AFTER)
                    && audible_time >= MIN_AUDIBLE_DURING_START {
                    self.active = true;
                    self.audible.clear();
                    self.quiet = None;
                }
            }
        }
        (before != self.active).then_some(self.active)
    }
}

struct Job {
    stop: Arc<AtomicBool>,
}
#[derive(Clone,PartialEq,Eq)]
struct Selection {
    role:String,
    owner:String,
    action:String,
}
#[derive(Default)]
struct Control {
    selection: Option<Selection>,
    failed: Option<Selection>,
    running: Option<Job>,
    signal_revision: u64,
    playing: bool,
}
impl Control {
    fn desired(&self)->Option<&Selection>{
        self.selection.as_ref().filter(|value|self.failed.as_ref()!=Some(*value))
    }
}
#[derive(Default)]
pub(crate) struct MusicAudio {
    state: Mutex<Control>,
}

pub(crate) fn has_motion(visual: &Value) -> bool {
    let motion = &visual["motions"][MOTION];
    motion["sheet"].is_string() && motion["frames"].as_array().is_some_and(|frames| !frames.is_empty())
}
fn current_role(app: &AppHandle) -> String {
    let account = app.state::<crate::accounts::Accounts>().role_identity();
    app.state::<crate::roles::Roles>().active(account.as_ref().map(|(id, role)| (id.as_str(), role.as_deref())))
}
fn choice(app:&AppHandle, id:&str)->Option<Selection> {
    if !app.state::<crate::desktop_appearance::Appearance>().music_reaction(){return None;}
    let (owner,assigned)=app.state::<crate::accounts::Accounts>().role_identity()?;
    let roles=app.state::<crate::roles::Roles>();
    if roles.active(Some((&owner,assigned.as_deref())))!=id {return None;}
    let action=app.state::<crate::action_preferences::LocalPreferences>().music(&owner,id).ok()??;
    if action==MOTION {
        if !roles.visual(id).is_ok_and(|value|has_motion(&value)){return None;}
    } else if app.state::<crate::action_assets::Actions>().owned_row(&owner,id,&action).is_err() {
        return None;
    }
    Some(Selection{role:id.into(),owner,action})
}

pub(crate) fn refresh_choice(app:&AppHandle,role:&str) {
    if role==current_role(app) {
        clear_if_role_changed(app);
        if let Some(pet)=app.get_webview_window("pet") {
            let _=pet.emit("prototype-music-choice",role);
        }
    }
}

#[tauri::command]
pub fn active_music_action(window:WebviewWindow,role_id:String)->Option<Value> {
    if window.label()!="pet" {return None;}
    let app=window.app_handle();
    let selection=choice(app,&role_id)?;
    if selection.action==MOTION {return Some(json!({"roleId":role_id,"id":MOTION,"builtIn":true}));}
    crate::action_preferences::music_visual(app,&selection.owner,&role_id,&selection.action).ok()
}

fn capture_status(state:&Control)->&'static str {
    if state.selection.is_some()&&state.selection==state.failed{"failed"}else if state.playing{"active"}else if state.running.as_ref().is_some_and(|j|!j.stop.load(Ordering::Acquire)){"listening"}else{"idle"}
}
pub(crate) fn capture_observation(app:&AppHandle)->&'static str {
    if !crate::audio_capture::supported(){return "unsupported";}
    app.state::<MusicAudio>().state.lock().map(|s|capture_status(&s)).unwrap_or("unknown")
}
pub(crate) fn playing(app: &AppHandle) -> bool {
    app.state::<MusicAudio>().state.lock().map(|state|state.playing).unwrap_or(false)
}

fn signal(app: &AppHandle, state: &mut Control, role: &str, active: bool, immediate: bool) {
    state.playing = active;
    state.signal_revision += 1;
    if let Some(window) = app.get_webview_window("pet") {
        let _ = window.emit("prototype-music-audio", json!({
            "revision":state.signal_revision, "roleId":role, "active":active, "immediate":immediate
        }));
    }
}
fn invalidate(app: &AppHandle, state: &mut Control) {
    if let Some(job) = &state.running {
        job.stop.store(true, Ordering::Release);
    }
    if let Some(role) = state.selection.take() {
        signal(app, state, &role.role, false, true);
    }
}
fn reconcile(app: &AppHandle, state: &mut Control) {
    if state.running.is_some() || !crate::audio_capture::supported() { return; }
    let Some(selection) = state.desired().cloned() else { return };
    let stop = Arc::new(AtomicBool::new(false));
    state.running = Some(Job { stop: stop.clone() });
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut gate = SoundGate::default();
        let result = crate::audio_capture::run_with_reset(stop.clone(), |sample| {
            if stop.load(Ordering::Acquire) { return; }
            let change = match sample { Some(level) => gate.update(Instant::now(), level), None => gate.reset() };
            let Some(active) = change else { return };
            let store = handle.state::<MusicAudio>();
            let mut state = store.state.lock().unwrap();
            if state.selection.as_ref() == Some(&selection)
                && !stop.load(Ordering::Acquire)
                && state.running.as_ref().is_some_and(|job| Arc::ptr_eq(&job.stop, &stop)) {
                signal(&handle, &mut state, &selection.role, active, sample.is_none());
            }
        });
        let store = handle.state::<MusicAudio>();
        let mut state = store.state.lock().unwrap();
        if !state.running.as_ref().is_some_and(|job| Arc::ptr_eq(&job.stop, &stop)) { return; }
        state.running = None;
        if stop.load(Ordering::Acquire) {
            reconcile(&handle, &mut state);
            return;
        }
        // If capture failed, do not repeatedly restart or re-request permission.
        state.failed = Some(selection.clone());
        signal(&handle, &mut state, &selection.role, false, true);
        drop(state);
        let message = result.err().unwrap_or_else(|| "系统声音检测已停止，可重新勾选「听音乐时使用」重试。".into());
        crate::mcp_import::toast(&handle, &message, "warning");
    });
}
pub(crate) fn clear_if_role_changed(app: &AppHandle) {
    let configured=choice(app,&current_role(app));
    let store = app.state::<MusicAudio>();
    let mut state = store.state.lock().unwrap();
    if state.selection.is_some() && state.selection!=configured {
        invalidate(app, &mut state);
    }
    if state.failed!=configured {state.failed=None;}
}
pub(crate) fn on_hide(app: &AppHandle) {
    let store = app.state::<MusicAudio>();
    let mut state = store.state.lock().unwrap();
    invalidate(app, &mut state);
}
#[tauri::command]
pub async fn music_role_ready(window: WebviewWindow, role_id: Option<String>, action_id:Option<String>) {
    if window.label() != "pet" { return; }
    let app = window.app_handle();
    let selected = if window.is_visible().unwrap_or(false) {
        role_id.as_deref().and_then(|id|choice(app,id))
            .filter(|value|Some(value.action.as_str())==action_id.as_deref())
    } else {None};
    let store = app.state::<MusicAudio>();
    let mut state = store.state.lock().unwrap();
    if state.selection != selected {
        invalidate(app, &mut state);
        state.selection = selected;
    }
    reconcile(app, &mut state);
}

#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn settings_hub_audio_shows_observed_status_without_claiming_os_permission(){
        let mut s=Control::default();assert_eq!(capture_status(&s),"idle");
        let choice=Selection{role:"r".into(),owner:"o".into(),action:MOTION.into()};s.selection=Some(choice.clone());
        s.running=Some(Job{stop:Arc::new(AtomicBool::new(false))});assert_eq!(capture_status(&s),"listening");
        s.playing=true;assert_eq!(capture_status(&s),"active");s.failed=Some(choice);assert_eq!(capture_status(&s),"failed");
    }
    #[test]
    fn a_short_sound_does_not_trigger_and_brief_quiet_does_not_end_the_motion(){
        let mut g=SoundGate::default();
        let start=Instant::now();
        let mut sample=|ms,level|g.update(start+Duration::from_millis(ms),level);
        assert_eq!(sample(0,0.02),None);
        assert_eq!(sample(250,0.00),None);
        for ms in (400..1400).step_by(100){assert_eq!(sample(ms,0.02),None);}
        assert_eq!(sample(1400,0.02),Some(true));
        assert_eq!(sample(1500,0.),None);
        assert_eq!(sample(1600,0.009),None);
        for ms in (1700..3700).step_by(100){assert_eq!(sample(ms,0.),None);}
        assert_eq!(sample(3700,0.),Some(false));
    }
    #[test]
    fn rhythmic_dips_are_music_but_spaced_short_sounds_do_not_start_a_loop(){
        let mut track=SoundGate::default();
        let start=Instant::now();
        let mut started=false;
        for ms in (0..=1500).step_by(50) {
            let peak=if ms%500==350 || ms%500==400 {0.002}else{0.030};
            started|=track.update(start+Duration::from_millis(ms),peak)==Some(true);
        }
        assert!(started);

        let mut short=SoundGate::default();
        for ms in (0..=2200).step_by(50) {
            let peak=if ms%150==0 {0.030}else{0.002};
            assert_eq!(short.update(start+Duration::from_millis(ms),peak),None);
        }
    }
    #[test]
    fn bluetooth_like_peaks_survive_two_250ms_dips_without_accepting_silence(){
        let start=Instant::now();
        let mut gate=SoundGate::default();
        let mut started=false;
        for index in 0..45 {
            // Match the measured ratio (35/45), not any recording. Two short
            // dips would reset the previous continuous-start rule.
            let level=if (8..13).contains(&index)||(23..28).contains(&index){0.002}else{0.030};
            started|=gate.update(start+Duration::from_millis(index*50),level)==Some(true);
            if index<20 { assert!(!started); }
        }
        assert!(started);
        assert!(gate.active);
    }
    #[test]
    fn old_bursts_expire_and_slow_polls_cannot_fake_sustained_audio(){
        let mut gate=SoundGate::default();
        let start=Instant::now();
        for index in 0..240 {
            let level=if index%45<8{0.05}else{0.0};
            assert_eq!(gate.update(start+Duration::from_millis(index*50),level),None);
        }
        gate.reset();
        for index in 0..24 {
            assert_eq!(gate.update(start+Duration::from_millis(index*500),0.07),None);
        }
    }
    #[test]
    fn no_stale_playing_state_after_a_capture_gap(){
        let mut g=SoundGate::default();
        let start=Instant::now();
        for ms in (0..=1000).step_by(100){g.update(start+Duration::from_millis(ms),0.1);}
        assert_eq!(g.update(start+Duration::from_secs(3),0.1),Some(false));
        for ms in (3100..=4100).step_by(100){g.update(start+Duration::from_millis(ms),0.1);}
        assert_eq!(g.reset(),Some(false));
        assert_eq!(g.reset(),None);
    }
    #[test]
    fn only_roles_with_an_explicit_motion_are_eligible(){
        assert!(!has_motion(&json!({"motions":{"idle":{}}})));
        assert!(!has_motion(&json!({"motions":{"enjoyMusic":{"sheet":"music.webp","frames":[]}}})));
        assert!(has_motion(&json!({"motions":{"enjoyMusic":{"sheet":"music.webp","frames":[0,1]}}})));
        assert!(has_motion(&crate::roles::builtin("jingjing").unwrap()));
        assert!(!has_motion(&crate::roles::builtin("xingjiuqi").unwrap()));
    }
    #[test]
    fn capture_is_off_without_explicit_selection_and_does_not_restart_after_denial(){
        let mut state=Control::default();
        assert!(state.desired().is_none());
        let selection=Selection{role:"jingjing".into(),owner:"a".repeat(24),action:MOTION.into()};
        state.selection=Some(selection.clone());
        assert!(state.desired().is_some());
        state.failed=Some(selection);
        assert!(state.desired().is_none());
        state.selection=None;
        assert!(state.desired().is_none());
    }
}
