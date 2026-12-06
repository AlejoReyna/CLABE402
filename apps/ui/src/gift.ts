import QRCode from "qrcode";
import { chargeSchema, fundHandle, fundInput } from "@refillmx/shared";
import type { Charge } from "@refillmx/shared";
import { playTone } from "./audio";
import { icon } from "./icons";

export type CheckoutMode = "self" | "gift";
export type GiftAmount = 10 | 20 | 50;

export interface GiftCheckoutDeps {
  native: boolean;
  endpoint: (path: string) => string;
  reply: (response: Response) => Promise<unknown>;
  hasBase: () => boolean;
  requireBase: () => void;
  senderHandle: () => string | undefined;
  peso: (value: string | number) => string;
  humanError: (error: unknown) => string;
  addActivity: (message: string, side: string) => void;
  notify: (title: string, body: string) => Promise<unknown>;
  onPendingChange: () => void;
  onGoCompanion: () => void;
}

export interface GiftCheckoutController {
  hasPending: () => boolean;
  onGiftReceived: (chargeId: string) => void;
  clear: () => void;
  focusRecipient: () => void;
}

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T | null;
const say = (id: string, text: string) => {
  const target = document.getElementById(id);
  if (target) target.textContent = text;
};

export function renderCheckoutModeSwitch(active: CheckoutMode = "self"): string {
  const isSelf = active === "self";
  return `<div class="mode-switch" role="group" aria-label="Tipo de recarga">
    <button type="button" class="mode-switch-btn" data-checkout-mode="self" aria-pressed="${isSelf}">${icon.user}<span>Para mí</span></button>
    <button type="button" class="mode-switch-btn" data-checkout-mode="gift" aria-pressed="${!isSelf}">${icon.gift}<span>Regalar</span></button>
  </div>`;
}

export function renderGiftCheckout(native: boolean): string {
  return `<div id="gift-checkout" class="gift-checkout" hidden>
    <form id="gift-compose" class="gift-compose" novalidate>
      <div class="field-label">Monto del regalo (MXN)</div>
      <div class="amounts gift-amounts" aria-label="Monto del regalo en MXN">
        <button type="button" data-gift-amount="10" aria-pressed="false">$10</button>
        <button type="button" data-gift-amount="20" aria-pressed="true">$20</button>
        <button type="button" data-gift-amount="50" aria-pressed="false">$50</button>
      </div>
      <div class="gift-inputs">
        <label class="gift-field" for="gift-recipient">Destinatario (@handle)
          <input id="gift-recipient" name="recipient" type="text" maxlength="65" autocomplete="off" spellcheck="false"
            placeholder="@dev-abc123" required>
        </label>
        <label class="gift-field" for="gift-note-input">Nota corta (opcional)
          <input id="gift-note-input" name="note" type="text" maxlength="100" autocomplete="off"
            placeholder="Ej. Para que termines el PR">
        </label>
      </div>
      <button id="create-gift" class="primary" type="submit">${icon.gift}<span id="gift-action">Generar QR de regalo · $20</span></button>
      <p class="subtle payment-note gift-legal">${icon.lock} Créditos de API no retirables · Se autoriza en tu banco.</p>
      <p id="gift-error" class="error" role="status"></p>
    </form>
    <div id="gift-stage" class="gift-stage" data-gift-status="pending" hidden>
      <div class="gift-stage-head">
        <span class="gift-recipient-pill">${icon.gift}<span id="gift-stage-recipient">@handle</span></span>
        <strong id="gift-stage-amount">$20.00 MXN</strong>
      </div>
      <p id="gift-stage-note" class="gift-stage-note" hidden></p>
      <div id="gift-qr-wrap" class="gift-qr-wrap" data-has-qr="false">
        <img id="gift-qr" width="160" height="160" alt="Código QR CoDi para regalar créditos" hidden>
        <p id="gift-stage-caption" class="subtle" role="status"></p>
      </div>
      <div id="gift-sent" class="gift-sent" role="status" hidden>
        <span class="gift-sent-icon" aria-hidden="true">${icon.check}</span>
        <strong id="gift-sent-title">Regalo enviado</strong>
        <p id="gift-sent-detail" class="subtle"></p>
        <p id="gift-sent-note" class="gift-stage-note" hidden></p>
      </div>
      <div class="gift-stage-actions">
        <button id="gift-reset" class="secondary" type="button">Cambiar datos</button>
        ${native ? `<button id="gift-done-companion" class="primary" type="button" hidden>Volver a Kubo</button>` : ""}
      </div>
    </div>
  </div>`;
}

export function createGiftCheckout(deps: GiftCheckoutDeps): GiftCheckoutController {
  let giftAmount: GiftAmount = 20;
  let submitting = false;
  let active: { charge: Charge; recipient: string; note: string } | null = null;
  let pollAbort: AbortController | undefined;
  let expiryTimer: number | undefined;
  let qrRevision = 0;

  const stopTimers = () => {
    pollAbort?.abort();
    pollAbort = undefined;
    if (expiryTimer !== undefined) {
      window.clearTimeout(expiryTimer);
      expiryTimer = undefined;
    }
  };

  const renderAmounts = () => {
    for (const button of document.querySelectorAll<HTMLButtonElement>("[data-gift-amount]")) {
      button.setAttribute("aria-pressed", String(Number(button.dataset.giftAmount) === giftAmount));
    }
    say("gift-action", "Generar QR de regalo · $" + giftAmount);
  };

  const renderStage = async (next: { charge: Charge; recipient: string; note: string } | null) => {
    if (expiryTimer !== undefined) {
      window.clearTimeout(expiryTimer);
      expiryTimer = undefined;
    }
    active = next;
    deps.onPendingChange();

    const compose = el("gift-compose");
    const stage = el("gift-stage");
    if (!compose || !stage) return;

    if (!next) {
      compose.hidden = false;
      stage.hidden = true;
      say("gift-error", "");
      return;
    }

    const { charge, recipient, note } = next;
    if (charge.status === "PENDING" && charge.expires_at) {
      const remaining = Date.parse(charge.expires_at) - Date.now();
      if (remaining <= 0) {
        stopTimers();
        await renderStage({ ...next, charge: { ...charge, status: "EXPIRED" } });
        return;
      }
      expiryTimer = window.setTimeout(() => {
        if (active?.charge.id === charge.id && active.charge.status === "PENDING") {
          stopTimers();
          void renderStage({ ...active, charge: { ...charge, status: "EXPIRED" } });
        }
      }, remaining);
    }

    compose.hidden = true;
    stage.hidden = false;
    stage.dataset.giftStatus = charge.status.toLowerCase();

    const amountLabel = deps.peso(charge.amount_mxn) + " MXN";
    say("gift-stage-recipient", "Para @" + recipient);
    say("gift-stage-amount", amountLabel);

    const stageNote = el("gift-stage-note");
    const qrWrap = el("gift-qr-wrap");
    const qrImage = el<HTMLImageElement>("gift-qr");
    const sent = el("gift-sent");
    const resetBtn = el<HTMLButtonElement>("gift-reset");
    const doneBtn = el<HTMLButtonElement>("gift-done-companion");

    const paid = charge.status === "PAID";
    if (stageNote) {
      stageNote.hidden = paid || !note;
      stageNote.textContent = note ? "«" + note + "»" : "";
    }
    if (qrWrap) {
      qrWrap.hidden = paid;
      qrWrap.dataset.hasQr = "false";
    }
    if (qrImage) qrImage.hidden = true;
    if (sent) sent.hidden = !paid;
    if (doneBtn) doneBtn.hidden = !paid;

    if (paid) {
      say("gift-sent-title", "Regalo enviado");
      say("gift-sent-detail", "@" + recipient + " recibió " + amountLabel + " en créditos de API.");
      const sentNote = el("gift-sent-note");
      if (sentNote) {
        sentNote.hidden = !note;
        sentNote.textContent = note ? "«" + note + "»" : "";
      }
      if (resetBtn) resetBtn.textContent = "Regalar de nuevo";
      return;
    }

    if (resetBtn) {
      resetBtn.textContent = charge.status === "EXPIRED" || charge.status === "FAILED"
        ? "Intentar de nuevo"
        : "Cambiar datos";
    }

    say(
      "gift-stage-caption",
      charge.status === "CREATING" ? "Preparando el QR CoDi del regalo…" :
      charge.status === "FAILED" ? "No se pudo completar el cobro. Intenta de nuevo." :
      charge.status === "EXPIRED" ? "El QR expiró. Genera uno nuevo." :
      "Escanea con CoDi en tu banco para enviar este regalo.",
    );

    if (charge.status !== "PENDING" || !charge.qr_payload || !qrImage || !qrWrap) return;
    const revision = ++qrRevision;
    try {
      const dataUrl = await QRCode.toDataURL(charge.qr_payload, { width: 224, margin: 2, errorCorrectionLevel: "M" });
      if (revision !== qrRevision || active?.charge.id !== charge.id || active.charge.status !== "PENDING") return;
      qrImage.src = dataUrl;
      qrImage.hidden = false;
      qrWrap.dataset.hasQr = "true";
    } catch {
      if (revision === qrRevision) say("gift-stage-caption", "No se pudo mostrar el QR. Intenta nuevamente.");
    }
  };

  const confirmPaid = (chargeId: string, updated?: Charge) => {
    if (!active || active.charge.id !== chargeId || active.charge.status === "PAID") return;
    stopTimers();
    const paidCharge: Charge = updated ? { ...updated, status: "PAID" } : { ...active.charge, status: "PAID" };
    const { recipient, note } = active;
    playTone("ping");
    const summary = "Regalo enviado a @" + recipient;
    deps.addActivity(note ? summary + " «" + note + "»" : summary, deps.peso(paidCharge.amount_mxn));
    void deps.notify(
      "RefillMX · Regalo enviado",
      "@" + recipient + " recibió " + deps.peso(paidCharge.amount_mxn) + " MXN en créditos de API.",
    ).catch(() => undefined);
    void renderStage({ ...active, charge: paidCharge });
  };

  const startPolling = (chargeId: string) => {
    pollAbort?.abort();
    const controller = new AbortController();
    pollAbort = controller;
    const { signal } = controller;

    void (async () => {
      while (!signal.aborted && active?.charge.id === chargeId) {
        const currentStatus = active.charge.status;
        if (currentStatus !== "PENDING" && currentStatus !== "CREATING") return;
        await new Promise<void>((resolve) => {
          const id = window.setTimeout(resolve, 2000);
          signal.addEventListener("abort", () => {
            window.clearTimeout(id);
            resolve();
          }, { once: true });
        });
        if (signal.aborted || active?.charge.id !== chargeId) return;
        try {
          const response = await fetch(deps.endpoint("/v1/public/charges/" + encodeURIComponent(chargeId)), { signal });
          if (!response.ok) continue;
          const latest = chargeSchema.parse(await response.json());
          if (signal.aborted || active?.charge.id !== chargeId) return;
          if (latest.status === "PAID") {
            confirmPaid(chargeId, latest);
            return;
          }
          if (latest.status !== active.charge.status || (!active.charge.qr_payload && latest.qr_payload)) {
            await renderStage({ ...active, charge: latest });
          }
        } catch {
          if (signal.aborted) return;
        }
      }
    })();
  };

  const handleSubmit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (submitting) return;
    if (!deps.hasBase()) {
      deps.requireBase();
      say("gift-error", "Configura la dirección HTTPS de tu servidor.");
      return;
    }

    const recipientInput = el<HTMLInputElement>("gift-recipient");
    const noteInput = el<HTMLInputElement>("gift-note-input");
    const submitBtn = el<HTMLButtonElement>("create-gift");
    const rawRecipient = (recipientInput?.value ?? "").trim();
    const rawNote = (noteInput?.value ?? "").trim();

    const parsedHandle = fundHandle.safeParse(rawRecipient);
    if (!parsedHandle.success) {
      say("gift-error", "Escribe un @handle válido (letras, números, - o _).");
      recipientInput?.focus();
      return;
    }

    const sender = deps.senderHandle();
    const parsed = fundInput.safeParse({
      handle: parsedHandle.data,
      method: "qr",
      amount_mxn: giftAmount,
      ...(sender ? { supporter_name: "@" + sender } : {}),
      ...(rawNote ? { supporter_note: rawNote } : {}),
    });
    if (!parsed.success) {
      say("gift-error", "Revisa el monto, el destinatario y la nota (máx. 140 caracteres).");
      return;
    }

    submitting = true;
    if (submitBtn) submitBtn.disabled = true;
    say("gift-error", "");
    try {
      const response = await fetch(deps.endpoint("/v1/charges/codi/fund"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed.data),
      });
      if (response.status === 404) {
        throw new Error("No se encontró @" + parsedHandle.data + ". Pídele su @handle de RefillMX.");
      }
      const created = chargeSchema.parse(await deps.reply(response));
      await renderStage({ charge: created, recipient: parsedHandle.data, note: rawNote });
      if (created.status === "PENDING" || created.status === "CREATING") {
        startPolling(created.id);
      } else if (created.status === "PAID") {
        confirmPaid(created.id, created);
      }
    } catch (error) {
      say("gift-error", deps.humanError(error));
    } finally {
      submitting = false;
      if (submitBtn) submitBtn.disabled = false;
    }
  };

  for (const button of document.querySelectorAll<HTMLButtonElement>("[data-gift-amount]")) {
    button.addEventListener("click", () => {
      giftAmount = Number(button.dataset.giftAmount) as GiftAmount;
      renderAmounts();
    });
  }

  el<HTMLFormElement>("gift-compose")?.addEventListener("submit", (event) => void handleSubmit(event));
  el("gift-reset")?.addEventListener("click", () => {
    const wasPaid = active?.charge.status === "PAID";
    stopTimers();
    void renderStage(null);
    if (wasPaid) {
      const noteInput = el<HTMLInputElement>("gift-note-input");
      if (noteInput) noteInput.value = "";
    }
    el<HTMLInputElement>("gift-recipient")?.focus();
  });
  el("gift-done-companion")?.addEventListener("click", () => {
    deps.onGoCompanion();
  });

  renderAmounts();

  return {
    hasPending: () => Boolean(active && (active.charge.status === "PENDING" || active.charge.status === "CREATING")),
    onGiftReceived: (chargeId) => confirmPaid(chargeId),
    clear: () => {
      stopTimers();
      void renderStage(null);
    },
    focusRecipient: () => {
      if (!active) el<HTMLInputElement>("gift-recipient")?.focus();
    },
  };
}
