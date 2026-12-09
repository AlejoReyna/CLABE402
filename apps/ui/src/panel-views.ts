export type PanelViewId = "companion" | "recharge" | "connect";

export interface PanelViewDefinition {
  id: PanelViewId;
  label: string;
  icon: string;
  render: () => string;
}

export interface PanelViewController {
  getActive: () => PanelViewId;
  setActive: (next: PanelViewId, options?: { focusTab?: boolean; instant?: boolean }) => void;
  setBadge: (id: PanelViewId, visible: boolean) => void;
}

export function renderPanelTabs(views: readonly PanelViewDefinition[], active: PanelViewId): string {
  const tabs = views.map((view) => {
    const selected = view.id === active;
    return `<button type="button" role="tab" id="tab-${view.id}" class="view-tab"
      aria-selected="${selected}" aria-controls="view-${view.id}" data-view="${view.id}"
      tabindex="${selected ? "0" : "-1"}">
      <span class="view-tab-icon" aria-hidden="true">${view.icon}</span>
      <span>${view.label}</span>
      <span class="view-tab-badge" data-badge-for="${view.id}" aria-hidden="true" hidden></span>
    </button>`;
  }).join("");

  return `<div class="view-tabs-bar">
    <div class="view-tabs" role="tablist" aria-label="Vistas del companion">
      ${tabs}
    </div>
  </div>`;
}

export function renderPanelStage(views: readonly PanelViewDefinition[], active: PanelViewId): string {
  const panels = views.map((view) => {
    const selected = view.id === active;
    return `<div id="view-${view.id}" class="panel-view" role="tabpanel" aria-labelledby="tab-${view.id}"
      data-view="${view.id}" data-active="${selected}" ${selected ? "" : "hidden"}>
      ${view.render()}
    </div>`;
  }).join("");

  return `<main class="shell view-stage" id="view-stage">${panels}</main>`;
}

export function createPanelViewController(
  views: readonly PanelViewDefinition[],
  initial: PanelViewId,
  reducedMotion: () => boolean,
): PanelViewController {
  const order = views.map((view) => view.id);
  let active: PanelViewId = initial;

  const tabs = new Map<PanelViewId, HTMLButtonElement>();
  const panels = new Map<PanelViewId, HTMLElement>();
  const badges = new Map<PanelViewId, HTMLElement>();

  for (const view of views) {
    const tab = document.getElementById("tab-" + view.id) as HTMLButtonElement | null;
    const panel = document.getElementById("view-" + view.id);
    const badge = document.querySelector<HTMLElement>(`[data-badge-for="${view.id}"]`);
    if (tab) tabs.set(view.id, tab);
    if (panel) panels.set(view.id, panel);
    if (badge) badges.set(view.id, badge);
  }

  const setActive = (next: PanelViewId, options?: { focusTab?: boolean; instant?: boolean }) => {
    if (!order.includes(next)) return;
    const previous = active;
    const changed = previous !== next;
    const direction = order.indexOf(next) >= order.indexOf(previous) ? "next" : "prev";
    // If focus sits inside the panel we are about to hide, move it to the new tab instead of dropping it on <body>.
    const focusWasInPrevious = changed && Boolean(panels.get(previous)?.contains(document.activeElement));
    active = next;

    for (const id of order) {
      const selected = id === next;
      const tab = tabs.get(id);
      if (tab) {
        tab.setAttribute("aria-selected", String(selected));
        tab.tabIndex = selected ? 0 : -1;
      }
      const panel = panels.get(id);
      if (panel) {
        panel.hidden = !selected;
        panel.dataset.active = String(selected);
        panel.classList.remove("view-enter-next", "view-enter-prev");
        if (selected && changed && !options?.instant && !reducedMotion()) {
          // Restart the CSS transition animation cleanly when switching tabs.
          void panel.offsetWidth;
          panel.classList.add(direction === "next" ? "view-enter-next" : "view-enter-prev");
        }
      }
    }

    if (options?.focusTab || focusWasInPrevious) {
      tabs.get(next)?.focus();
    }
  };

  for (const [index, id] of order.entries()) {
    const tab = tabs.get(id);
    if (!tab) continue;
    tab.addEventListener("click", () => setActive(id));
    tab.addEventListener("keydown", (event) => {
      let targetIndex: number | null = null;
      if (event.key === "ArrowRight") targetIndex = (index + 1) % order.length;
      else if (event.key === "ArrowLeft") targetIndex = (index - 1 + order.length) % order.length;
      else if (event.key === "Home") targetIndex = 0;
      else if (event.key === "End") targetIndex = order.length - 1;
      if (targetIndex === null) return;
      event.preventDefault();
      setActive(order[targetIndex]!, { focusTab: true });
    });
  }

  return {
    getActive: () => active,
    setActive,
    setBadge: (id, visible) => {
      const badge = badges.get(id);
      if (badge) badge.hidden = !visible;
    },
  };
}
