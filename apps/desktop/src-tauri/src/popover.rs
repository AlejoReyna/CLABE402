use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
#[cfg(target_os = "macos")]
use std::time::Duration;
use std::time::Instant;

use serde::Serialize;
#[cfg(not(target_os = "linux"))]
use tauri::tray::TrayIcon;
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Position, Size, WebviewWindow,
};

const PANEL_WIDTH: f64 = 396.0;
const PREFERRED_HEIGHT: f64 = 560.0;
const MIN_PANEL_WIDTH: f64 = 320.0;
const MIN_PANEL_HEIGHT: f64 = 360.0;
const SCREEN_EDGE_MARGIN: f64 = 8.0;
const TOP_ANCHOR_GAP: f64 = 1.0;
const CARET_EDGE_PAD: f64 = 26.0;

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PopoverAnchor {
    pub panel_width: f64,
    pub caret_x: Option<f64>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PopoverFrame {
    pub x: f64,
    pub y_bottom: f64,
    pub y_top_from_main: f64,
    pub width: f64,
    pub height: f64,
    pub caret_x: f64,
}

pub struct PopoverState {
    #[cfg(not(target_os = "linux"))]
    pub tray: TrayIcon,
    #[cfg(target_os = "linux")]
    pub _tray: Option<crate::linux_tray::LinuxTrayHandle>,
    pub last_anchor: Mutex<Option<PopoverAnchor>>,
    pub pending_tray_down: Mutex<Option<(Instant, bool)>>,
    pub last_shown_at: Mutex<Option<Instant>>,
    pub blur_generation: AtomicU64,
    pub menu_action_generation: AtomicU64,
    pub select_open: AtomicBool,
    pub context_menu_open: AtomicBool,
    pub desktop_view: AtomicBool,
}

impl PopoverState {
    #[cfg(not(target_os = "linux"))]
    pub fn new(tray: TrayIcon) -> Self {
        Self {
            tray,
            last_anchor: Mutex::new(None),
            pending_tray_down: Mutex::new(None),
            last_shown_at: Mutex::new(None),
            blur_generation: AtomicU64::new(0),
            menu_action_generation: AtomicU64::new(0),
            select_open: AtomicBool::new(false),
            context_menu_open: AtomicBool::new(false),
            desktop_view: AtomicBool::new(false),
        }
    }

    #[cfg(target_os = "linux")]
    pub fn new(tray: Option<crate::linux_tray::LinuxTrayHandle>) -> Self {
        Self {
            _tray: tray,
            last_anchor: Mutex::new(None),
            pending_tray_down: Mutex::new(None),
            last_shown_at: Mutex::new(None),
            blur_generation: AtomicU64::new(0),
            menu_action_generation: AtomicU64::new(0),
            select_open: AtomicBool::new(false),
            context_menu_open: AtomicBool::new(false),
            desktop_view: AtomicBool::new(false),
        }
    }
}

/// Computes the anchored panel rectangle in macOS Cocoa global logical points
/// (origin bottom-left of primary screen, +y upward) and its top-down mirror.
pub fn compute_popover_frame(
    icon_x: f64,
    icon_w: f64,
    anchor_y_cocoa: f64,
    screen_x: f64,
    screen_y: f64,
    screen_w: f64,
    screen_h: f64,
    main_screen_h: f64,
) -> PopoverFrame {
    let avail_w = (screen_w - SCREEN_EDGE_MARGIN * 2.0)
        .max(MIN_PANEL_WIDTH.min(screen_w))
        .min(screen_w);
    let width = PANEL_WIDTH.min(avail_w);

    let y_top_cocoa = anchor_y_cocoa.min(screen_y + screen_h) - TOP_ANCHOR_GAP;
    let max_avail_h = (y_top_cocoa - (screen_y + SCREEN_EDGE_MARGIN))
        .max(MIN_PANEL_HEIGHT.min(screen_h))
        .min(screen_h);
    let height = PREFERRED_HEIGHT.min(max_avail_h);

    let min_x = screen_x + SCREEN_EDGE_MARGIN;
    let max_x = (screen_x + screen_w - SCREEN_EDGE_MARGIN - width).max(min_x);
    let icon_center_x = icon_x + icon_w / 2.0;
    let x = (icon_center_x - width / 2.0).clamp(min_x, max_x);

    let y_bottom = (y_top_cocoa - height).max(screen_y + SCREEN_EDGE_MARGIN);
    let y_top_final = y_bottom + height;
    let y_top_from_main = main_screen_h - y_top_final;

    let min_caret = CARET_EDGE_PAD.min(width / 2.0);
    let max_caret = (width - min_caret).max(min_caret);
    let caret_x = (icon_center_x - x).clamp(min_caret, max_caret);

    PopoverFrame {
        x,
        y_bottom,
        y_top_from_main,
        width,
        height,
        caret_x,
    }
}

pub fn initialize_platform(app: &AppHandle, window: &WebviewWindow) {
    #[cfg(target_os = "macos")]
    {
        let _ = app.set_activation_policy(tauri::ActivationPolicy::Accessory);
        macos::set_panel_behavior(window, true);
        macos::prevent_app_nap();
    }
    #[cfg(target_os = "linux")]
    {
        let _ = app;
        // Keep the window reachable in the taskbar on Linux (Wayland/Wayfire/X11)
        // so users can always recover it even if a panel has no tray widget enabled.
        let _ = window.set_skip_taskbar(false);
    }
    #[cfg(all(not(target_os = "macos"), not(target_os = "linux")))]
    {
        let _ = app;
        let _ = window;
    }
}

pub fn set_desktop_view(app: &AppHandle, desktop: bool) -> tauri::Result<()> {
    let Some(window) = app.get_webview_window("main") else {
        return Ok(());
    };
    let state = app.state::<PopoverState>();
    if state.desktop_view.load(Ordering::SeqCst) == desktop {
        return Ok(());
    }
    state.blur_generation.fetch_add(1, Ordering::SeqCst);
    if window.is_minimized()? {
        window.unminimize()?;
    }

    #[cfg(target_os = "macos")]
    app.set_activation_policy(if desktop {
        tauri::ActivationPolicy::Regular
    } else {
        tauri::ActivationPolicy::Accessory
    })?;
    #[cfg(all(not(target_os = "macos"), not(target_os = "linux")))]
    window.set_skip_taskbar(!desktop)?;
    #[cfg(target_os = "linux")]
    window.set_skip_taskbar(false)?;

    window.set_decorations(desktop)?;
    window.set_resizable(desktop)?;
    window.set_minimizable(desktop)?;
    window.set_always_on_top(!desktop)?;
    #[cfg(target_os = "macos")]
    macos::set_panel_behavior(&window, !desktop);

    let (width, height) = if desktop {
        window
            .current_monitor()?
            .map(|monitor| {
                let work = monitor
                    .work_area()
                    .size
                    .to_logical::<f64>(monitor.scale_factor());
                (
                    (work.width - 32.0).clamp(340.0, 1040.0),
                    (work.height - 64.0).clamp(360.0, 760.0),
                )
            })
            .unwrap_or((960.0, 680.0))
    } else {
        (PANEL_WIDTH, PREFERRED_HEIGHT)
    };
    window.set_size(LogicalSize::new(width, height))?;

    state.desktop_view.store(desktop, Ordering::SeqCst);
    app.emit_to("main", "desktop-view", desktop)?;
    if desktop {
        window.center()?;
    }
    show_panel(app);
    Ok(())
}

pub fn show_panel(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let state = app.state::<PopoverState>();
    if state.desktop_view.load(Ordering::SeqCst) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        return;
    }
    state.blur_generation.fetch_add(1, Ordering::SeqCst);
    state.select_open.store(false, Ordering::SeqCst);
    if let Ok(mut shown) = state.last_shown_at.lock() {
        *shown = Some(Instant::now());
    }

    if let Some(anchor) = anchor_window(app, &window, &state) {
        if let Ok(mut guard) = state.last_anchor.lock() {
            *guard = Some(anchor);
        }
        let _ = app.emit_to("main", "popover-anchor", anchor);
    }

    let _ = window.show();
    let _ = window.set_focus();
    #[cfg(target_os = "macos")]
    macos::invalidate_shadow(&window);
}

pub fn toggle_panel(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let is_visible = window.is_visible().unwrap_or(false);
    let is_minimized = window.is_minimized().unwrap_or(false);
    if is_visible && !is_minimized {
        hide_panel(app);
    } else {
        show_panel(app);
    }
}

pub fn hide_panel(app: &AppHandle) {
    let state = app.state::<PopoverState>();
    state.blur_generation.fetch_add(1, Ordering::SeqCst);
    state.select_open.store(false, Ordering::SeqCst);
    if let Ok(mut shown) = state.last_shown_at.lock() {
        *shown = Some(Instant::now());
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
    }
}

pub fn schedule_startup_show(app: AppHandle) {
    #[cfg(target_os = "macos")]
    {
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(320));
            let mut last_rect: Option<(i64, i64)> = None;
            for attempt in 0..20 {
                let (tx, rx) = std::sync::mpsc::channel();
                let handle = app.clone();
                let prev = last_rect;
                if app
                    .run_on_main_thread(move || {
                        let state = handle.state::<PopoverState>();
                        if state.desktop_view.load(Ordering::SeqCst) {
                            let _ = tx.send((true, None));
                            return;
                        }
                        let current = macos::settled_tray_origin(&state.tray);
                        let settled = matches!((prev, current), (Some(a), Some(b)) if a == b);
                        if settled || attempt == 19 {
                            show_panel(&handle);
                            let _ = tx.send((true, current));
                        } else {
                            let _ = tx.send((false, current));
                        }
                    })
                    .is_err()
                {
                    break;
                }
                match rx.recv() {
                    Ok((true, _)) => break,
                    Ok((false, current)) => last_rect = current,
                    Err(_) => break,
                }
                std::thread::sleep(Duration::from_millis(80));
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || show_panel(&handle));
    }
}

#[cfg(not(target_os = "linux"))]
pub fn is_control_pressed() -> bool {
    #[cfg(target_os = "macos")]
    {
        macos::is_control_pressed()
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

#[cfg(not(target_os = "linux"))]
pub fn is_cursor_over_tray(tray: &TrayIcon) -> bool {
    #[cfg(target_os = "macos")]
    {
        macos::is_cursor_over_tray(tray)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = tray;
        false
    }
}

#[cfg(not(target_os = "linux"))]
pub fn is_app_active() -> bool {
    #[cfg(target_os = "macos")]
    {
        macos::is_app_active()
    }
    #[cfg(not(target_os = "macos"))]
    {
        true
    }
}

fn anchor_window(_app: &AppHandle, window: &WebviewWindow, state: &PopoverState) -> Option<PopoverAnchor> {
    #[cfg(target_os = "macos")]
    {
        macos::anchor_window_macos(window, &state.tray)
    }
    #[cfg(target_os = "linux")]
    {
        let _ = state;
        anchor_window_work_area(window)
    }
    #[cfg(all(not(target_os = "macos"), not(target_os = "linux")))]
    {
        anchor_window_fallback(window, &state.tray)
    }
}

#[cfg(not(target_os = "macos"))]
fn anchor_window_work_area(window: &WebviewWindow) -> Option<PopoverAnchor> {
    let monitors = window.available_monitors().ok()?;
    let primary = window
        .primary_monitor()
        .ok()
        .flatten()
        .or_else(|| monitors.first().cloned())?;
    let scale = primary.scale_factor();
    let work = primary.work_area();
    let sx = work.position.x as f64 / scale;
    let sy = work.position.y as f64 / scale;
    let sw = work.size.width as f64 / scale;
    let sh = work.size.height as f64 / scale;
    let width = PANEL_WIDTH.min((sw - SCREEN_EDGE_MARGIN * 2.0).max(MIN_PANEL_WIDTH));
    let height = PREFERRED_HEIGHT.min((sh - SCREEN_EDGE_MARGIN * 2.0).max(MIN_PANEL_HEIGHT));
    let x = sx + sw - width - SCREEN_EDGE_MARGIN;
    let y = sy + SCREEN_EDGE_MARGIN;
    let _ = window.set_size(Size::Logical(LogicalSize::new(width, height)));
    let _ = window.set_position(Position::Logical(LogicalPosition::new(x, y)));
    Some(PopoverAnchor {
        panel_width: width,
        caret_x: None,
    })
}

#[cfg(all(not(target_os = "macos"), not(target_os = "linux")))]
fn anchor_window_fallback(window: &WebviewWindow, tray: &TrayIcon) -> Option<PopoverAnchor> {
    let monitors = window.available_monitors().ok()?;
    let primary = window.primary_monitor().ok().flatten().or_else(|| monitors.first().cloned())?;

    if let Ok(Some(rect)) = tray.rect() {
        let tray_pos = match rect.position {
            Position::Physical(p) => (p.x as f64, p.y as f64),
            Position::Logical(p) => (p.x, p.y),
        };
        let tray_size = match rect.size {
            Size::Physical(s) => (s.width as f64, s.height as f64),
            Size::Logical(s) => (s.width, s.height),
        };
        let center_px = tray_pos.0 + tray_size.0 / 2.0;
        let center_py = tray_pos.1 + tray_size.1 / 2.0;

        let monitor = monitors
            .into_iter()
            .find(|m| {
                let p = m.position();
                let s = m.size();
                center_px >= p.x as f64
                    && center_px <= (p.x as f64 + s.width as f64)
                    && center_py >= p.y as f64
                    && center_py <= (p.y as f64 + s.height as f64)
            })
            .unwrap_or(primary);

        let scale = monitor.scale_factor();
        let work = monitor.work_area();
        let sx = work.position.x as f64 / scale;
        let sy = work.position.y as f64 / scale;
        let sw = work.size.width as f64 / scale;
        let sh = work.size.height as f64 / scale;

        let icon_x = match rect.position {
            Position::Physical(p) => p.x as f64 / scale,
            Position::Logical(p) => p.x,
        };
        let icon_y = match rect.position {
            Position::Physical(p) => p.y as f64 / scale,
            Position::Logical(p) => p.y,
        };
        let icon_w = match rect.size {
            Size::Physical(s) => s.width as f64 / scale,
            Size::Logical(s) => s.width,
        };
        let icon_h = match rect.size {
            Size::Physical(s) => s.height as f64 / scale,
            Size::Logical(s) => s.height,
        };

        let width = PANEL_WIDTH.min((sw - SCREEN_EDGE_MARGIN * 2.0).max(MIN_PANEL_WIDTH));
        let height = PREFERRED_HEIGHT.min((sh - SCREEN_EDGE_MARGIN * 2.0).max(MIN_PANEL_HEIGHT));
        let icon_center_x = icon_x + icon_w / 2.0;
        let min_x = sx + SCREEN_EDGE_MARGIN;
        let max_x = (sx + sw - SCREEN_EDGE_MARGIN - width).max(min_x);
        let x = (icon_center_x - width / 2.0).clamp(min_x, max_x);

        let tray_on_bottom = (icon_y + icon_h / 2.0) > (sy + sh / 2.0);
        let y = if tray_on_bottom {
            (icon_y - height - TOP_ANCHOR_GAP).max(sy + SCREEN_EDGE_MARGIN)
        } else {
            (icon_y + icon_h + TOP_ANCHOR_GAP).clamp(sy + SCREEN_EDGE_MARGIN, (sy + sh - SCREEN_EDGE_MARGIN - height).max(sy + SCREEN_EDGE_MARGIN))
        };

        let _ = window.set_size(Size::Logical(LogicalSize::new(width, height)));
        let _ = window.set_position(Position::Logical(LogicalPosition::new(x, y)));
        let caret_x = if tray_on_bottom {
            None
        } else {
            Some((icon_center_x - x).clamp(CARET_EDGE_PAD, (width - CARET_EDGE_PAD).max(CARET_EDGE_PAD)))
        };
        return Some(PopoverAnchor {
            panel_width: width,
            caret_x,
        });
    }

    anchor_window_work_area(window)
}

#[cfg(target_os = "macos")]
mod macos {
    use super::*;
    use objc2_app_kit::{
        NSApplication, NSEvent, NSEventModifierFlags, NSScreen, NSWindow,
        NSWindowCollectionBehavior,
    };
    use objc2_foundation::{MainThreadMarker, NSPoint, NSProcessInfo, NSRect, NSSize, NSString, NSActivityOptions};

    pub fn set_panel_behavior(window: &WebviewWindow, panel: bool) {
        if let Ok(ptr) = window.ns_window() {
            unsafe {
                let ns_window = &*(ptr as *const NSWindow);
                let panel_behavior = NSWindowCollectionBehavior::CanJoinAllSpaces
                    | NSWindowCollectionBehavior::FullScreenAuxiliary
                    | NSWindowCollectionBehavior::IgnoresCycle;
                let mut behavior = ns_window.collectionBehavior();
                behavior.set(panel_behavior, panel);
                ns_window.setCollectionBehavior(behavior);
            }
        }
    }

    pub fn prevent_app_nap() {
        // Keep background SSE listener alive while the panel window is hidden.
        let reason = NSString::from_str("Mantener escucha SSE de Clabe402 en segundo plano");
        let activity = NSProcessInfo::processInfo().beginActivityWithOptions_reason(
            NSActivityOptions::UserInitiatedAllowingIdleSystemSleep,
            &reason,
        );
        std::mem::forget(activity);
    }

    pub fn invalidate_shadow(window: &WebviewWindow) {
        if let Ok(ptr) = window.ns_window() {
            unsafe {
                let ns_window = &*(ptr as *const NSWindow);
                ns_window.invalidateShadow();
            }
        }
    }

    pub fn is_app_active() -> bool {
        let Some(mtm) = MainThreadMarker::new() else {
            return false;
        };
        NSApplication::sharedApplication(mtm).isActive()
    }

    pub fn is_control_pressed() -> bool {
        NSEvent::modifierFlags_class().contains(NSEventModifierFlags::Control)
    }

    fn rect_contains(rect: NSRect, point: NSPoint) -> bool {
        point.x >= rect.origin.x
            && point.x <= rect.origin.x + rect.size.width
            && point.y >= rect.origin.y
            && point.y <= rect.origin.y + rect.size.height
    }

    fn tray_metrics(tray: &TrayIcon) -> Option<(NSRect, f64, NSRect, f64)> {
        let mtm = MainThreadMarker::new()?;
        let data = tray
            .with_inner_tray_icon(move |inner| {
                let mtm = MainThreadMarker::new()?;
                let item = inner.ns_status_item()?;
                let button = item.button(mtm)?;
                let status_window = button.window()?;
                let win_frame = status_window.frame();

                let bounds = button.bounds();
                let icon_rect = if bounds.size.width > 0.0 && bounds.size.height > 0.0 {
                    let in_window = button.convertRect_toView(bounds, None);
                    status_window.convertRectToScreen(in_window)
                } else {
                    win_frame
                };

                let center = NSPoint::new(
                    icon_rect.origin.x + icon_rect.size.width / 2.0,
                    icon_rect.origin.y + icon_rect.size.height / 2.0,
                );
                let screens = NSScreen::screens(mtm);
                let main_screen_h = screens
                    .firstObject()
                    .map(|s| s.frame().size.height)
                    .unwrap_or_else(|| {
                        NSScreen::mainScreen(mtm)
                            .map(|s| s.frame().size.height)
                            .unwrap_or(900.0)
                    });

                let screen = status_window
                    .screen()
                    .or_else(|| {
                        screens
                            .iter()
                            .find(|s| rect_contains(s.frame(), center))
                    })
                    .or_else(|| NSScreen::mainScreen(mtm))?;

                let visible = screen.visibleFrame();
                let anchor_y = if win_frame.size.height > 0.0 {
                    win_frame.origin.y.min(visible.origin.y + visible.size.height)
                } else {
                    visible.origin.y + visible.size.height
                };
                Some((icon_rect, anchor_y, visible, main_screen_h))
            })
            .ok()
            .flatten();
        let _ = mtm;
        data
    }

    pub fn settled_tray_origin(tray: &TrayIcon) -> Option<(i64, i64)> {
        let mtm = MainThreadMarker::new()?;
        let pos = tray
            .with_inner_tray_icon(move |inner| {
                let mtm = MainThreadMarker::new()?;
                let item = inner.ns_status_item()?;
                let button = item.button(mtm)?;
                let status_window = button.window()?;
                let screen = status_window.screen()?;
                let win_frame = status_window.frame();
                let visible = screen.visibleFrame();
                if win_frame.size.width <= 0.0
                    || win_frame.size.height <= 0.0
                    || win_frame.origin.y < visible.origin.y
                {
                    return None;
                }
                let bounds = button.bounds();
                let icon_rect = if bounds.size.width > 0.0 && bounds.size.height > 0.0 {
                    let in_window = button.convertRect_toView(bounds, None);
                    status_window.convertRectToScreen(in_window)
                } else {
                    win_frame
                };
                if icon_rect.origin.y < visible.origin.y || icon_rect.size.width <= 0.0 {
                    return None;
                }
                Some((icon_rect.origin.x.round() as i64, icon_rect.origin.y.round() as i64))
            })
            .ok()
            .flatten();
        let _ = mtm;
        pos
    }

    pub fn is_cursor_over_tray(tray: &TrayIcon) -> bool {
        let mouse = NSEvent::mouseLocation();
        tray_metrics(tray).is_some_and(|(icon_rect, _, _, _)| {
            let expanded = NSRect::new(
                NSPoint::new(icon_rect.origin.x - 4.0, icon_rect.origin.y - 6.0),
                NSSize::new(icon_rect.size.width + 8.0, icon_rect.size.height + 12.0),
            );
            rect_contains(expanded, mouse)
        })
    }

    pub fn anchor_window_macos(window: &WebviewWindow, tray: &TrayIcon) -> Option<PopoverAnchor> {
        let (icon_rect, anchor_y, visible, main_screen_h) = tray_metrics(tray)?;
        let frame = compute_popover_frame(
            icon_rect.origin.x,
            icon_rect.size.width,
            anchor_y,
            visible.origin.x,
            visible.origin.y,
            visible.size.width,
            visible.size.height,
            main_screen_h,
        );

        if let Ok(ptr) = window.ns_window() {
            unsafe {
                let ns_window = &*(ptr as *const NSWindow);
                let target_rect = NSRect::new(
                    NSPoint::new(frame.x, frame.y_bottom),
                    NSSize::new(frame.width, frame.height),
                );
                ns_window.setFrame_display(target_rect, true);
                ns_window.invalidateShadow();
            }
        } else {
            let _ = window.set_size(Size::Logical(LogicalSize::new(frame.width, frame.height)));
            let _ = window.set_position(Position::Logical(LogicalPosition::new(
                frame.x,
                frame.y_top_from_main,
            )));
        }

        Some(PopoverAnchor {
            panel_width: frame.width,
            caret_x: Some(frame.caret_x),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn centers_panel_below_retina_tray_icon() {
        // Retina 1440x900, visible area 0..1440 x 0..870 (30pt menu bar)
        let frame = compute_popover_frame(900.0, 28.0, 870.0, 0.0, 0.0, 1440.0, 870.0, 900.0);
        assert_eq!(frame.width, 396.0);
        assert_eq!(frame.height, 560.0);
        // icon center = 914 -> x = 914 - 198 = 716
        assert!((frame.x - 716.0).abs() < 0.01);
        // y_top = 870 - 1 = 869 -> y_bottom = 309, y_top_from_main = 31
        assert!((frame.y_top_from_main - 31.0).abs() < 0.01);
        assert!((frame.caret_x - 198.0).abs() < 0.01);
    }

    #[test]
    fn clamps_near_right_edge_and_keeps_caret_aligned_to_icon() {
        let frame = compute_popover_frame(1400.0, 26.0, 870.0, 0.0, 0.0, 1440.0, 870.0, 900.0);
        // max_x = 1440 - 8 - 396 = 1036
        assert!((frame.x - 1036.0).abs() < 0.01);
        // icon center = 1413 -> caret_x = 1413 - 1036 = 377 -> clamped to 396 - 26 = 370
        assert!((frame.caret_x - 370.0).abs() < 0.01);

        // Slightly left of extreme edge: caret points directly at icon center
        let frame2 = compute_popover_frame(1380.0, 26.0, 870.0, 0.0, 0.0, 1440.0, 870.0, 900.0);
        assert!((frame2.x - 1036.0).abs() < 0.01);
        // icon center = 1393 -> caret_x = 1393 - 1036 = 357 (< 370)
        assert!((frame2.caret_x - 357.0).abs() < 0.01);
    }

    #[test]
    fn positions_on_external_non_retina_monitor_with_negative_origin() {
        // External monitor at (-1920, -180, 1920, 1050) while main is 900 tall
        let frame = compute_popover_frame(-300.0, 28.0, 870.0, -1920.0, -180.0, 1920.0, 1050.0, 900.0);
        // icon center = -286 -> ideal x = -484 -> max_x = 0 - 8 - 396 = -404 -> fits at -484
        assert!((frame.x - (-484.0)).abs() < 0.01);
        assert!((frame.caret_x - 198.0).abs() < 0.01);
        assert!(frame.x + frame.width <= -SCREEN_EDGE_MARGIN);
    }

    #[test]
    fn clamps_height_on_short_visible_frame() {
        let frame = compute_popover_frame(500.0, 24.0, 480.0, 0.0, 0.0, 800.0, 480.0, 504.0);
        // Available height below menu bar: 480 - 1 - 8 = 471
        assert!((frame.height - 471.0).abs() < 0.01);
        assert!((frame.y_bottom - 8.0).abs() < 0.01);
    }

    #[test]
    fn clamps_scaled_macbook_near_right_edge() {
        // Scaled 1280x800 Retina, visible 0..1280 x 0..770, Kubo next to Control Center at x=1080
        let frame = compute_popover_frame(1080.0, 36.0, 770.0, 0.0, 0.0, 1280.0, 770.0, 800.0);
        // max_x = 1280 - 8 - 396 = 876
        assert!((frame.x - 876.0).abs() < 0.01);
        // icon center = 1098 -> caret_x = 1098 - 876 = 222 (centered directly on icon!)
        assert!((frame.caret_x - 222.0).abs() < 0.01);
    }
}
