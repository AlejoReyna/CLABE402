export const native = "__TAURI_INTERNALS__" in window;

export type PopoverAnchor = {
  panelWidth: number;
  caretX: number | null;
};

export async function hidePanel() {
  if (!native) return;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("hide_popover");
  } catch {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().hide().catch(console.error);
  }
}

export async function setupNative(onRecharge: () => void, onAnchor?: (anchor: PopoverAnchor) => void) {
  if (!native) return;
  const [{ invoke }, { listen }] = await Promise.all([
    import("@tauri-apps/api/core"),
    import("@tauri-apps/api/event"),
  ]);

  document.querySelector("#hide-window")?.addEventListener("click", () => {
    void hidePanel();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (document.querySelector("dialog[open]")) return;
    event.preventDefault();
    void hidePanel();
  });

  const setSelectOpen = (open: boolean) => {
    void invoke("set_native_select_open", { open }).catch(() => undefined);
  };

  document.addEventListener("pointerdown", (event) => {
    if (event.target instanceof HTMLSelectElement) setSelectOpen(true);
  }, true);

  document.addEventListener("keydown", (event) => {
    if (!(event.target instanceof HTMLSelectElement)) return;
    if (event.key === " " || event.key === "Enter" || event.key === "ArrowDown" || event.key === "ArrowUp") {
      setSelectOpen(true);
    }
  }, true);

  document.addEventListener("change", (event) => {
    if (event.target instanceof HTMLSelectElement) setSelectOpen(false);
  }, true);

  document.addEventListener("blur", (event) => {
    if (event.target instanceof HTMLSelectElement) setSelectOpen(false);
  }, true);

  await listen("tray-recharge", onRecharge);
  if (onAnchor) {
    await listen<PopoverAnchor>("popover-anchor", (event) => onAnchor(event.payload));
    const currentAnchor = await invoke<PopoverAnchor | null>("get_popover_anchor").catch(() => null);
    if (currentAnchor) onAnchor(currentAnchor);
  }
}

export async function notification(title: string, body: string) {
  if (!native) return;
  const plugin = await import("@tauri-apps/plugin-notification");
  if (await plugin.isPermissionGranted() || await plugin.requestPermission() === "granted") {
    plugin.sendNotification({ title, body });
  }
}
