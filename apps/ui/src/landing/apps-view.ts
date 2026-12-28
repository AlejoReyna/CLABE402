import { modelListSchema, publicConfigSchema } from "@refillmx/shared";
import { cliConfig } from "../acceso/cli-config";
import { t } from "./language";
import type { CatalogModel } from "./pesos-to-tokens";

const apps = [
  {
    id: "opencode",
    name: "opencode",
    file: "~/.config/opencode/opencode.json",
    format: "TUI / JSON",
    title: t("Registra el proveedor", "Register the provider"),
    note: t(
      "En OpenCode 2, agrega clabe402 a providers en tu archivo global (JSON o JSONC). Si ya existe, conserva los demás ajustes.",
      "In OpenCode 2, add clabe402 to providers in your global file (JSON or JSONC). If the file already exists, keep your other settings.",
    ),
    prompt: "provider / ",
    provider: "OpenCode",
    reset: t(
      "Cierra OpenCode y quita solo la entrada clabe402 de providers. Abre OpenCode y elige tu modelo habitual en el selector.",
      "Close OpenCode and remove only the clabe402 entry from providers. Open OpenCode and pick your usual model in the selector.",
    ),
  },
  {
    id: "claude",
    name: "claude",
    file: t("Variables de sesión", "Session variables"),
    format: "CLI / Messages",
    title: t("Abre una sesión con Clabe402", "Open a session with Clabe402"),
    note: t(
      "Pega el bloque completo en Bash o Zsh. Las variables del gateway se aplican solo durante esa sesión de Claude Code.",
      "Paste the whole block into Bash or Zsh. The gateway variables apply only during that Claude Code session.",
    ),
    prompt: "✻  claude / ",
    provider: "Anthropic",
    reset: t(
      "Sal con /exit. El bloque se ejecuta en un subshell y al salir recuperas tu entorno habitual. Usa /login si te pide autenticarte con Anthropic.",
      "Leave with /exit. The block runs in a subshell, so you get your usual environment back when it ends. Use /login if it asks you to authenticate with Anthropic.",
    ),
  },
  {
    id: "codex",
    name: "codex",
    file: "~/.codex/clabe402.config.toml",
    format: "CLI / Responses",
    title: t("Guarda el perfil TOML", "Save the TOML profile"),
    note: t(
      "Crea un archivo de perfil junto a config.toml (en $CODEX_HOME si lo definiste). Luego abre Codex con ese perfil.",
      "Create a profile file next to config.toml (in $CODEX_HOME if you set it). Then open Codex with that profile.",
    ),
    prompt: "›  clabe402 / ",
    provider: "OpenAI",
    reset: t(
      "Sal de Codex y vuelve a abrirlo sin -p clabe402 para cargar tu config.toml habitual. Puedes borrar clabe402.config.toml cuando quieras.",
      "Quit Codex and open it again without -p clabe402 to load your usual config.toml. You can delete clabe402.config.toml whenever you want.",
    ),
  },
  {
    id: "grok",
    name: "grok",
    file: "~/.grok/config.toml",
    format: "CLI / Chat Completions",
    title: t("Agrega el modelo de Clabe402", "Add the Clabe402 model"),
    note: t(
      "Agrega este bloque al archivo de Grok Build. Si definiste $GROK_HOME, usa el config.toml de ese directorio.",
      "Add this block to the Grok Build file. If you set $GROK_HOME, use the config.toml in that directory.",
    ),
    prompt: "grok ❯ ",
    provider: "SpaceXAI",
    reset: t(
      "Sal de la sesión y abre Grok sin --model clabe402 para volver a tu modelo habitual. Puedes quitar el bloque [model.clabe402].",
      "Leave the session and open Grok without --model clabe402 to go back to your usual model. You can remove the [model.clabe402] block.",
    ),
  },
] as const;

const MASK = "••••••••••••";
const PLACEHOLDER_KEY = t("c402_tu_api_key", "c402_your_api_key");
const FALLBACK_MODEL = "gemma-4-26b";

/** Comando rápido por app cuando CLI_NPX_ENABLED está activo: sin `$`, sin llave, sin salto final. */
export const quickCommand = (app: string) => `npx clabe402 ${app}`;

export interface MountInstallOptions {
  section: HTMLElement;
  storedKey: () => string | undefined;
  copyText: (value: string, message: string) => Promise<void>;
  onCatalog?: (models: CatalogModel[]) => void;
  onConfig?: (cliNpx: boolean) => void;
}

export function mountInstallSection({
  section,
  storedKey,
  copyText,
  onCatalog,
  onConfig,
}: MountInstallOptions) {
  const get = <T extends HTMLElement = HTMLElement>(id: string) => section.querySelector<T>(`#${id}`)!;

  const eye = get<HTMLButtonElement>("apps-key-toggle");
  const copyKeyBtn = get<HTMLButtonElement>("apps-key-copy");
  const keyDisplay = get("apps-key-display");
  const terminal = get("apps-terminal");
  const swipe = get("apps-swipe");
  const statusEl = get("apps-session-status");
  const tabs = [...section.querySelectorAll<HTMLButtonElement>('#apps-tabs [role="tab"]')];
  const dots = [...get("apps-dots").querySelectorAll("button")];
  const copyButtons = [...section.querySelectorAll<HTMLButtonElement>("[data-copy]")];
  const manual = get<HTMLDetailsElement>("apps-manual");
  const quickSection = get("apps-quick");
  const quickCode = get("apps-quick-code");
  const quickCopy = get<HTMLButtonElement>("apps-quick-copy");

  const origin = location.origin;
  let selected = 0;
  let key = "";
  let model: CatalogModel | undefined;
  let revealed = false;
  let request: AbortController | undefined;
  let motion: Animation | undefined;
  let quick = false;

  function renderQuickCommand() {
    quickCode.textContent = quick ? quickCommand(apps[selected]!.id) : "";
    const name = tabs[selected]!.textContent;
    quickCopy.setAttribute("aria-label", t(`Copiar el comando de ${name}`, `Copy the ${name} command`));
  }

  function renderMode() {
    renderQuickCommand();
    quickSection.hidden = !quick;
    manual.classList.toggle("is-flat", !quick);
    if (!quick) manual.open = true;
  }

  async function loadConfig() {
    try {
      const response = await fetch("/v1/public/config", { credentials: "omit" });
      const parsed = publicConfigSchema.safeParse(response.ok ? await response.json() : null);
      if (!parsed.success) return;
      const enabled = parsed.data.cli_npx === true;
      onConfig?.(enabled);
      if (enabled && !quick) {
        quick = true;
        manual.open = false;
        renderMode();
      }
    } catch {
      // Sin respuesta del gateway se mantiene la configuración manual abierta.
    }
  }

  function renderSnippets() {
    const displayKey = key ? (revealed ? key : MASK) : "—";
    const snippetKey = key ? displayKey : PLACEHOLDER_KEY;
    const modelId = model?.id ?? FALLBACK_MODEL;
    const snippets = cliConfig(
      origin,
      modelId,
      snippetKey,
      model?.max_output_tokens ?? 2048,
      model?.context_length,
    )[selected]!;

    keyDisplay.textContent = displayKey;
    eye.disabled = copyKeyBtn.disabled = !key;
    eye.setAttribute("aria-label", revealed ? t("Ocultar API Key", "Hide API key") : t("Mostrar API Key", "Show API key"));
    eye.setAttribute("aria-pressed", String(revealed));
    get("apps-setup-code").textContent = snippets.setup;
    get("apps-run-code").textContent = snippets.run;
    get("apps-reset-code").textContent = snippets.reset;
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
    get("apps-prompt").textContent = app.prompt + (model?.id ?? FALLBACK_MODEL);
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
        motion = terminal.animate(
          [
            { opacity: 0.4, transform: `translateX(${direction * 20}px)` },
            { opacity: 1, transform: "translateX(0)" },
          ],
          { duration: 260, easing: "cubic-bezier(0.05, 0.7, 0.1, 1)" },
        );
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

    if (!currentKey) {
      statusEl.textContent = t(
        "Conecta tu cuenta desde el chat o con npx clabe402 para precargar tu API Key aquí.",
        "Connect your account from the chat or with npx clabe402 to have your API key filled in here.",
      );
      renderTab();
      return;
    }

    statusEl.textContent = t("Verificando tu sesión y tarifas activas del gateway…", "Checking your session and the gateway's current rates…");
    renderTab();

    const options: RequestInit = {
      headers: { Authorization: "Bearer " + currentKey },
      credentials: "omit",
      signal: loading.signal,
    };

    try {
      const [account, catalog] = await Promise.all([
        fetch("/v1/account/balance", options),
        fetch("/v1/models", options),
      ]);
      if (loading.signal.aborted) return;
      if ([account.status, catalog.status].some((code) => code === 401 || code === 403)) {
        statusEl.textContent = t(
          "Tu sesión local expiró. Abre el chat o vincula tu terminal para renovarla.",
          "Your local session expired. Open the chat or link your terminal to renew it.",
        );
        return;
      }
      if (!account.ok || !catalog.ok) throw new Error();
      const parsedCatalog = modelListSchema.parse(await catalog.json()).data;
      if (loading.signal.aborted) return;
      const primary = parsedCatalog[0];
      if (!primary) throw new Error();
      key = currentKey;
      model = primary;
      statusEl.textContent = "";
      onCatalog?.(parsedCatalog);
      renderTab();
    } catch {
      if (!loading.signal.aborted) {
        statusEl.textContent = t(
          "Mostrando configuración de referencia (gateway sin sesión activa).",
          "Showing a reference setup (no active session on the gateway).",
        );
      }
    }
  }

  eye.addEventListener("click", () => {
    revealed = !revealed;
    renderSnippets();
  });

  quickCopy.addEventListener("click", () => {
    void copyText(quickCommand(apps[selected]!.id), t("Comando copiado.", "Command copied."));
  });

  copyKeyBtn.addEventListener("click", () => {
    if (key) void copyText(key, t("API Key copiada.", "API key copied."));
  });

  for (const button of copyButtons) {
    button.addEventListener("click", () => {
      const part = button.dataset.copy as "setup" | "run" | "reset";
      const snippet = cliConfig(
        origin,
        model?.id ?? FALLBACK_MODEL,
        key || PLACEHOLDER_KEY,
        model?.max_output_tokens ?? 2048,
        model?.context_length,
      )[selected]![part];
      void copyText(snippet, t("Configuración copiada.", "Setup copied."));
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
    if (
      !event.isPrimary ||
      event.button !== 0 ||
      target.closest("button, summary") ||
      (event.pointerType === "mouse" && target.closest("pre"))
    ) {
      return;
    }
    gesture = { id: event.pointerId, x: event.clientX, y: event.clientY };
  });
  swipe.addEventListener("pointercancel", () => { gesture = undefined; });
  swipe.addEventListener("pointerleave", () => { gesture = undefined; });
  swipe.addEventListener("pointerup", (event) => {
    if (gesture?.id !== event.pointerId) return;
    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    gesture = undefined;
    if (Math.abs(dx) >= 50 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      select(selected - Math.sign(dx));
    }
  });

  addEventListener("storage", (event) => {
    if ([null, "rfl.k", "refillmx-key"].includes(event.key)) {
      void loadSession();
    }
  });

  renderMode();
  renderTab();
  void loadConfig();
  void loadSession();

  return {
    reloadSession: () => void loadSession(),
  };
}
