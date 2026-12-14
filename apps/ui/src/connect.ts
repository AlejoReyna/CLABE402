import "./connect.css";
import { modelListSchema } from "@refillmx/shared";
import {
  clientInfo, clients, ConfigConflict, copyText, DEFAULT_CONTEXT_TOKENS, DEFAULT_MAX_OUTPUT_TOKENS, installerCommand,
  planWrites, previewText, PROVIDER_ID,
  type ClientId, type ConfigTarget, type ConnectContext,
} from "./connect-config";
import { icon } from "./icons";

export interface ConnectDeps {
  native: boolean;
  /** Gateway origin, e.g. https://refill.example ("" when not configured). */
  origin: () => string;
  apiKey: () => string;
  /** Starts the demo session (or opens settings) so there is a key to hand out. */
  startSession: () => Promise<void>;
  humanError: (error: unknown) => string;
}

export interface ConnectController {
  /** Call when the account, key or gateway changes. */
  refresh: () => void;
}

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T | null;
const say = (id: string, text: string) => {
  const target = el(id);
  if (target) target.textContent = text;
};

const nextStep: Partial<Record<ClientId, (model: string) => string>> = {
  "kimi-code": (model) => `Abre Kimi Code y elige ${PROVIDER_ID}/${model} con /model.`,
  opencode: (model) => `Abre opencode y elige ${PROVIDER_ID}/${model} con /models.`,
  continue: () => "Recarga Continue y elige el modelo «· Clabe402».",
};

export function renderConnectCard(native: boolean): string {
  const apps = clients.map((client, index) => `<button type="button" class="connect-app" data-client="${client.id}"
      aria-pressed="${index === 0}">
      <span>${client.label}</span>${client.autoWrite && native ? `<span class="connect-auto" aria-hidden="true"></span><span class="connect-sr">(Kubo lo configura)</span>` : ""}
    </button>`).join("");
  return `<section id="connect-card" class="card connect" aria-labelledby="connect-title">
    <div class="card-heading"><span class="section-icon">${icon.code}</span><h2 id="connect-title">Conecta tu app de código</h2></div>
    <div class="connect-apps" role="group" aria-label="App de código">${apps}</div>
    <p id="connect-where" class="connect-where"></p>
    <pre id="connect-preview" class="connect-preview" tabindex="0" aria-label="Vista previa de la configuración (llave oculta)"></pre>
    <div class="connect-actions">
      <button id="connect-write" class="primary" type="button" hidden>${icon.zap}<span id="connect-write-label">Configurar por mí</span></button>
      <button id="connect-copy" class="secondary" type="button">${icon.copy}<span>Copiar</span></button>
    </div>
    <p id="connect-status" class="connect-status" role="status" aria-live="polite"></p>
    <div class="connect-installer">
      <span class="connect-installer-text">${icon.code}<span>Terminal: detecta tus apps y las configura</span></span>
      <button id="connect-copy-installer" class="secondary" type="button">Copiar comando</button>
    </div>
    <p class="connect-note">${native ? `<span class="connect-legend"><span class="connect-auto" aria-hidden="true"></span>Kubo lo configura por ti</span> · ` : ""}Codex y Claude Code aún no: usan otro protocolo.</p>
  </section>`;
}

export function createConnect(deps: ConnectDeps): ConnectController {
  let selected: ClientId = clients[0]!.id;
  let model = { id: "qwen3.6-35b-a3b", label: "Qwen 3.6 35B A3B", maxOutput: DEFAULT_MAX_OUTPUT_TOKENS, context: DEFAULT_CONTEXT_TOKENS };
  let loadedFor = "";
  let confirmTimer: number | undefined;
  let armed = false;
  let busy = false;

  const writeButton = el<HTMLButtonElement>("connect-write");
  const copyButton = el<HTMLButtonElement>("connect-copy");
  const installerButton = el<HTMLButtonElement>("connect-copy-installer");
  const preview = el<HTMLPreElement>("connect-preview");
  if (!writeButton || !copyButton || !installerButton || !preview) return { refresh: () => undefined };

  const context = (): ConnectContext | null => {
    const origin = deps.origin();
    const apiKey = deps.apiKey();
    if (!origin || !apiKey) return null;
    return {
      baseUrl: origin + "/v1", apiKey, model: model.id, modelLabel: model.label,
      maxOutput: model.maxOutput, context: model.context,
    };
  };

  const disarm = () => {
    armed = false;
    if (confirmTimer !== undefined) window.clearTimeout(confirmTimer);
    confirmTimer = undefined;
    writeButton.dataset.armed = "false";
    say("connect-write-label", "Configurar por mí");
  };

  const paint = () => {
    const info = clientInfo(selected);
    for (const button of document.querySelectorAll<HTMLButtonElement>(".connect-app")) {
      button.setAttribute("aria-pressed", String(button.dataset.client === selected));
    }
    say("connect-where", info.where);
    const ctx = context();
    preview.dataset.format = info.format;
    preview.textContent = ctx
      ? previewText(selected, ctx)
      : "Inicia tu sesión de Clabe402 para generar\nla configuración con tu llave.";
    const canWrite = deps.native && info.autoWrite;
    writeButton.hidden = !canWrite;
    writeButton.disabled = busy;
    copyButton.disabled = busy;
    copyButton.classList.toggle("connect-copy-wide", !canWrite);
    installerButton.disabled = !deps.origin();
    disarm();
  };

  const loadModel = async () => {
    const origin = deps.origin();
    if (!origin || loadedFor === origin) return;
    loadedFor = origin;
    try {
      const response = await fetch(origin + "/v1/models");
      const parsed = modelListSchema.safeParse(await response.json());
      const first = parsed.success ? parsed.data.data[0] : undefined;
      if (first) {
        model = {
          id: first.id,
          label: first.label.replace(/\s*\(.*\)\s*$/, ""),
          maxOutput: first.max_output_tokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
          context: first.context_length ?? DEFAULT_CONTEXT_TOKENS,
        };
        paint();
      }
    } catch {
      loadedFor = "";
    }
  };

  /** Make sure there is a session key before handing out a config. */
  const ensureContext = async (): Promise<ConnectContext | null> => {
    let ctx = context();
    if (ctx) return ctx;
    say("connect-status", "Iniciando tu sesión…");
    try {
      await deps.startSession();
    } catch (error) {
      say("connect-status", deps.humanError(error));
      return null;
    }
    await loadModel();
    ctx = context();
    paint();
    if (!ctx) say("connect-status", "Conecta tu cuenta en Configuración para obtener tu llave.");
    return ctx;
  };

  const copy = async (text: string, done: string) => {
    try {
      await navigator.clipboard.writeText(text);
      say("connect-status", done);
    } catch {
      // Clipboard blocked: show the real text selected so the user can copy it by hand.
      preview.textContent = text;
      const range = document.createRange();
      range.selectNodeContents(preview);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      preview.focus();
      say("connect-status", "Copia el texto seleccionado con ⌘C o Ctrl+C.");
    }
  };

  const write = async (ctx: ConnectContext) => {
    const { invoke } = await import("@tauri-apps/api/core");
    const targets: Record<ClientId, ConfigTarget[]> = {
      "kimi-code": ["kimi-code"], opencode: ["opencode"], continue: ["continue", "continue-env"],
      zed: [], cline: [], cursor: [], env: [],
    };
    const current = new Map<ConfigTarget, string | null>();
    for (const target of targets[selected]) {
      current.set(target, await invoke<string | null>("read_client_config", { target }));
    }
    const plan = planWrites(selected, ctx, (target) => current.get(target) ?? null);
    const written: string[] = [];
    for (const step of plan) {
      written.push(await invoke<string>("write_client_config", { target: step.target, content: step.content }));
    }
    const main = written[written.length - 1] ?? "";
    say("connect-status", `Listo: ${main}. ${nextStep[selected]?.(ctx.model) ?? ""}`.trim());
  };

  for (const button of document.querySelectorAll<HTMLButtonElement>(".connect-app")) {
    button.addEventListener("click", () => {
      selected = (button.dataset.client as ClientId | undefined) ?? selected;
      say("connect-status", "");
      paint();
    });
  }

  copyButton.addEventListener("click", async () => {
    const ctx = await ensureContext();
    if (!ctx) return;
    await copy(copyText(selected, ctx), "Copiado con tu llave. Pégalo en " + clientInfo(selected).label + ".");
  });

  installerButton.addEventListener("click", async () => {
    const origin = deps.origin();
    if (!origin) return;
    await copy(installerCommand(origin), "Comando copiado. Te pedirá tu llave sin mostrarla.");
  });

  writeButton.addEventListener("click", async () => {
    if (busy) return;
    if (!armed) {
      // Two-step: first click says exactly which file changes, second click writes it.
      armed = true;
      writeButton.dataset.armed = "true";
      say("connect-write-label", "Confirmar");
      say("connect-status", `Se escribirá ${clientInfo(selected).where.split(" ")[0]}; tu versión anterior queda en .refillmx-backup.`);
      confirmTimer = window.setTimeout(() => {
        disarm();
        say("connect-status", "");
      }, 8000);
      return;
    }
    disarm();
    busy = true;
    paint();
    try {
      const ctx = await ensureContext();
      if (ctx) await write(ctx);
    } catch (error) {
      say("connect-status", error instanceof ConfigConflict ? error.message
        : typeof error === "string" ? error : deps.humanError(error));
    } finally {
      busy = false;
      writeButton.disabled = false;
      copyButton.disabled = false;
    }
  });

  paint();
  void loadModel();

  return {
    refresh: () => {
      paint();
      void loadModel();
    },
  };
}
