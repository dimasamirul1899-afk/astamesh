// Remote input: injeksi mouse/keyboard OS dari penonton streaming layar.
//
// Keamanan berlapis:
// - Hanya aktif bila host menyalakan toggle kontrol di aplikasi desktop
//   (set_remote_control); default mati, dan dimatikan lagi saat sesi berakhir
//   oleh UI host.
// - Rate limit kasar di sisi Rust agar banjir event tidak membebani OS.
// - Koordinat ternormalisasi (0..1) dipetakan ke layar utama.
use enigo::{Button, Coordinate, Direction, Enigo, Key, Keyboard, Mouse, Settings};
use serde::Deserialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub struct RemoteControlState {
    enabled: AtomicBool,
    window: Mutex<(Instant, u32)>,
    // Satu instance Enigo dipakai ulang: Drop enigo melepas tombol yang
    // sedang ditahan, jadi instance per-event akan membatalkan modifier.
    enigo: Mutex<Option<Enigo>>,
}

impl Default for RemoteControlState {
    fn default() -> Self {
        Self {
            enabled: AtomicBool::new(false),
            window: Mutex::new((Instant::now(), 0)),
            enigo: Mutex::new(None),
        }
    }
}

const MAX_EVENTS_PER_SECOND: u32 = 240;

#[derive(Debug, Deserialize)]
#[serde(tag = "t", rename_all = "lowercase")]
pub enum InputEvent {
    Move { x: f64, y: f64 },
    Down { b: u8 },
    Up { b: u8 },
    Wheel { dx: f64, dy: f64 },
    Key { code: String, key: String, down: bool },
    Text { text: String },
}

/// Petakan koordinat ternormalisasi ke piksel layar (clamp 0..1).
pub fn to_pixels(x: f64, y: f64, width: i32, height: i32) -> (i32, i32) {
    let px = (x.clamp(0.0, 1.0) * (width.max(1) - 1) as f64).round() as i32;
    let py = (y.clamp(0.0, 1.0) * (height.max(1) - 1) as f64).round() as i32;
    (px, py)
}

fn button(b: u8) -> Button {
    match b {
        1 => Button::Middle,
        2 => Button::Right,
        _ => Button::Left,
    }
}

/// KeyboardEvent.code -> enigo Key. None = bukan tombol khusus.
fn special_key(code: &str) -> Option<Key> {
    Some(match code {
        "Enter" | "NumpadEnter" => Key::Return,
        "Escape" => Key::Escape,
        "Backspace" => Key::Backspace,
        "Tab" => Key::Tab,
        "Space" => Key::Space,
        "ShiftLeft" | "ShiftRight" => Key::Shift,
        "ControlLeft" | "ControlRight" => Key::Control,
        "AltLeft" | "AltRight" => Key::Alt,
        "MetaLeft" | "MetaRight" => Key::Meta,
        "ArrowUp" => Key::UpArrow,
        "ArrowDown" => Key::DownArrow,
        "ArrowLeft" => Key::LeftArrow,
        "ArrowRight" => Key::RightArrow,
        "Home" => Key::Home,
        "End" => Key::End,
        "PageUp" => Key::PageUp,
        "PageDown" => Key::PageDown,
        "Delete" => Key::Delete,
        "Insert" => Key::Insert,
        "CapsLock" => Key::CapsLock,
        "F1" => Key::F1,
        "F2" => Key::F2,
        "F3" => Key::F3,
        "F4" => Key::F4,
        "F5" => Key::F5,
        "F6" => Key::F6,
        "F7" => Key::F7,
        "F8" => Key::F8,
        "F9" => Key::F9,
        "F10" => Key::F10,
        "F11" => Key::F11,
        "F12" => Key::F12,
        _ => return None,
    })
}

/// KeyboardEvent.code huruf/angka -> Key VK (agar Ctrl+A dsb. bekerja).
/// Di Windows enigo punya varian huruf/angka berbasis virtual-key;
/// di platform lain jatuh ke Unicode.
fn letter_key(code: &str) -> Option<Key> {
    #[cfg(target_os = "windows")]
    {
        return Some(match code {
            "KeyA" => Key::A, "KeyB" => Key::B, "KeyC" => Key::C, "KeyD" => Key::D,
            "KeyE" => Key::E, "KeyF" => Key::F, "KeyG" => Key::G, "KeyH" => Key::H,
            "KeyI" => Key::I, "KeyJ" => Key::J, "KeyK" => Key::K, "KeyL" => Key::L,
            "KeyM" => Key::M, "KeyN" => Key::N, "KeyO" => Key::O, "KeyP" => Key::P,
            "KeyQ" => Key::Q, "KeyR" => Key::R, "KeyS" => Key::S, "KeyT" => Key::T,
            "KeyU" => Key::U, "KeyV" => Key::V, "KeyW" => Key::W, "KeyX" => Key::X,
            "KeyY" => Key::Y, "KeyZ" => Key::Z,
            "Digit0" => Key::Num0, "Digit1" => Key::Num1, "Digit2" => Key::Num2,
            "Digit3" => Key::Num3, "Digit4" => Key::Num4, "Digit5" => Key::Num5,
            "Digit6" => Key::Num6, "Digit7" => Key::Num7, "Digit8" => Key::Num8,
            "Digit9" => Key::Num9,
            _ => return None,
        });
    }
    #[cfg(not(target_os = "windows"))]
    {
        code_char(code).map(Key::Unicode)
    }
}

#[cfg(not(target_os = "windows"))]
fn code_char(code: &str) -> Option<char> {
    if let Some(rest) = code.strip_prefix("Key") {
        let mut chars = rest.chars();
        if let (Some(c), None) = (chars.next(), chars.next()) {
            return Some(c.to_ascii_lowercase());
        }
    }
    if let Some(rest) = code.strip_prefix("Digit") {
        let mut chars = rest.chars();
        if let (Some(c), None) = (chars.next(), chars.next()) {
            return Some(c);
        }
    }
    None
}

fn apply(enigo: &mut Enigo, event: &InputEvent) {
    match event {
        InputEvent::Move { x, y } => {
            if let Ok((w, h)) = enigo.main_display() {
                let (px, py) = to_pixels(*x, *y, w, h);
                let _ = enigo.move_mouse(px, py, Coordinate::Abs);
            }
        }
        InputEvent::Down { b } => {
            let _ = enigo.button(button(*b), Direction::Press);
        }
        InputEvent::Up { b } => {
            let _ = enigo.button(button(*b), Direction::Release);
        }
        InputEvent::Wheel { dx, dy } => {
            let _ = enigo.scroll(dx.round() as i32, enigo::Axis::Horizontal);
            let _ = enigo.scroll(dy.round() as i32, enigo::Axis::Vertical);
        }
        InputEvent::Key { code, key, down } => {
            let dir = if *down { Direction::Press } else { Direction::Release };
            if let Some(k) = special_key(code) {
                let _ = enigo.key(k, dir);
            } else if let Some(k) = letter_key(code) {
                let _ = enigo.key(k, dir);
            } else if *down && key.chars().count() == 1 {
                let _ = enigo.text(key);
            }
        }
        InputEvent::Text { text } => {
            let _ = enigo.text(text);
        }
    }
}

#[tauri::command]
pub fn set_remote_control(state: tauri::State<'_, RemoteControlState>, enabled: bool) {
    state.enabled.store(enabled, Ordering::SeqCst);
    if !enabled {
        // Lepas semua tombol tertahan agar tidak ada modifier nyangkut.
        if let Ok(mut slot) = state.enigo.lock() {
            *slot = None;
        }
    }
}

#[tauri::command]
pub fn remote_input(state: tauri::State<'_, RemoteControlState>, event: InputEvent) -> Result<(), String> {
    if !state.enabled.load(Ordering::SeqCst) {
        return Err("remote_control_disabled".into());
    }
    {
        let mut window = state.window.lock().map_err(|_| "remote_control_lock")?;
        let now = Instant::now();
        if now.duration_since(window.0) >= Duration::from_secs(1) {
            *window = (now, 0);
        }
        window.1 += 1;
        if window.1 > MAX_EVENTS_PER_SECOND {
            return Ok(());
        }
    }
    let mut slot = state.enigo.lock().map_err(|_| "remote_control_lock")?;
    if slot.is_none() {
        *slot = Some(Enigo::new(&Settings::default()).map_err(|e| e.to_string())?);
    }
    apply(slot.as_mut().expect("enigo siap"), &event);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pixels_clamp_and_scale() {
        assert_eq!(to_pixels(0.0, 0.0, 1920, 1080), (0, 0));
        assert_eq!(to_pixels(1.0, 1.0, 1920, 1080), (1919, 1079));
        assert_eq!(to_pixels(0.5, 0.5, 1920, 1080), (960, 540));
        assert_eq!(to_pixels(2.0, -1.0, 1920, 1080), (1919, 0));
    }

    #[test]
    fn special_keys_map() {
        assert!(special_key("Enter").is_some());
        assert!(special_key("ArrowLeft").is_some());
        assert!(special_key("KeyA").is_none());
    }
}
