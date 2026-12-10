#[cfg(target_os = "linux")]
mod linux_tray;
mod client_config;
mod popover;

use std::sync::atomic::Ordering;
#[cfg(not(target_os = "linux"))]
use std::time::{Duration, Instant};

#[cfg(not(target_os = "linux"))]
use popover::{is_app_active, is_control_pressed, is_cursor_over_tray};
use popover::{hide_panel, show_panel, PopoverAnchor, PopoverState};
#[cfg(not(target_os = "linux"))]
use popover::toggle_panel;
#[cfg(not(target_os = "linux"))]
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter,
};
use tauri::{AppHandle, Manager, WindowEvent};

#[tauri::command]
fn get_popover_anchor(state: tauri::State<'_, PopoverState>) -> Option<PopoverAnchor> {
    state.last_anchor.lock().ok().and_then(|guard| *guard)
}

#[tauri::command]
fn hide_popover(app: AppHandle) {
    hide_panel(&app);
}

#[tauri::command]
fn set_native_select_open(state: tauri::State<'_, PopoverState>, open: bool) {
    state.select_open.store(open, Ordering::SeqCst);
}

/// Conectar tab: read one of the fixed coding-app config files (None when it does not exist yet).
#[tauri::command]
fn read_client_config(target: String) -> Result<Option<String>, String> {
    let target = client_config::Target::parse(&target).ok_or("Destino desconocido.")?;
    client_config::read(target, &client_config::home_dir()?)
}

/// Conectar tab: write one of the fixed coding-app config files, keeping a backup of the original.
#[tauri::command]
fn write_client_config(target: String, content: String) -> Result<String, String> {
    let target = client_config::Target::parse(&target).ok_or("Destino desconocido.")?;
    let home = client_config::home_dir()?;
    let path = client_config::write(target, &home, &content)?;
    Ok(match path.strip_prefix(&home) {
        Ok(relative) => format!("~/{}", relative.display()),
        Err(_) => path.display().to_string(),
    })
}

#[tauri::command]
fn get_desktop_view(state: tauri::State<'_, PopoverState>) -> bool {
    state.desktop_view.load(Ordering::SeqCst)
}

#[tauri::command]
fn set_desktop_view(app: AppHandle, desktop: bool) -> Result<(), String> {
    popover::set_desktop_view(&app, desktop).map_err(|error| error.to_string())
}

#[cfg(target_os = "macos")]
fn open_tray_context_menu(app: &AppHandle, tray: &tauri::tray::TrayIcon) {
    let state = app.state::<PopoverState>();
    let was_visible = app
        .get_webview_window("main")
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);
    let menu_gen = state.menu_action_generation.load(Ordering::SeqCst);
    state.blur_generation.fetch_add(1, Ordering::SeqCst);
    state.context_menu_open.store(true, Ordering::SeqCst);
    let _ = tray.show_menu();
    state.context_menu_open.store(false, Ordering::SeqCst);

    if !was_visible {
        return;
    }

    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(80));
        let target = handle.clone();
        let _ = handle.run_on_main_thread(move || {
            let state = target.state::<PopoverState>();
            if state.desktop_view.load(Ordering::SeqCst)
                || state.context_menu_open.load(Ordering::SeqCst)
                || state.menu_action_generation.load(Ordering::SeqCst) != menu_gen
            {
                return;
            }
            if let Some(window) = target.get_webview_window("main") {
                if window.is_visible().unwrap_or(false)
                    && !window.is_focused().unwrap_or(false)
                    && !is_app_active()
                {
                    hide_panel(&target);
                }
            }
        });
    });
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || {
                if handle.try_state::<PopoverState>().is_some() {
                    show_panel(&handle);
                }
            });
        }))
        .plugin(tauri_plugin_notification::init())
        .invoke_handler(tauri::generate_handler![
            get_popover_anchor,
            hide_popover,
            set_native_select_open,
            get_desktop_view,
            set_desktop_view,
            read_client_config,
            write_client_config
        ])
        .setup(|app| {
            #[cfg(not(target_os = "linux"))]
            {
                let toggle =
                    MenuItem::with_id(app, "toggle", "Mostrar / Ocultar", true, None::<&str>)?;
                let switch_view =
                    MenuItem::with_id(app, "switch-view", "Cambiar vista", true, None::<&str>)?;
                let recharge =
                    MenuItem::with_id(app, "recharge", "Recargar $20 MXN", true, None::<&str>)?;
                let quit = MenuItem::with_id(app, "quit", "Salir", true, None::<&str>)?;
                let menu = Menu::with_items(app, &[&toggle, &switch_view, &recharge, &quit])?;
                let builder = TrayIconBuilder::new();
                // macOS: monochrome template glyph so the menu bar tints it white/black with the theme.
                #[cfg(target_os = "macos")]
                let builder =
                    builder.icon_templated(tauri::include_image!("icons/tray-template.png"));
                #[cfg(not(target_os = "macos"))]
                let builder = builder.icon(
                    app.default_window_icon()
                        .cloned()
                        .ok_or("Missing Clabe402 icon")?,
                );
                let builder = builder
                    .tooltip("Clabe402")
                    .menu(&menu)
                    .show_menu_on_left_click(false)
                    .on_menu_event(|app, event| {
                        let state = app.state::<PopoverState>();
                        state.menu_action_generation.fetch_add(1, Ordering::SeqCst);
                        match event.id.as_ref() {
                            "toggle" => toggle_panel(app),
                            "recharge" => {
                                show_panel(app);
                                let _ = app.emit_to("main", "tray-recharge", ());
                            }
                            "switch-view" => {
                                let desktop = !state.desktop_view.load(Ordering::SeqCst);
                                let _ = popover::set_desktop_view(app, desktop);
                            }
                            "quit" => app.exit(0),
                            _ => {}
                        }
                    })
                    .on_tray_icon_event(|tray, event| {
                        let app = tray.app_handle();
                        let state = app.state::<PopoverState>();
                        match event {
                            TrayIconEvent::Click {
                                button: MouseButton::Left,
                                button_state: MouseButtonState::Down,
                                ..
                            } => {
                                if is_control_pressed() {
                                    #[cfg(target_os = "macos")]
                                    open_tray_context_menu(app, tray);
                                    return;
                                }
                                state.blur_generation.fetch_add(1, Ordering::SeqCst);
                                let was_visible = app
                                    .get_webview_window("main")
                                    .and_then(|w| w.is_visible().ok())
                                    .unwrap_or(false);
                                if let Ok(mut pending) = state.pending_tray_down.lock() {
                                    *pending = Some((Instant::now(), was_visible));
                                }
                            }
                            TrayIconEvent::Click {
                                button: MouseButton::Left,
                                button_state: MouseButtonState::Up,
                                ..
                            } => {
                                if is_control_pressed() {
                                    return;
                                }
                                let pending = state
                                    .pending_tray_down
                                    .lock()
                                    .ok()
                                    .and_then(|mut guard| guard.take());
                                if state.desktop_view.load(Ordering::SeqCst) {
                                    let _ = popover::set_desktop_view(app, false);
                                    return;
                                }
                                let was_visible = pending
                                    .filter(|(at, _)| at.elapsed() < Duration::from_secs(2))
                                    .map(|(_, visible)| visible)
                                    .unwrap_or_else(|| {
                                        app.get_webview_window("main")
                                            .and_then(|w| w.is_visible().ok())
                                            .unwrap_or(false)
                                    });
                                if was_visible {
                                    hide_panel(app);
                                } else {
                                    show_panel(app);
                                }
                            }
                            #[cfg(target_os = "macos")]
                            TrayIconEvent::Click {
                                button: MouseButton::Right,
                                button_state: MouseButtonState::Down,
                                ..
                            } => {
                                open_tray_context_menu(app, tray);
                            }
                            _ => {}
                        }
                    });

                #[cfg(target_os = "macos")]
                let builder = builder
                    .autosave_name("mx.refill.companion.tray")
                    .show_menu_on_right_click(false);

                let tray = builder.build(app)?;
                app.manage(PopoverState::new(tray));
            }

            #[cfg(target_os = "linux")]
            {
                let tray = linux_tray::spawn_linux_tray(app.handle());
                app.manage(PopoverState::new(tray));
            }

            if let Some(window) = app.get_webview_window("main") {
                popover::initialize_platform(app.handle(), &window);
            }
            popover::schedule_startup_show(app.handle().clone());
            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                hide_panel(window.app_handle());
            }
            WindowEvent::Focused(true) => {
                let state = window.app_handle().state::<PopoverState>();
                state.blur_generation.fetch_add(1, Ordering::SeqCst);
                state.select_open.store(false, Ordering::SeqCst);
            }
            WindowEvent::Focused(false) => {
                // On Linux (Wayland/Wayfire/XWayland), newly shown windows frequently lose focus
                // on startup and global cursor/tray geometry isn't exposed, so auto-hiding on blur
                // makes the panel vanish immediately. Users hide via close/hide button, Esc, or tray.
                #[cfg(not(target_os = "linux"))]
                {
                    let app = window.app_handle();
                    let state = app.state::<PopoverState>();
                    if state.desktop_view.load(Ordering::SeqCst)
                        || state.context_menu_open.load(Ordering::SeqCst)
                    {
                        return;
                    }
                    let shown_recently = state
                        .last_shown_at
                        .lock()
                        .ok()
                        .and_then(|guard| *guard)
                        .is_some_and(|at| at.elapsed() < Duration::from_millis(220));
                    if shown_recently && is_app_active() {
                        return;
                    }
                    if state.select_open.load(Ordering::SeqCst) && is_app_active() {
                        return;
                    }
                    let tray_click_active = state
                        .pending_tray_down
                        .lock()
                        .ok()
                        .and_then(|guard| *guard)
                        .is_some_and(|(at, _)| at.elapsed() < Duration::from_secs(1));
                    if tray_click_active {
                        return;
                    }

                    if is_cursor_over_tray(&state.tray) {
                        let generation = state.blur_generation.fetch_add(1, Ordering::SeqCst) + 1;
                        let handle = app.clone();
                        std::thread::spawn(move || {
                            std::thread::sleep(Duration::from_millis(140));
                            let target = handle.clone();
                            let _ = handle.run_on_main_thread(move || {
                                let state = target.state::<PopoverState>();
                                if state.blur_generation.load(Ordering::SeqCst) != generation {
                                    return;
                                }
                                let down_active = state
                                    .pending_tray_down
                                    .lock()
                                    .ok()
                                    .and_then(|guard| *guard)
                                    .is_some_and(|(at, _)| at.elapsed() < Duration::from_secs(1));
                                if down_active || state.context_menu_open.load(Ordering::SeqCst) {
                                    return;
                                }
                                if let Some(win) = target.get_webview_window("main") {
                                    if win.is_visible().unwrap_or(false)
                                        && !win.is_focused().unwrap_or(false)
                                    {
                                        hide_panel(&target);
                                    }
                                }
                            });
                        });
                    } else {
                        hide_panel(app);
                    }
                }
            }
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("Clabe402 could not start")
        .run(|_app, _event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = _event {
                show_panel(_app);
            }
        });
}
