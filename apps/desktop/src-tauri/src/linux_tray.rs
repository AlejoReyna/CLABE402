use std::sync::atomic::Ordering;

use ksni::blocking::{Handle, TrayMethods};
use ksni::{Icon, MenuItem, Tray};
use tauri::{AppHandle, Emitter, Manager};

use crate::popover::{self, show_panel, toggle_panel, PopoverState};

pub struct LinuxTrayHandle {
    handle: Handle<RefillTray>,
}

impl Drop for LinuxTrayHandle {
    fn drop(&mut self) {
        let _ = self.handle.shutdown();
    }
}

struct RefillTray {
    app: AppHandle,
    icon: Icon,
}

fn rgba_to_argb_icon(width: u32, height: u32, rgba: &[u8]) -> Icon {
    let mut data = rgba.to_vec();
    for pixel in data.chunks_exact_mut(4) {
        pixel.rotate_right(1);
    }
    Icon {
        width: width as i32,
        height: height as i32,
        data,
    }
}

impl Tray for RefillTray {
    fn id(&self) -> String {
        "mx.refill.companion".into()
    }

    fn title(&self) -> String {
        "Clabe402".into()
    }

    fn icon_pixmap(&self) -> Vec<Icon> {
        vec![self.icon.clone()]
    }

    fn activate(&mut self, _x: i32, _y: i32) {
        let app = self.app.clone();
        let _ = self.app.run_on_main_thread(move || {
            toggle_panel(&app);
        });
    }

    fn menu(&self) -> Vec<MenuItem<Self>> {
        use ksni::menu::StandardItem;
        vec![
            StandardItem {
                label: "Mostrar / Ocultar".into(),
                activate: Box::new(|this: &mut Self| {
                    let app = this.app.clone();
                    let _ = this.app.run_on_main_thread(move || {
                        toggle_panel(&app);
                    });
                }),
                ..Default::default()
            }
            .into(),
            StandardItem {
                label: "Cambiar vista".into(),
                activate: Box::new(|this: &mut Self| {
                    let app = this.app.clone();
                    let _ = this.app.run_on_main_thread(move || {
                        let state = app.state::<PopoverState>();
                        let desktop = !state.desktop_view.load(Ordering::SeqCst);
                        let _ = popover::set_desktop_view(&app, desktop);
                    });
                }),
                ..Default::default()
            }
            .into(),
            StandardItem {
                label: "Recargar $20 MXN".into(),
                activate: Box::new(|this: &mut Self| {
                    let app = this.app.clone();
                    let _ = this.app.run_on_main_thread(move || {
                        show_panel(&app);
                        let _ = app.emit_to("main", "tray-recharge", ());
                    });
                }),
                ..Default::default()
            }
            .into(),
            StandardItem {
                label: "Salir".into(),
                activate: Box::new(|this: &mut Self| {
                    this.app.exit(0);
                }),
                ..Default::default()
            }
            .into(),
        ]
    }
}

pub fn spawn_linux_tray(app: &AppHandle) -> Option<LinuxTrayHandle> {
    let icon = app.default_window_icon()?;
    let tray_icon = rgba_to_argb_icon(icon.width(), icon.height(), icon.rgba());
    let tray = RefillTray {
        app: app.clone(),
        icon: tray_icon,
    };
    match tray.assume_sni_available(true).spawn() {
        Ok(handle) => Some(LinuxTrayHandle { handle }),
        Err(error) => {
            eprintln!("Clabe402: could not register Linux SNI tray icon: {error}");
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_rgba_pixels_to_network_order_argb() {
        let icon = rgba_to_argb_icon(2, 1, &[0x11, 0x22, 0x33, 0xFF, 0xAA, 0xBB, 0xCC, 0x00]);
        assert_eq!(icon.width, 2);
        assert_eq!(icon.height, 1);
        assert_eq!(icon.data, vec![0xFF, 0x11, 0x22, 0x33, 0x00, 0xAA, 0xBB, 0xCC]);
    }
}
