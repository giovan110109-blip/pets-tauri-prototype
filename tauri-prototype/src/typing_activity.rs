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

#[cfg(test)]
mod tests {
    use super::*;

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
