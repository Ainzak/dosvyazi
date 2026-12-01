//! Global microphone shortcuts for the desktop shell.
//!
//! The web client sends one keyboard binding (the same one it uses in the window). A background thread
//! reads that key's state about every 10 ms with `GetAsyncKeyState` and reports "pressed"/"released" to
//! the page as a DOM event. Toggle mute reports only the first press. Reading state never intercepts the key: `RegisterHotKey` (used by the usual
//! global-shortcut plugins) would swallow it system-wide, so a game could no longer receive it.
//! While the key is held the watcher repeats "pressed" every 250 ms; the page releases the microphone if
//! that heartbeat stops, so a stalled watcher cannot leave the microphone open.
//!
//! Security boundary: watching a key outside the window is a keylogging primitive. The page can name one
//! key from the same small set the web settings accept, and changes to a different key are rate-limited,
//! so a compromised page cannot cycle through keys to reconstruct what the user types in other programs.

use serde::Deserialize;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

const POLL: Duration = Duration::from_millis(10);
const IDLE_POLL: Duration = Duration::from_millis(100);
/// Heartbeat period while held, in polls (25 × 10 ms = 250 ms).
const HEARTBEAT_TICKS: u32 = 25;
const VK_SHIFT: u16 = 0x10;
const VK_CONTROL: u16 = 0x11;
const VK_MENU: u16 = 0x12;
const VK_LWIN: u16 = 0x5B;
const VK_RWIN: u16 = 0x5C;
/// Switching to a different key: a burst of 4, then one every 2 s. Clearing, and re-enabling the last key
/// (leaving and joining voice, reconnecting), are free.
const CHANGE_BURST: f32 = 4.0;
const CHANGE_REFILL_PER_SECOND: f32 = 0.5;

/// A binding as the web client stores it (`KeyboardEvent.code` plus modifiers).
#[derive(Debug, Deserialize)]
pub struct BindingInput {
    pub code: String,
    pub ctrl: bool,
    pub alt: bool,
    pub shift: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Binding {
    pub vk: u16,
    pub ctrl: bool,
    pub alt: bool,
    pub shift: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    Talk,
    Mute,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Watch {
    binding: Binding,
    action: Action,
    revision: Option<u32>,
}

/// Windows virtual-key for the codes the web client can record (letters, digits, numpad digits, function
/// keys and right Ctrl); anything else is refused.
pub fn virtual_key(code: &str) -> Option<u16> {
    let letter_or_digit = |prefix: &str, base: u16| {
        code.strip_prefix(prefix)
            .filter(|rest| rest.len() == 1)
            .and_then(|rest| rest.chars().next())
            .and_then(|c| match prefix {
                "Key" if c.is_ascii_uppercase() => Some(base + (c as u16 - 'A' as u16)),
                "Digit" | "Numpad" if c.is_ascii_digit() => Some(base + (c as u16 - '0' as u16)),
                _ => None,
            })
    };
    letter_or_digit("Key", 0x41)
        .or_else(|| letter_or_digit("Digit", 0x30))
        .or_else(|| letter_or_digit("Numpad", 0x60))
        .or_else(|| {
            code.strip_prefix('F')
                .and_then(|n| n.parse::<u16>().ok())
                .filter(|n| (1..=24).contains(n))
                .map(|n| 0x6F + n)
        })
        .or(if code == "ControlRight" { Some(0xA3) } else { None })
}

impl Binding {
    pub fn from_input(input: &BindingInput) -> Option<Binding> {
        virtual_key(&input.code).map(|vk| Binding { vk, ctrl: input.ctrl, alt: input.alt, shift: input.shift })
    }

    /// Bound key and required modifiers are down. Extra keys (sprinting with Shift, for example) do not
    /// block talking, unlike the in-window shortcut, because games keep other keys held.
    pub fn is_down(&self, key: impl Fn(u16) -> bool) -> bool {
        key(self.vk) && (!self.ctrl || key(VK_CONTROL)) && (!self.alt || key(VK_MENU)) && (!self.shift || key(VK_SHIFT))
    }

    fn matches_toggle_modifiers(&self, key: impl Fn(u16) -> bool) -> bool {
        self.ctrl == key(VK_CONTROL) && self.alt == key(VK_MENU) && self.shift == key(VK_SHIFT)
            && !key(VK_LWIN) && !key(VK_RWIN)
    }
}

/// Turns sampled key state into events: an edge on change, plus a heartbeat while held.
#[derive(Default)]
pub struct Tracker {
    pressed: bool,
    ticks: u32,
}

impl Tracker {
    pub fn step(&mut self, down: bool) -> Option<bool> {
        if down != self.pressed {
            self.pressed = down;
            self.ticks = 0;
            return Some(down);
        }
        if down {
            self.ticks += 1;
            if self.ticks >= HEARTBEAT_TICKS {
                self.ticks = 0;
                return Some(true);
            }
        }
        None
    }
}

/// Token bucket for binding changes.
pub struct ChangeBudget {
    allowance: f32,
    at: Option<Instant>,
}

impl Default for ChangeBudget {
    fn default() -> Self {
        ChangeBudget { allowance: CHANGE_BURST, at: None }
    }
}

impl ChangeBudget {
    fn take(&mut self, now: Instant) -> bool {
        if let Some(at) = self.at {
            let refill = now.saturating_duration_since(at).as_secs_f32() * CHANGE_REFILL_PER_SECOND;
            self.allowance = (self.allowance + refill).min(CHANGE_BURST);
        }
        self.at = Some(now);
        if self.allowance < 1.0 {
            return false;
        }
        self.allowance -= 1.0;
        true
    }
}

#[derive(Default)]
pub struct State {
    watch: Option<Watch>,
    last: Option<Binding>,
    changes: ChangeBudget,
}

impl State {
    /// Applies the page's request and returns whether a key is now watched. Invalid or rate-limited
    /// requests clear the binding (fail closed); the page then keeps its in-window shortcut only.
    pub fn set(&mut self, requested: Option<&BindingInput>, now: Instant) -> bool {
        self.configure(requested, Action::Talk, None, now)
    }

    pub fn configure(&mut self, requested: Option<&BindingInput>, action: Action, revision: Option<u32>, now: Instant) -> bool {
        let parsed = requested.and_then(Binding::from_input);
        if parsed.is_some() && parsed != self.last && !self.changes.take(now) {
            self.watch = None;
            return false;
        }
        self.watch = parsed.map(|binding| Watch { binding, action, revision });
        if parsed.is_some() {
            self.last = parsed;
        }
        parsed.is_some()
    }

    #[cfg(test)]
    fn binding(&self) -> Option<Binding> {
        self.watch.map(|watch| watch.binding)
    }
}

pub type Shared = Arc<Mutex<State>>;

#[cfg(windows)]
fn key_down(vk: u16) -> bool {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
    // The high bit is set while the key is physically down; reading it does not consume the key.
    (unsafe { GetAsyncKeyState(i32::from(vk)) } as u16 & 0x8000) != 0
}

#[cfg(not(windows))]
fn key_down(_vk: u16) -> bool {
    false
}

fn notify(app: &AppHandle, watch: Watch, pressed: bool) {
    if let Some(window) = app.get_webview_window("main") {
        let event = match watch.revision {
            None => format!("new CustomEvent('dosvyazi:native-ptt',{{detail:{{pressed:{pressed}}}}})"),
            Some(revision) => {
                let action = if watch.action == Action::Talk { "talk" } else { "mute" };
                format!("new CustomEvent('dosvyazi:native-microphone-shortcut',{{detail:{{action:'{action}',revision:{revision},pressed:{pressed}}}}})")
            }
        };
        let _ = window.eval(format!("window.dispatchEvent({event})"));
    }
}

#[derive(Default)]
struct WatchTracker {
    watch: Option<Watch>,
    key_was_down: bool,
    armed: bool,
    talk: Tracker,
}

impl WatchTracker {
    fn step(&mut self, watch: Option<Watch>, key: impl Fn(u16) -> bool) -> Option<(Watch, bool)> {
        if self.watch != watch {
            let previous = self.watch;
            let release = self.talk.pressed;
            self.watch = watch;
            self.talk = Tracker::default();
            self.key_was_down = false;
            self.armed = false;
            if release {
                return previous.map(|watch| (watch, false));
            }
        }
        let watch = watch?;
        let down = key(watch.binding.vk);
        self.armed |= !down;
        let new_press = down && !self.key_was_down;
        self.key_was_down = down;
        if !self.armed {
            return None;
        }
        match watch.action {
            Action::Talk => self.talk.step(watch.binding.is_down(key)).map(|pressed| (watch, pressed)),
            Action::Mute if new_press && watch.binding.matches_toggle_modifiers(key) => Some((watch, true)),
            Action::Mute => None,
        }
    }
}

/// Starts the watcher thread. It idles cheaply until the page sets a binding.
pub fn spawn(app: AppHandle, shared: Shared) {
    std::thread::Builder::new()
        .name("push-to-talk".into())
        .spawn(move || {
            let mut tracker = WatchTracker::default();
            loop {
                let watch = shared.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).watch;
                if let Some((event_watch, pressed)) = tracker.step(watch, key_down) {
                    notify(&app, event_watch, pressed);
                }
                std::thread::sleep(if watch.is_some() { POLL } else { IDLE_POLL });
            }
        })
        .expect("push-to-talk watcher thread");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numpad_toggle_waits_for_release_and_fires_once_per_press() {
        for digit in 0..=9 {
            assert_eq!(virtual_key(&format!("Numpad{digit}")), Some(0x60 + digit));
            assert_eq!(virtual_key(&format!("Digit{digit}")), Some(0x30 + digit));
        }
        let binding = Binding { vk: 0x65, ctrl: false, alt: false, shift: false };
        let watch = Watch { binding, action: Action::Mute, revision: Some(1) };
        let mut tracker = WatchTracker::default();
        assert_eq!(tracker.step(Some(watch), |key| key == 0x65), None);
        assert_eq!(tracker.step(Some(watch), |_| false), None);
        assert_eq!(tracker.step(Some(watch), |key| key == 0x35), None);
        assert_eq!(tracker.step(Some(watch), |key| key == 0x65), Some((watch, true)));
        for _ in 0..(2 * HEARTBEAT_TICKS) {
            assert_eq!(tracker.step(Some(watch), |key| key == 0x65), None);
        }
        let next = Watch { revision: Some(2), ..watch };
        assert_eq!(tracker.step(Some(next), |key| key == 0x65), None);
        assert_eq!(tracker.step(Some(next), |_| false), None);
        assert_eq!(tracker.step(Some(next), |key| key == 0x65 || key == VK_SHIFT), None);
        assert_eq!(tracker.step(Some(next), |key| key == 0x65), None);
        assert_eq!(tracker.step(Some(next), |_| false), None);
        assert_eq!(tracker.step(Some(next), |key| key == 0x65), Some((next, true)));
        assert_eq!(tracker.step(None, |key| key == 0x65), None);
    }

    fn input(code: &str, ctrl: bool, alt: bool, shift: bool) -> BindingInput {
        BindingInput { code: code.into(), ctrl, alt, shift }
    }

    #[test]
    fn maps_web_codes_to_virtual_keys() {
        assert_eq!(virtual_key("KeyV"), Some(0x56));
        assert_eq!(virtual_key("KeyA"), Some(0x41));
        assert_eq!(virtual_key("Digit0"), Some(0x30));
        assert_eq!(virtual_key("Numpad9"), Some(0x69));
        assert_eq!(virtual_key("F1"), Some(0x70));
        assert_eq!(virtual_key("F24"), Some(0x87));
        assert_eq!(virtual_key("ControlRight"), Some(0xA3));
    }

    #[test]
    fn refuses_unknown_or_malformed_codes() {
        for code in ["", "Key", "KeyVV", "Keyv", "Digit10", "F0", "F25", "Fx", "MetaLeft", "Escape", "Enter", "Space", "ShiftLeft", "ControlLeft", "AltLeft", "CapsLock", "Backquote", "Backspace"] {
            assert_eq!(virtual_key(code), None, "{code}");
        }
    }

    #[test]
    fn requires_modifiers_but_tolerates_extra_keys() {
        let plain = Binding::from_input(&input("KeyV", false, false, false)).unwrap();
        assert!(plain.is_down(|vk| vk == 0x56 || vk == VK_SHIFT));
        let ctrl = Binding::from_input(&input("KeyB", true, false, false)).unwrap();
        assert!(!ctrl.is_down(|vk| vk == 0x42));
        assert!(ctrl.is_down(|vk| vk == 0x42 || vk == VK_CONTROL));
        let right_control = Binding::from_input(&input("ControlRight", true, false, false)).unwrap();
        assert!(right_control.is_down(|vk| vk == 0xA3 || vk == VK_CONTROL));
    }

    #[test]
    fn rate_limits_key_changes_and_fails_closed() {
        let start = Instant::now();
        let mut state = State::default();
        let keys = ["KeyA", "KeyB", "KeyC", "KeyD", "KeyE"];
        for code in &keys[..4] {
            assert!(state.set(Some(&input(code, false, false, false)), start), "{code}");
        }
        // Re-sending the current key, or re-enabling it after clearing, is free; a fifth different key in
        // the same instant is refused.
        assert!(state.set(Some(&input("KeyD", false, false, false)), start));
        assert!(!state.set(None, start));
        assert!(state.set(Some(&input("KeyD", false, false, false)), start));
        assert!(!state.set(Some(&input("KeyE", false, false, false)), start));
        assert_eq!(state.binding(), None, "a refused change stops watching");
        // Clearing is always allowed; one change is earned back every 2 s.
        assert!(!state.set(None, start));
        assert!(!state.set(Some(&input("KeyE", false, false, false)), start + Duration::from_millis(1900)));
        assert!(state.set(Some(&input("KeyE", false, false, false)), start + Duration::from_millis(4000)));
        assert!(!state.set(Some(&input("Escape", false, false, false)), start + Duration::from_secs(60)));
    }

    #[test]
    fn reports_edges_and_heartbeats_while_held() {
        let mut tracker = Tracker::default();
        assert_eq!(tracker.step(false), None);
        assert_eq!(tracker.step(true), Some(true));
        for _ in 0..HEARTBEAT_TICKS - 1 {
            assert_eq!(tracker.step(true), None);
        }
        assert_eq!(tracker.step(true), Some(true), "heartbeat after 250 ms");
        assert_eq!(tracker.step(false), Some(false));
        assert_eq!(tracker.step(false), None);
    }
}
