//! The overlay window: transparent, always on top, Acrylic blur of the game behind it,
//! click-through mode and global hotkeys (registered here in Rust so they work while
//! the game has focus and the main window is minimised).

use std::str::FromStr;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

pub const LABEL: &str = "overlay";
/// Small widget windows over the game (tauri.conf): timers and «now» above the minimap, gold above
/// the gold panel. Clicks go through them into the game unless the overlay is open and managed
/// (visible and not click-through): then they can be dragged and their buttons pressed.
pub const WIDGETS: [&str; 7] = ["w-timers", "w-now", "w-gold", "w-creeps", "w-networth", "w-alerts", "w-media"];

#[derive(Default)]
pub struct OverlayState {
    pub click_through: Mutex<bool>,
    pub hotkeys: Mutex<Hotkeys>,
    /// the effect and tint last applied, and whether the window has its shadow (rounded corners)
    effect: Mutex<Option<(String, u8)>>,
    shadow: Mutex<bool>,
    /// True while «Тестовый режим HUD» is open so widgets can be dragged & scaled outside a match.
    pub test_mode: Mutex<bool>,
    /// Serializes async widget window creation/destruction so rapid state changes can never race
    /// and spawn an orphaned duplicate Win32 HWND (e.g. duplicate w-media).
    widget_lock: tauri::async_runtime::Mutex<()>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Hotkeys {
    pub toggle: String,
    pub interact: String,
}

#[derive(Clone, Serialize)]
struct OverlayStatus {
    visible: bool,
    click_through: bool,
}

fn window(app: &AppHandle) -> Result<WebviewWindow, String> {
    app.get_webview_window(LABEL).ok_or_else(|| "окно оверлея не найдено".to_string())
}

/// Widgets take the mouse while the overlay is shown and managed (its click-through off),
/// or whenever «Тестовый режим HUD» is active so they can be arranged outside a match.
fn widgets_interactive(app: &AppHandle) -> bool {
    let st = app.state::<OverlayState>();
    if *st.test_mode.lock().unwrap() {
        return true;
    }
    let visible = window(app).ok().and_then(|w| w.is_visible().ok()).unwrap_or(false);
    visible && !*st.click_through.lock().unwrap()
}

fn sync_widgets(app: &AppHandle) {
    let on = widgets_interactive(app);
    for label in WIDGETS {
        if let Some(w) = app.get_webview_window(label) {
            if label == "w-media" {
                // Media player stays directly clickable even while the overlay is hidden/minimised
                // so the player can skip tracks or tweak music volume mid-game without stealing focus.
                let _ = w.set_ignore_cursor_events(false);
                #[cfg(target_os = "windows")]
                set_widget_noactivate(&w, !on);
            } else {
                let _ = w.set_ignore_cursor_events(!on);
            }
        }
    }
    let _ = app.emit("widgets-interactive", on);
}

pub fn emit_status(app: &AppHandle) {
    sync_widgets(app);
    if let Ok(w) = window(app) {
        let status = OverlayStatus {
            visible: w.is_visible().unwrap_or(false),
            click_through: *app.state::<OverlayState>().click_through.lock().unwrap(),
        };
        let _ = app.emit("overlay-status", status);
    }
}

pub fn toggle(app: &AppHandle) -> Result<(), String> {
    let w = window(app)?;
    if w.is_visible().map_err(|e| e.to_string())? {
        w.hide().map_err(|e| e.to_string())?;
    } else {
        show_keeping_focus(&w)?;
        let _ = w.set_always_on_top(true);
    }
    emit_status(app);
    Ok(())
}

/// Shows the overlay and gives the focus back to the window that had it (the game): showing a
/// window activates it, and the game would lose the keyboard (or minimise in exclusive fullscreen).
fn show_keeping_focus(w: &WebviewWindow) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, SetForegroundWindow};
        let before = unsafe { GetForegroundWindow() };
        w.show().map_err(|e| e.to_string())?;
        let own = w.hwnd().map(|h| h.0 as isize).unwrap_or(0);
        if !before.is_null() && before as isize != own {
            unsafe { SetForegroundWindow(before) };
        }
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    w.show().map_err(|e| e.to_string())
}

pub fn set_click_through_inner(app: &AppHandle, on: bool) -> Result<(), String> {
    window(app)?.set_ignore_cursor_events(on).map_err(|e| e.to_string())?;
    *app.state::<OverlayState>().click_through.lock().unwrap() = on;
    emit_status(app);
    Ok(())
}

fn widget_defaults(label: &str) -> (f64, f64, f64, f64) {
    match label {
        "w-timers" => (300.0, 156.0, 10.0, 560.0),
        "w-now" => (284.0, 118.0, 10.0, 470.0),
        "w-creeps" => (244.0, 112.0, 1600.0, 520.0),
        "w-networth" => (244.0, 112.0, 1600.0, 430.0),
        "w-alerts" => (468.0, 108.0, 726.0, 730.0),
        "w-media" => (336.0, 142.0, 10.0, 340.0),
        _ => (304.0, 184.0, 1600.0, 620.0),
    }
}

/// A widget window is made when a match starts and destroyed after it: outside a match (and for a
/// widget turned off) no WebView is kept in memory. The window-state plugin puts it back where the
/// user left it (it restores every new window by its label).
fn build_widget(app: &AppHandle, label: &str) -> Result<WebviewWindow, String> {
    let (w, h, x, y) = widget_defaults(label);
    let url = tauri::WebviewUrl::App(format!("index.html#widget-{}", &label[2..]).into());
    let win = tauri::WebviewWindowBuilder::new(app, label, url)
        .title("Dota Drafter — виджет")
        .inner_size(w, h)
        .position(x, y)
        .transparent(true)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .shadow(false)
        .resizable(false)
        .focused(false)
        .visible(false)
        .build()
        .map_err(|e| format!("окно виджета не создано: {e}"))?;
    #[cfg(target_os = "windows")]
    strip_widget_frame(&win);
    Ok(win)
}

/// Prevent Windows 11 DWM from painting an opaque 1px border or corner mask around transparent
/// frameless widget windows so CSS `border-radius` stays 100% alpha-clean over the game.
#[cfg(target_os = "windows")]
fn strip_widget_frame(w: &WebviewWindow) {
    use windows_sys::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND,
    };
    const COLOR_NONE: u32 = 0xFFFF_FFFE;
    if let Ok(hwnd) = w.hwnd() {
        let pref = DWMWCP_DONOTROUND;
        let border = COLOR_NONE;
        unsafe {
            DwmSetWindowAttribute(hwnd.0 as _, DWMWA_WINDOW_CORNER_PREFERENCE as u32, (&pref as *const i32).cast(), 4);
            DwmSetWindowAttribute(hwnd.0 as _, DWMWA_BORDER_COLOR as u32, (&border as *const u32).cast(), 4);
        }
    }
}

/// Toggle `WS_EX_NOACTIVATE` on an interactive always-on-top widget (`w-media`) so clicking
/// Play/Next/Volume never steals keyboard focus from Dota 2 while in normal gameplay mode.
#[cfg(target_os = "windows")]
fn set_widget_noactivate(w: &WebviewWindow, noactivate: bool) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowLongPtrW, SetWindowPos, GWL_EXSTYLE, SWP_FRAMECHANGED,
        SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, WS_EX_NOACTIVATE,
    };
    if let Ok(hwnd) = w.hwnd() {
        let h = hwnd.0 as _;
        unsafe {
            let ex = GetWindowLongPtrW(h, GWL_EXSTYLE);
            let next = if noactivate {
                ex | (WS_EX_NOACTIVATE as isize)
            } else {
                ex & !(WS_EX_NOACTIVATE as isize)
            };
            if next != ex {
                SetWindowLongPtrW(h, GWL_EXSTYLE, next);
                SetWindowPos(
                    h,
                    std::ptr::null_mut(),
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_FRAMECHANGED | SWP_NOACTIVATE,
                );
            }
        }
    }
}

/// Show or hide one widget window (the overlay page decides: in a match, when the widget is on).
/// Async on purpose: a synchronous command runs on the main thread, and building a window there
/// waits for that same thread on Windows — it hung, and no widget ever appeared (1.2.6).
#[tauri::command]
pub async fn widget_show(app: AppHandle, label: String, show: bool) -> Result<(), String> {
    if !WIDGETS.contains(&label.as_str()) {
        return Err(format!("нет такого виджета: {label}"));
    }
    let st = app.state::<OverlayState>();
    let _guard = st.widget_lock.lock().await;
    let existing = app.get_webview_window(&label);
    if !show {
        if let Some(w) = existing {
            w.destroy().map_err(|e| e.to_string())?;
        }
        return Ok(());
    }
    let w = match existing {
        Some(w) => w,
        None => build_widget(&app, &label)?,
    };
    // Guard against stale oversized dimensions persisted in window-state.json (e.g. pre-1.7.1 w-timers)
    if let (Ok(sz), Ok(sf)) = (w.inner_size(), w.scale_factor()) {
        let lw = sz.width as f64 / sf;
        let lh = sz.height as f64 / sf;
        if lw > 640.0 || lh > 560.0 {
            let (dw, dh, _, _) = widget_defaults(&label);
            let _ = w.set_size(tauri::LogicalSize::new(dw, dh));
        }
    }
    let interactive = widgets_interactive(&app);
    if label == "w-media" {
        let _ = w.set_ignore_cursor_events(false);
        #[cfg(target_os = "windows")]
        set_widget_noactivate(&w, !interactive);
    } else {
        let _ = w.set_ignore_cursor_events(!interactive);
    }
    if w.is_visible().unwrap_or(false) {
        return Ok(());
    }
    show_keeping_focus(&w)?;
    let _ = w.set_always_on_top(true);
    Ok(())
}

#[tauri::command]
pub fn widget_set_test_mode(app: AppHandle, on: bool) {
    *app.state::<OverlayState>().test_mode.lock().unwrap() = on;
    sync_widgets(&app);
}

#[tauri::command]
pub fn widgets_interactive_now(app: AppHandle) -> bool {
    widgets_interactive(&app)
}

/// Magnetic snap for a widget after dragging: aligns its edges cleanly to the monitor borders,
/// horizontal screen center, and any other visible widget (edge-aligned or flush with a 6px gap).
#[tauri::command]
pub fn widget_snap(app: AppHandle, label: String) -> Result<bool, String> {
    if !WIDGETS.contains(&label.as_str()) {
        return Ok(false);
    }
    let Some(w) = app.get_webview_window(&label) else {
        return Ok(false);
    };
    let (Ok(pos), Ok(size), Ok(scale)) = (w.outer_position(), w.outer_size(), w.scale_factor()) else {
        return Ok(false);
    };
    let x = pos.x as f64 / scale;
    let y = pos.y as f64 / scale;
    let ww = size.width as f64 / scale;
    let wh = size.height as f64 / scale;

    const THRESH: f64 = 16.0;
    const MARGIN: f64 = 8.0;
    const GAP: f64 = 6.0;

    let mut snap_x = x;
    let mut best_dx = THRESH + 1.0;
    let mut snap_y = y;
    let mut best_dy = THRESH + 1.0;

    let mut try_x = |cand: f64| {
        let d = (cand - x).abs();
        if d <= THRESH && d < best_dx {
            best_dx = d;
            snap_x = cand;
        }
    };
    let mut try_y = |cand: f64| {
        let d = (cand - y).abs();
        if d <= THRESH && d < best_dy {
            best_dy = d;
            snap_y = cand;
        }
    };

    if let Ok(Some(m)) = w.current_monitor() {
        let mf = m.scale_factor();
        let mx = m.position().x as f64 / mf;
        let my = m.position().y as f64 / mf;
        let mw = m.size().width as f64 / mf;
        let mh = m.size().height as f64 / mf;
        try_x(mx + MARGIN);
        try_x(mx + mw - ww - MARGIN);
        try_x(mx + (mw - ww) / 2.0);
        try_y(my + MARGIN);
        try_y(my + mh - wh - MARGIN);
    }

    for other_lbl in WIDGETS {
        if other_lbl == label {
            continue;
        }
        let Some(o) = app.get_webview_window(other_lbl) else {
            continue;
        };
        if !o.is_visible().unwrap_or(false) {
            continue;
        }
        let (Ok(op), Ok(os), Ok(of)) = (o.outer_position(), o.outer_size(), o.scale_factor()) else {
            continue;
        };
        let ox = op.x as f64 / of;
        let oy = op.y as f64 / of;
        let ow = os.width as f64 / of;
        let oh = os.height as f64 / of;
        // Align same edges or snap flush with GAP
        try_x(ox);
        try_x(ox + ow - ww);
        try_x(ox + ow + GAP);
        try_x(ox - ww - GAP);
        try_y(oy);
        try_y(oy + oh - wh);
        try_y(oy + oh + GAP);
        try_y(oy - wh - GAP);
    }

    if (snap_x - x).abs() >= 1.0 || (snap_y - y).abs() >= 1.0 {
        let _ = w.set_position(tauri::LogicalPosition::new(snap_x.round(), snap_y.round()));
        return Ok(true);
    }
    Ok(false)
}

#[tauri::command]
pub fn overlay_toggle(app: AppHandle) -> Result<(), String> {
    toggle(&app)
}

#[tauri::command]
pub fn overlay_show(app: AppHandle, show: bool) -> Result<(), String> {
    let w = window(&app)?;
    if show { show_keeping_focus(&w) } else { w.hide().map_err(|e| e.to_string()) }?;
    emit_status(&app);
    Ok(())
}

#[tauri::command]
pub fn overlay_set_click_through(app: AppHandle, on: bool) -> Result<(), String> {
    set_click_through_inner(&app, on)
}

#[tauri::command]
pub fn overlay_status(app: AppHandle) -> Result<(bool, bool), String> {
    let w = window(&app)?;
    Ok((w.is_visible().unwrap_or(false), *app.state::<OverlayState>().click_through.lock().unwrap()))
}

/// "acrylic": the system blurs whatever is behind the window (the game); `alpha` is the tint.
/// "tint": no system effect, the page draws a darker translucent glass itself (performance mode,
/// or when Acrylic is unavailable). Returns the effect actually in use. Applying the same effect
/// again is skipped (re-applying Acrylic makes the window flash).
#[tauri::command]
pub fn overlay_set_effect(app: AppHandle, effect: String, alpha: u8) -> Result<String, String> {
    let w = window(&app)?;
    let state = app.state::<OverlayState>();
    if let Some((used, a)) = state.effect.lock().unwrap().clone() {
        if (used == effect && a == alpha) || (used == "tint" && effect == "tint") {
            return Ok(used);
        }
    }
    let mut used = "tint".to_string();
    #[cfg(target_os = "windows")]
    {
        let _ = window_vibrancy::clear_acrylic(&w);
        if effect == "acrylic" && window_vibrancy::apply_acrylic(&w, Some((14, 15, 20, alpha))).is_ok() {
            used = "acrylic".into();
        }
        round_corners(&app, &w, used == "acrylic");
    }
    let _ = (&w, alpha);
    *state.effect.lock().unwrap() = Some((used.clone(), alpha));
    Ok(used)
}

/// Acrylic fills the whole window rectangle, so its corners must be rounded by Windows itself: an
/// undecorated window with a shadow keeps the system frame (tao trims it in WM_NCCALCSIZE), and
/// Windows 11 rounds such windows (8 px; the page's panel uses the same radius, overlay.css). The
/// thin system border is turned off. With the plain tint the page draws everything, so no shadow:
/// the transparent corners stay invisible and the panel keeps its own larger rounding. (A window
/// region, SetWindowRgn, must not be used: it switches the window to the classic frame — an
/// XP-style title bar.) Turning the shadow on or off changes the frame insets, so the page's size
/// and place are put back (else the overlay shrank by the frame on every start).
#[cfg(target_os = "windows")]
fn round_corners(app: &AppHandle, w: &WebviewWindow, on: bool) {
    use tauri::PhysicalPosition;
    use windows_sys::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DEFAULT, DWMWCP_ROUND,
    };
    const COLOR_NONE: u32 = 0xFFFF_FFFE;
    const COLOR_DEFAULT: u32 = 0xFFFF_FFFF;
    let state = app.state::<OverlayState>();
    let mut shadow = state.shadow.lock().unwrap();
    if *shadow != on {
        let (size, before) = (w.inner_size().ok(), w.inner_position().ok());
        let _ = w.set_shadow(on);
        if let Some(size) = size {
            let _ = w.set_size(size);
        }
        if let (Some(before), Ok(after), Ok(outer)) = (before, w.inner_position(), w.outer_position()) {
            if before != after {
                let _ = w.set_position(PhysicalPosition::new(outer.x + before.x - after.x, outer.y + before.y - after.y));
            }
        }
        *shadow = on;
    }
    if let Ok(hwnd) = w.hwnd() {
        let pref = if on { DWMWCP_ROUND } else { DWMWCP_DEFAULT };
        let border = if on { COLOR_NONE } else { COLOR_DEFAULT };
        // Windows 10 has neither attribute and returns an error: the corners just stay square there
        unsafe {
            DwmSetWindowAttribute(hwnd.0 as _, DWMWA_WINDOW_CORNER_PREFERENCE as u32, (&pref as *const i32).cast(), 4);
            DwmSetWindowAttribute(hwnd.0 as _, DWMWA_BORDER_COLOR as u32, (&border as *const u32).cast(), 4);
        }
    }
}

fn parse(s: &str) -> Result<Shortcut, String> {
    Shortcut::from_str(s).map_err(|e| format!("не понимаю сочетание «{s}»: {e}"))
}

/// Replace both global hotkeys. Fails without changing anything if a combo is invalid
/// or already taken by another program.
#[tauri::command]
pub fn overlay_set_hotkeys(app: AppHandle, toggle: String, interact: String) -> Result<(), String> {
    let (t, i) = (parse(&toggle)?, parse(&interact)?);
    if t == i {
        return Err("клавиши показа и сквозных кликов совпадают".into());
    }
    let gs = app.global_shortcut();
    let state = app.state::<OverlayState>();
    let old = state.hotkeys.lock().unwrap().clone();
    for s in [&old.toggle, &old.interact] {
        if let Ok(sc) = parse(s) {
            let _ = gs.unregister(sc);
        }
    }
    let register = |sc: Shortcut, label: &str| gs.register(sc).map_err(|e| format!("{label}: сочетание занято ({e})"));
    if let Err(e) = register(t, "показ оверлея").and_then(|_| register(i, "сквозные клики")) {
        let _ = gs.unregister(t);
        let _ = gs.unregister(i);
        for s in [&old.toggle, &old.interact] {
            if let Ok(sc) = parse(s) {
                let _ = gs.register(sc);
            }
        }
        return Err(e);
    }
    *state.hotkeys.lock().unwrap() = Hotkeys { toggle, interact };
    Ok(())
}

/// Global shortcut handler (installed once in lib.rs).
pub fn on_shortcut(app: &AppHandle, shortcut: &Shortcut, pressed: ShortcutState) {
    if pressed != ShortcutState::Pressed {
        return;
    }
    let keys = app.state::<OverlayState>().hotkeys.lock().unwrap().clone();
    if parse(&keys.toggle).map(|s| &s == shortcut).unwrap_or(false) {
        let _ = toggle(app);
    } else if parse(&keys.interact).map(|s| &s == shortcut).unwrap_or(false) {
        let on = !*app.state::<OverlayState>().click_through.lock().unwrap();
        if let Ok(w) = window(app) {
            if !w.is_visible().unwrap_or(false) {
                let _ = show_keeping_focus(&w);
                let _ = w.set_always_on_top(true);
            }
        }
        let _ = set_click_through_inner(app, on);
    }
}
