use std::{
    collections::VecDeque,
    time::{Duration, Instant},
};

#[derive(Default)]
pub struct TypingActivity {
    presses: VecDeque<Instant>,
    last: Option<Instant>,
    active: bool,
}

impl TypingActivity {
    pub fn update(&mut self, now: Instant, enabled: bool, count: usize) -> Option<bool> {
        if !enabled {
            self.presses.clear();
            self.last = None;
        } else if count > 0 {
            self.last = Some(now);
            if !self.active {
                self.presses
                    .retain(|t| now.duration_since(*t) <= Duration::from_secs(1));
                for _ in 0..count.min(3) {
                    if self.presses.len() == 3 {
                        self.presses.pop_front();
                    }
                    self.presses.push_back(now);
                }
            }
        }
        let next = self
            .last
            .is_some_and(|t| now.duration_since(t) < Duration::from_secs(2))
            && (self.active || self.presses.len() >= 3);
        if next == self.active {
            return None;
        }
        self.active = next;
        self.presses.clear();
        Some(next)
    }
}

// When hidden or asleep, park the worker with no timed wakeups.
#[derive(Clone, Copy, Debug)]
struct Gate {
    visible: bool,
    awake: bool,
    epoch: u64,
}
impl Gate {
    fn active(self) -> bool {
        self.visible && self.awake
    }
    fn change(&mut self, visible: Option<bool>, awake: Option<bool>) -> bool {
        let before = self.active();
        if let Some(value) = visible {
            self.visible = value;
        }
        if let Some(value) = awake {
            self.awake = value;
        }
        if before == self.active() {
            return false;
        }
        self.epoch = self.epoch.wrapping_add(1);
        true
    }
}
static GATE: std::sync::Mutex<Gate> = std::sync::Mutex::new(Gate {
    visible: true,
    awake: true,
    epoch: 0,
});
static SIGNAL: std::sync::Condvar = std::sync::Condvar::new();
fn change(visible: Option<bool>, awake: Option<bool>) {
    if GATE.lock().unwrap().change(visible, awake) {
        SIGNAL.notify_one();
    }
}
pub fn visible(value: bool) {
    change(Some(value), None);
}
pub fn awake(value: bool) {
    change(None, Some(value));
}
#[cfg(target_os = "macos")]
static KEYCAPS_LOW_POWER: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
#[cfg(target_os = "macos")]
pub fn keycaps_low_power(value: bool) {
    KEYCAPS_LOW_POWER.store(value, std::sync::atomic::Ordering::Relaxed);
}
#[cfg(target_os = "macos")]
pub fn keycaps_active() -> bool {
    !KEYCAPS_LOW_POWER.load(std::sync::atomic::Ordering::Relaxed) && GATE.lock().unwrap().active()
}
pub fn wait_active() -> u64 {
    SIGNAL
        .wait_while(GATE.lock().unwrap(), |gate| !gate.active())
        .unwrap()
        .epoch
}
pub fn current(epoch: u64) -> bool {
    let gate = GATE.lock().unwrap();
    gate.active() && gate.epoch == epoch
}
pub fn wait_poll(epoch: u64, delay: Duration) {
    let _ = SIGNAL.wait_timeout_while(GATE.lock().unwrap(), delay, |gate| {
        gate.active() && gate.epoch == epoch
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gate_requires_both_signals_and_invalidates_a_stale_poll() {
        let mut gate = Gate {
            visible: true,
            awake: true,
            epoch: 0,
        };
        assert!(gate.change(None, Some(false)));
        assert!(!gate.change(Some(false), None));
        assert!(!gate.change(None, Some(true)));
        assert!(gate.change(Some(true), None));
        assert!(gate.active());
        assert_eq!(gate.epoch, 2);
    }
    #[test]
    fn starts_after_three_recent_presses_and_stops_after_silence() {
        let mut activity = TypingActivity::default();
        let now = Instant::now();
        let at = |ms| now + Duration::from_millis(ms);
        assert_eq!(activity.update(at(0), true, 2), None);
        assert_eq!(activity.update(at(1100), true, 1), None);
        assert_eq!(activity.update(at(1500), true, 2), Some(true));
        assert_eq!(activity.update(at(3000), true, 1), None);
        assert_eq!(activity.update(at(4999), true, 0), None);
        assert_eq!(activity.update(at(5000), true, 0), Some(false));
    }

    #[test]
    fn disabling_ignores_and_clears_previous_activity() {
        let mut activity = TypingActivity::default();
        let now = Instant::now();
        assert_eq!(activity.update(now, false, 5), None);
        assert_eq!(activity.update(now, true, 3), Some(true));
        assert_eq!(activity.update(now, false, 5), Some(false));
        assert_eq!(activity.update(now, true, 2), None);
        assert_eq!(activity.update(now, false, 0), None);
        assert_eq!(activity.update(now, true, 1), None);
    }
}
