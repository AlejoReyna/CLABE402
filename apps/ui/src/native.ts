export const native = "__TAURI_INTERNALS__" in window;

export async function setupNative(onRecharge: () => void) {
  if (!native) return;
  const [{ getCurrentWindow }, { listen }] = await Promise.all([
    import("@tauri-apps/api/window"), import("@tauri-apps/api/event"),
  ]);
  const current = getCurrentWindow();
  document.querySelector("#hide-window")?.addEventListener("click", () => void current.hide().catch(console.error));
  await listen("tray-recharge", onRecharge);
}

export async function notification(title: string, body: string) {
  if (!native) return;
  const plugin = await import("@tauri-apps/plugin-notification");
  if (await plugin.isPermissionGranted() || await plugin.requestPermission() === "granted") {
    plugin.sendNotification({ title, body });
  }
}
