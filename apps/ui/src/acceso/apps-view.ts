import { modelListSchema, publicConfigSchema } from "@refillmx/shared";
import { cliConfig } from "./cli-config";
import "./apps-view.css";

const apps = [
  {
    id: "opencode", name: "opencode", file: "~/.config/opencode/opencode.json", format: "TUI / JSON",
    title: "Registra el proveedor",
    note: "En OpenCode 2, agrega clabe402 a providers en tu archivo global (JSON o JSONC). Si ya existe, conserva los demás ajustes.",
    prompt: "provider / ",
    provider: "OpenCode",
    reset: "Cierra OpenCode y quita solo la entrada clabe402 de providers. Abre OpenCode y abre el selector de modelos para volver a elegir tu modelo habitual si se guardó la última selección.",
  },
  {
    id: "claude", name: "claude", file: "Variables de sesión", format: "CLI / Messages",
    title: "Abre una sesión con Clabe402",
    note: "Pega el bloque completo en Bash o Zsh. Las variables del gateway se aplican durante esa sesión de Claude Code.",
    prompt: "✻  claude / ",
    provider: "Anthropic",
    reset: "Sal con /exit. El bloque se ejecuta en un subshell y al salir recuperas tu entorno. Abre Claude Code y usa /login si te pide autenticarte con Anthropic.",
  },
  {
    id: "codex", name: "codex", file: "~/.codex/clabe402.config.toml", format: "CLI / Responses",
    title: "Guarda el perfil TOML",
    note: "Crea un archivo de perfil junto a config.toml (en $CODEX_HOME si lo definiste). Luego abre Codex con ese perfil.",
    prompt: "›  clabe402 / ",
    provider: "OpenAI",
    reset: "Sal de Codex y vuelve a abrirlo con el comando de abajo. Al omitir -p clabe402, Codex carga tu config.toml habitual. Usa codex login si te pide iniciar sesión con OpenAI. Puedes borrar clabe402.config.toml si ya no usarás el perfil.",
  },
  {
    id: "grok", name: "grok", file: "~/.grok/config.toml", format: "CLI / Chat Completions",
    title: "Agrega el modelo de Clabe402",
    note: "Agrega este bloque al archivo de Grok Build. Si definiste $GROK_HOME, usa el config.toml de ese directorio. Conserva tus demás ajustes.",
    prompt: "grok ❯ ",
    provider: "SpaceXAI",
    reset: "Sal de la sesión y abre Grok sin --model clabe402 para usar tu modelo habitual. Puedes quitar el bloque [model.clabe402] para retirarlo del selector. Usa grok login si te pide iniciar sesión.",
  },
] as const;

const mask = "••••••••••••";
const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

/** The one command each tab shows once the npm package is out: no `$`, no key, no trailing newline. */
export const quickCommand = (app: string) => `npx clabe402 ${app}`;

export function mountAppsView(storedKey: () => string | undefined, onReturn: () => void) {
  const view = get("apps-view");
  const access = get("early-access-view");
  const toggle = get<HTMLButtonElement>("apps-toggle");
  const eye = get<HTMLButtonElement>("apps-key-toggle");
  const copyKey = get<HTMLButtonElement>("apps-key-copy");
  const terminal = get("apps-terminal");
  const swipe = get("apps-swipe");
  const status = get("apps-session-status");
  const tabs = [...view.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  const dots = [...get("apps-dots").querySelectorAll("button")];
  const copyButtons = [...view.querySelectorAll<HTMLButtonElement>("[data-copy]")];
  const origin = location.origin;
  let selected = 0;
  let key = "";
  let model: ReturnType<typeof modelListSchema.parse>["data"][number] | undefined;
  let revealed = false;
  let request: AbortController | undefined;
  let motion: Animation | undefined;
  let toastTimer = 0;
  // Off until the server says the package is published (CLI_NPX_ENABLED); the manual setup stays either way.
  let quick = false;
  let configLoaded = false;
  const manual = get<HTMLDetailsElement>("apps-manual");
  const intro = view.querySelector(".apps-intro p")!;
  const manualIntro = intro.textContent ?? "";

  // The npx command only exists on the page once the package is published, not even hidden.
  function renderQuickCommand() {
    get("apps-quick-code").textContent = quick ? quickCommand(apps[selected]!.id) : "";
    get("apps-quick-copy").setAttribute("aria-label", `Copiar el comando de ${tabs[selected]!.textContent}`);
  }

  function renderMode() {
    renderQuickCommand();
    get("apps-quick").hidden = !quick;
    manual.classList.toggle("is-flat", !quick);
    if (!quick) manual.open = true;
    intro.textContent = quick
      ? "Usa tu saldo de Clabe402 en tu CLI. Elige una app y copia su comando."
      : manualIntro;
  }

  async function loadConfig() {
    if (configLoaded) return;
    try {
      const response = await fetch("/v1/public/config", { credentials: "omit" });
      const config = publicConfigSchema.safeParse(response.ok ? await response.json() : null);
      if (!config.success) return;
      configLoaded = true;
      if (config.data.cli_npx === true && !quick) {
        quick = true;
        manual.open = false;
        renderMode();
      }
    } catch {
      // Without the flag the page keeps the manual setup, which works today.
    }
  }

  function renderSnippets() {
    const displayKey = key ? (revealed ? key : mask) : "—";
    const snippets = cliConfig(origin, model?.id ?? "MODELO_ACTIVO", key ? displayKey : mask,
      model?.max_output_tokens ?? 2048, model?.context_length)[selected]!;
    get("apps-key-display").textContent = displayKey;
    eye.disabled = copyKey.disabled = !key;
    eye.setAttribute("aria-label", revealed ? "Ocultar API Key" : "Mostrar API Key");
    eye.setAttribute("aria-pressed", String(revealed));
    get("apps-setup-code").textContent = snippets.setup;
    get("apps-run-code").textContent = snippets.run;
    get("apps-reset-code").textContent = snippets.reset;
    for (const button of copyButtons) button.disabled = button.dataset.copy !== "reset" && !model;
  }

  function renderTab(direction = 0) {
    const app = apps[selected]!;
    terminal.dataset.app = app.id;
    terminal.setAttribute("aria-labelledby", tabs[selected]!.id);
    get("apps-terminal-name").textContent = app.name;
    get("apps-terminal-file").textContent = app.file;
    get("apps-terminal-format").textContent = app.format;
    get("apps-setup-title").textContent = app.title;
    get("apps-setup-note").textContent = app.note;
    get("apps-prompt").textContent = app.prompt + (model?.id ?? "Modelo de Clabe402");
    get("apps-run").hidden = app.id === "claude";
    get("apps-reset-provider").textContent = app.provider;
    get("apps-reset-note").textContent = app.reset;
    get("apps-endpoint").textContent = origin + (app.id === "claude" ? "" : "/v1");
    renderQuickCommand();
    get("apps-tab-pill").style.setProperty("--active-tab", String(selected));
    tabs.forEach((tab, index) => {
      const active = index === selected;
      tab.tabIndex = active ? 0 : -1;
      tab.setAttribute("aria-selected", String(active));
      dots[index]!.setAttribute("aria-current", String(active));
    });
    renderSnippets();
    if (direction) {
      get<HTMLDetailsElement>("apps-reset").open = false;
      motion?.cancel();
      if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
        motion = terminal.animate([{ opacity: 0.35, transform: `translateX(${direction * 24}px)` },
          { opacity: 1, transform: "translateX(0)" }], { duration: 270, easing: "cubic-bezier(.05,.7,.1,1)" });
      }
    }
  }

  function select(index: number, direction = Math.sign(index - selected)) {
    const next = (index + apps.length) % apps.length;
    if (next === selected) return;
    selected = next;
    renderTab(direction);
  }

  async function loadSession() {
    request?.abort();
    const currentKey = storedKey();
    const loading = new AbortController();
    request = loading;
    key = "";
    model = undefined;
    revealed = false;
    status.textContent = currentKey
      ? "Verificando tu clave y el modelo del gateway…"
      : "Activa tu acceso anticipado en este navegador para obtener tu API Key.";
    renderTab();
    if (!currentKey) return;
    const options: RequestInit = {
      headers: { Authorization: "Bearer " + currentKey }, credentials: "omit", signal: loading.signal,
    };
    try {
      const [account, catalog] = await Promise.all([
        fetch("/v1/account/balance", options), fetch("/v1/models", options),
      ]);
      if (loading.signal.aborted) return;
      if ([account.status, catalog.status].some((code) => code === 401 || code === 403)) {
        status.textContent = "Tu clave ya no da acceso. Vuelve a Acceso Anticipado para revisar tu sesión.";
        return;
      }
      if (!account.ok || !catalog.ok) throw new Error();
      const primary = modelListSchema.parse(await catalog.json()).data[0];
      if (loading.signal.aborted) return;
      if (!primary) throw new Error();
      key = currentKey;
      model = primary;
      status.textContent = "";
      renderTab();
    } catch {
      if (!loading.signal.aborted) status.textContent = "No pudimos consultar el gateway. Vuelve a abrir esta vista para reintentar.";
    }
  }

  async function copy(value: string, message: string) {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      message = "No se pudo copiar. Revisa el permiso del portapapeles.";
    }
    if (view.hidden) return;
    get("apps-toast").textContent = message;
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => { get("apps-toast").textContent = ""; }, 2500);
  }

  toggle.addEventListener("click", () => {
    const opening = view.hidden;
    access.hidden = opening;
    view.hidden = !opening;
    toggle.setAttribute("aria-expanded", String(opening));
    toggle.querySelector("[data-toggle-label]")!.textContent = opening ? "Volver a acceso anticipado" : "Configurar en otra app";
    toggle.firstElementChild!.textContent = opening ? "←" : "↗";
    if (opening) {
      void loadConfig();
      void loadSession();
      get("apps-title").focus();
    } else {
      request?.abort();
      key = "";
      revealed = false;
      renderSnippets();
      get("apps-toast").textContent = "";
      onReturn();
      toggle.focus();
    }
    window.scrollTo(0, 0);
  });

  eye.addEventListener("click", () => {
    revealed = !revealed;
    renderSnippets();
  });
  get("apps-quick-copy").addEventListener("click", () => {
    void copy(quickCommand(apps[selected]!.id), "Comando copiado.");
  });
  copyKey.addEventListener("click", () => { if (key) void copy(key, "API Key copiada."); });
  for (const button of copyButtons) {
    button.addEventListener("click", () => {
      const part = button.dataset.copy as "setup" | "run" | "reset";
      if (part !== "reset" && !model) return;
      const snippet = cliConfig(origin, model?.id ?? "", key, model?.max_output_tokens ?? 2048, model?.context_length)[selected]![part];
      void copy(snippet, "Configuración copiada.");
    });
  }
  tabs.forEach((tab, index) => tab.addEventListener("click", () => select(index)));
  dots.forEach((dot, index) => dot.addEventListener("click", () => select(index)));
  get("apps-prev").addEventListener("click", () => select(selected - 1));
  get("apps-next").addEventListener("click", () => select(selected + 1));
  get("apps-tabs").addEventListener("keydown", (event) => {
    const next = { ArrowRight: selected + 1, ArrowLeft: selected - 1, Home: 0, End: apps.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    select(next);
    tabs[selected]!.focus();
  });

  let gesture: { id: number; x: number; y: number } | undefined;
  swipe.addEventListener("pointerdown", (event) => {
    const target = event.target as Element;
    if (!event.isPrimary || event.button !== 0 || target.closest("button, summary") ||
      (event.pointerType === "mouse" && target.closest("pre"))) return;
    gesture = { id: event.pointerId, x: event.clientX, y: event.clientY };
  });
  swipe.addEventListener("pointercancel", () => { gesture = undefined; });
  swipe.addEventListener("pointerleave", () => { gesture = undefined; });
  swipe.addEventListener("pointerup", (event) => {
    if (gesture?.id !== event.pointerId) return;
    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    gesture = undefined;
    if (Math.abs(dx) >= 50 && Math.abs(dx) > Math.abs(dy) * 1.4) select(selected - Math.sign(dx));
  });

  const syncSession = () => { if (!view.hidden) void loadSession(); };
  addEventListener("storage", (event) => {
    if ([null, "rfl.k", "refillmx-key"].includes(event.key)) syncSession();
  });
  return syncSession;
}
