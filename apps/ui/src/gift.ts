import QRCode from "qrcode";
import {
  chargeSchema, fundHandle, fundInput, giftCertificateInput, giftCertificateResponseSchema, giftCodiInput,
  giftVoucherInput,
  giftVoucherResponseSchema, moneySchema,
} from "@refillmx/shared";
import type { Charge } from "@refillmx/shared";
import { playTone } from "./audio";
import { icon } from "./icons";
import { renderIssuedStub, renderTicketStub, ticketIcon } from "./gift-ticket";
import { downloadVoucher, fillVoucher, renderVoucherStage, shortDate } from "./gift-voucher";
import type { VoucherCard } from "./gift-voucher";

export type CheckoutMode = "self" | "gift";
export type GiftAmount = 10 | 20 | 50;
type GiftPayment = "balance" | "qr" | "push" | "voucher";
const isCodiPayment = (mode: GiftPayment) => mode === "qr" || mode === "push";

export interface GiftCheckoutDeps {
  native: boolean;
  endpoint: (path: string) => string;
  reply: (response: Response) => Promise<unknown>;
  hasBase: () => boolean;
  requireBase: () => void;
  senderHandle: () => string | undefined;
  availableBalance: () => number;
  authenticatedHeaders: () => HeadersInit;
  onBalanceChange: (balance: string) => void;
  peso: (value: string | number) => string;
  humanError: (error: unknown) => string;
  addActivity: (message: string, side: string) => void;
  notify: (title: string, body: string) => Promise<unknown>;
  onPendingChange: () => void;
  onGoCompanion: () => void;
  /** Chat web: solo CoDi QR y Push; Kubo mantiene saldo y código CLBE. */
  codiOnly?: boolean;
}

export interface GiftCheckoutController {
  refreshBalance: () => void;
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

export function renderGiftCheckout(native: boolean, dark = false, codiOnly = false): string {
  const extraPayments = codiOnly ? "" : `
            <button id="gift-pay-balance" type="button" class="mode-switch-btn" aria-pressed="false" disabled>Transferir saldo</button>
            <button id="gift-pay-voucher" type="button" class="mode-switch-btn" aria-pressed="false">Código CLBE</button>`;
  return `<div id="gift-checkout" class="gift-checkout${dark ? " gift-dark" : ""}" hidden>
    <form id="gift-compose" class="gift-compose" novalidate>
      <div class="gift-ticket">
        ${renderTicketStub(dark)}
        <div class="gift-ticket-body">
          <div class="amounts gift-amounts" role="group" aria-label="Monto del regalo en MXN">
            <button type="button" data-gift-amount="10" aria-pressed="false">$10</button>
            <button type="button" data-gift-amount="20" aria-pressed="true">$20</button>
            <button type="button" data-gift-amount="50" aria-pressed="false">$50</button>
          </div>
          <div class="mode-switch gift-payment" role="group" aria-label="Cómo pagar el regalo">
            <button id="gift-pay-qr" type="button" class="mode-switch-btn" aria-pressed="true">CoDi QR</button>
            <button id="gift-pay-push" type="button" class="mode-switch-btn" aria-pressed="false">CoDi Push</button>${extraPayments}
          </div>
          <div class="gift-inputs">
            <label id="gift-phone-field" class="gift-field gift-field-phone" for="gift-phone" hidden>Celular para CoDi Push
              <input id="gift-phone" name="phone_mx" type="tel" inputmode="numeric" maxlength="10" autocomplete="tel"
                placeholder="10 dígitos" disabled>
            </label>
            <label id="gift-email-field" class="gift-field gift-field-email" for="gift-email">Correo del destinatario
              <input id="gift-email" name="recipient_email" type="email" maxlength="254" autocomplete="off" required disabled>
            </label>
            <label id="gift-recipient-field" class="gift-field gift-field-recipient" for="gift-recipient">Para<span id="gift-handle-optional" hidden> · opcional</span>
              <input id="gift-recipient" name="recipient" type="text" maxlength="80" autocomplete="off" spellcheck="false"
                placeholder="Ej. Ana · @cuenta si ya tiene Clabe402" required>
            </label>
            <label id="gift-sender-field" class="gift-field gift-field-sender" for="gift-sender-name" hidden>De (opcional)
              <input id="gift-sender-name" name="sender_name" type="text" maxlength="60" autocomplete="name" disabled>
            </label>
            <label class="gift-field gift-field-note" for="gift-note-input">Dedicatoria (opcional)
              <input id="gift-note-input" name="note" type="text" maxlength="100" autocomplete="off"
                placeholder="Ej. Para que termines el PR">
            </label>
          </div>
          <p id="gift-certificate-note" class="subtle" hidden>Si aún no tiene cuenta, su saldo quedará listo al entrar con su correo.</p>
          <p id="gift-voucher-hint" hidden></p>
          <button id="create-gift" class="primary" type="submit" aria-describedby="gift-voucher-hint">${ticketIcon}<span id="gift-action">Generar QR de regalo · $20</span></button>
        </div>
      </div>
      <p class="subtle payment-note gift-legal">${icon.lock} Créditos de API prepagados no retirables en efectivo.</p>
      <div class="gift-feedback">
        <p id="gift-error" class="error" role="status"></p>
        <button id="gift-use-qr" class="secondary gift-use-qr" type="button" hidden>Pagar con CoDi</button>
      </div>
    </form>
    <div id="gift-stage" class="gift-stage gift-ticket" data-gift-status="pending" hidden>
      ${renderIssuedStub(dark)}
      <div class="gift-ticket-body gift-stage-body">
      <div class="gift-stage-head">
        <span class="gift-recipient-pill">${icon.gift}<span id="gift-stage-recipient">Para</span></span>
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
        <p id="gift-sent-email" class="subtle" hidden></p>
        <p id="gift-sent-note" class="gift-stage-note" hidden></p>
      </div>
      <div class="gift-stage-actions">
        <button id="gift-reset" class="secondary" type="button">Cambiar datos</button>
        ${native ? `<button id="gift-done-companion" class="primary" type="button" hidden>Volver a Kubo</button>` : ""}
      </div>
      </div>
    </div>
    ${renderVoucherStage()}
  </div>`;
}

export function createGiftCheckout(deps: GiftCheckoutDeps): GiftCheckoutController {
  let giftAmount: GiftAmount = 20;
  let preference: GiftPayment | undefined;
  let submitting = false;
  let sessionRevision = 0;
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

  const balanceAvailable = () => deps.availableBalance() >= giftAmount;
  /** Default CoDi QR so «pagar» and «saldo prepagado» are not mixed up at first glance. */
  const payment = () => preference ?? "qr";

  const clearError = () => {
    say("gift-error", "");
    el("gift-use-qr")!.hidden = true;
  };

  const focusRecipient = () => {
    if (el("gift-compose")?.hidden) return;
    const mode = payment();
    if (mode === "push") el<HTMLInputElement>("gift-phone")?.focus();
    else if (isCodiPayment(mode)) el<HTMLInputElement>("gift-recipient")?.focus();
    else el<HTMLInputElement>("gift-email")?.focus();
  };

  const renderCompose = () => {
    const mode = payment();
    const fromBalance = mode === "balance";
    const voucher = mode === "voucher";
    for (const button of document.querySelectorAll<HTMLButtonElement>("[data-gift-amount]")) {
      button.setAttribute("aria-pressed", String(Number(button.dataset.giftAmount) === giftAmount));
      button.disabled = submitting;
    }
    const qrButton = el<HTMLButtonElement>("gift-pay-qr")!;
    const pushButton = el<HTMLButtonElement>("gift-pay-push")!;
    qrButton.setAttribute("aria-pressed", String(mode === "qr"));
    qrButton.disabled = submitting;
    pushButton.setAttribute("aria-pressed", String(mode === "push"));
    pushButton.disabled = submitting;
    const balanceButton = el<HTMLButtonElement>("gift-pay-balance");
    const voucherButton = el<HTMLButtonElement>("gift-pay-voucher");
    if (balanceButton) {
      balanceButton.setAttribute("aria-pressed", String(fromBalance));
      balanceButton.disabled = submitting || (!fromBalance && !balanceAvailable());
    }
    if (voucherButton) {
      voucherButton.setAttribute("aria-pressed", String(voucher));
      voucherButton.disabled = submitting;
    }
    const phoneInput = el<HTMLInputElement>("gift-phone")!;
    el("gift-phone-field")!.hidden = mode !== "push";
    phoneInput.disabled = mode !== "push" || submitting;
    phoneInput.required = mode === "push";
    el<HTMLInputElement>("gift-email")!.disabled = submitting;
    el("gift-handle-optional")!.hidden = !fromBalance;
    el("gift-certificate-note")!.hidden = !fromBalance;
    el("gift-recipient-field")!.hidden = voucher;
    const recipientInput = el<HTMLInputElement>("gift-recipient")!;
    recipientInput.required = false;
    recipientInput.disabled = voucher;
    el("gift-sender-field")!.hidden = fromBalance;
    const senderInput = el<HTMLInputElement>("gift-sender-name")!;
    senderInput.disabled = fromBalance;
    senderInput.placeholder = "Tu nombre";
    el<HTMLInputElement>("gift-note-input")!.maxLength = voucher ? 140 : 100;
    const hint = el("gift-voucher-hint")!;
    const short = voucher && !balanceAvailable();
    hint.hidden = !voucher;
    hint.dataset.tone = short ? "warn" : "";
    hint.textContent = !voucher ? "" : short
      ? "Necesitas $" + giftAmount + " de saldo. Recarga y vuelve."
      : "Descuenta tu saldo y entrega un código CLBE (una sola vez).";
    el<HTMLButtonElement>("create-gift")!.disabled = submitting || short;
    say("gift-ticket-value", "$" + giftAmount);
    const actionPrefix = voucher ? "Emitir código · $" : fromBalance ? "Enviar regalo · $"
      : mode === "push" ? "Enviar push de regalo · $" : "Generar QR de regalo · $";
    say("gift-action", actionPrefix + giftAmount);
  };

  /* ---------- Voucher con código ---------- */
  let voucherCard: VoucherCard | null = null;
  let voucherSaved = false;
  let leaveArmed = false;
  let copiedTimer: number | undefined;

  const voucherFeedback = (text: string, tone: "ok" | "error" = "ok") => {
    const target = el("gift-voucher-feedback");
    if (!target) return;
    target.dataset.tone = tone;
    target.textContent = text;
  };

  const disarmLeave = () => {
    leaveArmed = false;
    say("voucher-again", "Regalar otro");
  };

  const hideVoucher = () => {
    voucherCard = null;
    voucherSaved = false;
    disarmLeave();
    voucherFeedback("");
    if (copiedTimer !== undefined) window.clearTimeout(copiedTimer);
    say("voucher-copy", "Copiar código");
    say("voucher-code", "");
    const stage = el("gift-voucher");
    if (stage) stage.hidden = true;
  };

  const showVoucher = (result: ReturnType<typeof giftVoucherResponseSchema.parse>) => {
    voucherCard = {
      code: result.code,
      amount: result.amount_mxn,
      senderName: result.sender_name,
      senderHandle: result.sender_handle,
      note: result.note,
      issuedAt: result.issued_at,
    };
    voucherSaved = false;
    disarmLeave();
    fillVoucher(voucherCard);
    el("gift-compose")!.hidden = true;
    el("gift-stage")!.hidden = true;
    el("gift-voucher")!.hidden = false;
    voucherFeedback("");
    say("gift-voucher-status", "Voucher de " + deps.peso(result.amount_mxn) + " MXN emitido para " + result.recipient_email
      + ". Se descontó de tu saldo.");
    const email = el("gift-voucher-email")!;
    email.dataset.tone = result.email_dispatched ? "" : "warn";
    email.textContent = result.email_dispatched
      ? "También enviamos la tarjeta a " + result.recipient_email + "."
      : "No pudimos enviar el correo; comparte el código tú.";
    say("gift-voucher-expiry", "Vence el " + shortDate(result.expires_at) + ". Si nadie lo canjea, el monto regresa a tu saldo.");
    // La tarjeta completa a la vista; el foco queda listo en «Copiar código».
    el("gift-voucher")!.scrollIntoView({ block: "start" });
    el("voucher-copy")?.focus({ preventScroll: true });
  };

  const copyVoucher = async () => {
    if (!voucherCard) return;
    disarmLeave();
    try {
      await navigator.clipboard.writeText(voucherCard.code);
      voucherSaved = true;
      voucherFeedback("Código copiado: " + voucherCard.code + ".");
      say("voucher-copy", "Copiado");
      if (copiedTimer !== undefined) window.clearTimeout(copiedTimer);
      copiedTimer = window.setTimeout(() => say("voucher-copy", "Copiar código"), 2000);
    } catch {
      const code = el("voucher-code");
      const selection = window.getSelection();
      if (code && selection) {
        const range = document.createRange();
        range.selectNodeContents(code);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      voucherFeedback("No se pudo copiar. El código quedó seleccionado: cópialo con Cmd+C o Ctrl+C, o anótalo.", "error");
    }
  };

  const saveVoucher = async () => {
    if (!voucherCard) return;
    disarmLeave();
    const button = el<HTMLButtonElement>("voucher-download")!;
    button.disabled = true;
    try {
      await downloadVoucher(voucherCard);
      voucherSaved = true;
      voucherFeedback("Tarjeta descargada como imagen PNG.");
    } catch (error) {
      voucherFeedback(deps.humanError(error) + " Copia el código mientras tanto.", "error");
    } finally {
      button.disabled = false;
    }
  };

  const leaveVoucher = () => {
    if (!voucherSaved && !leaveArmed) {
      leaveArmed = true;
      say("voucher-again", "Salir sin guardar");
      voucherFeedback("Aún no copias ni descargas el código. Si sales, no podrás verlo otra vez.", "error");
      return;
    }
    hideVoucher();
    for (const id of ["gift-email", "gift-sender-name", "gift-note-input"]) el<HTMLInputElement>(id)!.value = "";
    el("gift-compose")!.hidden = false;
    clearError();
    renderCompose();
    focusRecipient();
  };

  const renderSent = (recipient: string, amount: string, detail: string, note: string, emailStatus = "") => {
    el("gift-compose")!.hidden = true;
    const stage = el("gift-stage")!;
    stage.hidden = false;
    stage.dataset.giftStatus = "paid";
    say("gift-stage-recipient", "Para " + recipient);
    say("gift-stage-amount", amount);
    el("gift-stage-note")!.hidden = true;
    el("gift-qr-wrap")!.hidden = true;
    el("gift-sent")!.hidden = false;
    say("gift-sent-detail", detail);
    say("gift-sent-email", emailStatus);
    el("gift-sent-email")!.hidden = !emailStatus;
    say("gift-sent-note", note ? "«" + note + "»" : "");
    el("gift-sent-note")!.hidden = !note;
    say("gift-reset", "Regalar de nuevo");
    const done = el("gift-done-companion");
    if (done) done.hidden = false;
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
      if (el("gift-voucher")?.hidden === false) return;
      compose.hidden = false;
      stage.hidden = true;
      clearError();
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

    const amountLabel = charge.credit_mxn && charge.credit_mxn !== charge.amount_mxn
      ? `${deps.peso(charge.credit_mxn)} MXN (pagas ${deps.peso(charge.amount_mxn)})`
      : deps.peso(charge.amount_mxn) + " MXN";
    say("gift-stage-recipient", "Para " + recipient);
    say("gift-stage-amount", amountLabel);

    const stageNote = el("gift-stage-note");
    const qrWrap = el("gift-qr-wrap");
    const qrImage = el<HTMLImageElement>("gift-qr");
    const sent = el("gift-sent");
    const resetBtn = el<HTMLButtonElement>("gift-reset");
    const doneBtn = el<HTMLButtonElement>("gift-done-companion");

    const paid = charge.status === "PAID";
    if (paid) {
      renderSent(recipient, amountLabel, recipient + " recibió " + amountLabel + " en créditos de API.", note);
      return;
    }
    if (stageNote) {
      stageNote.hidden = !note;
      stageNote.textContent = note ? "«" + note + "»" : "";
    }
    const push = charge.method === "push";
    if (qrWrap) {
      qrWrap.hidden = false;
      qrWrap.dataset.hasQr = "false";
    }
    if (qrImage) qrImage.hidden = true;
    if (sent) sent.hidden = true;
    if (doneBtn) doneBtn.hidden = true;

    if (resetBtn) {
      resetBtn.textContent = charge.status === "EXPIRED" || charge.status === "FAILED"
        ? "Intentar de nuevo"
        : "Cambiar datos";
    }

    say(
      "gift-stage-caption",
      charge.status === "CREATING" ? (push ? "Preparando el push CoDi del regalo…" : "Preparando el QR CoDi del regalo…") :
      charge.status === "FAILED" ? "No se pudo completar el cobro. Intenta de nuevo." :
      charge.status === "EXPIRED" ? (push ? "El push expiró. Genera uno nuevo." : "El QR expiró. Genera uno nuevo.") :
      push ? "Acepta la notificación CoDi en tu banco para enviar este regalo." :
      "Escanea con CoDi en tu banco para enviar este regalo.",
    );

    if (push || charge.status !== "PENDING" || !charge.qr_payload || !qrImage || !qrWrap) return;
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
    const summary = "Regalo enviado a " + recipient;
    deps.addActivity(note ? summary + " «" + note + "»" : summary, deps.peso(paidCharge.amount_mxn));
    void deps.notify(
      "Clabe402 · Regalo enviado",
      recipient + " recibió " + deps.peso(paidCharge.amount_mxn) + " MXN en créditos de API.",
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
    const rawRecipient = (recipientInput?.value ?? "").trim();
    const rawNote = (noteInput?.value ?? "").trim();
    const revision = sessionRevision;

    if (payment() === "voucher") {
      const email = el<HTMLInputElement>("gift-email")!;
      const senderInput = el<HTMLInputElement>("gift-sender-name")!;
      if (!balanceAvailable()) {
        renderCompose();
        return;
      }
      const parsed = giftVoucherInput.safeParse({
        recipient_email: email.value,
        amount_mxn: giftAmount,
        note: rawNote || undefined,
        sender_name: senderInput.value.trim() || undefined,
      });
      if (!parsed.success) {
        const field = parsed.error.issues[0]?.path[0];
        say("gift-error", field === "recipient_email" ? "Escribe un correo válido."
          : field === "sender_name" ? "Tu nombre admite hasta 60 caracteres."
          : "La dedicatoria admite hasta 140 caracteres.");
        (field === "recipient_email" ? email : field === "sender_name" ? senderInput : noteInput)?.focus();
        return;
      }

      submitting = true;
      clearError();
      renderCompose();
      try {
        const response = await fetch(deps.endpoint("/v1/gifts/vouchers"), {
          method: "POST",
          headers: deps.authenticatedHeaders(),
          body: JSON.stringify(parsed.data),
        });
        if (response.status === 402) {
          const data = await response.json().catch(() => null);
          if (revision !== sessionRevision) return;
          const balance = moneySchema.safeParse(data?.error?.balance_mxn);
          if (balance.success) deps.onBalanceChange(balance.data);
          say("gift-error", data?.error?.message ?? "Saldo disponible insuficiente para emitir este voucher.");
          return;
        }
        if (response.status === 429) throw new Error("Llegaste al límite de vouchers por hora. Intenta más tarde.");
        const result = giftVoucherResponseSchema.parse(await deps.reply(response));
        if (revision !== sessionRevision) return;
        deps.onBalanceChange(result.balance_mxn);
        deps.addActivity("Voucher emitido para " + result.recipient_email, deps.peso(result.amount_mxn));
        playTone("ping");
        showVoucher(result);
      } catch (error) {
        if (revision === sessionRevision) say("gift-error", deps.humanError(error));
      } finally {
        if (revision === sessionRevision) {
          submitting = false;
          renderCompose();
        }
      }
      return;
    }

    if (payment() === "balance") {
      const email = el<HTMLInputElement>("gift-email")!;
      const parsed = giftCertificateInput.safeParse({
        recipient_email: email.value,
        recipient_name: rawRecipient || undefined,
        amount_mxn: giftAmount,
        note: rawNote || undefined,
      });
      if (!parsed.success) {
        const invalidEmail = parsed.error.issues.some((issue) => issue.path[0] === "recipient_email");
        const invalidName = parsed.error.issues.some((issue) => issue.path[0] === "recipient_name");
        say("gift-error", invalidEmail ? "Escribe un correo válido."
          : invalidName ? "El nombre admite hasta 80 caracteres."
          : "La dedicatoria admite hasta 140 caracteres.");
        (invalidEmail ? email : invalidName ? recipientInput : noteInput)?.focus();
        return;
      }

      preference = "balance";
      submitting = true;
      clearError();
      renderCompose();
      try {
        const response = await fetch(deps.endpoint("/v1/gifts"), {
          method: "POST",
          headers: deps.authenticatedHeaders(),
          body: JSON.stringify(parsed.data),
        });
        if (response.status === 402) {
          const data = await response.json();
          if (revision !== sessionRevision) return;
          if (data?.error?.code === "insufficient_balance") {
            const balance = moneySchema.safeParse(data.error.balance_mxn);
            if (balance.success) deps.onBalanceChange(balance.data);
            say("gift-error", "Tu saldo disponible no alcanza para este regalo.");
            el("gift-use-qr")!.hidden = false;
            return;
          }
          throw new Error(data?.error?.message ?? "No se pudo enviar el regalo.");
        }
        const result = giftCertificateResponseSchema.parse(await deps.reply(response));
        if (revision !== sessionRevision) return;
        deps.onBalanceChange(result.balance_mxn);
        const recipient = result.recipient_name ?? result.recipient_handle ?? result.recipient_email;
        const amount = deps.peso(result.amount_mxn) + " MXN";
        const detail = result.recipient_invited
          ? "Se reservaron " + amount + " para " + recipient + ". Al entrar con su correo reclamará su saldo."
          : recipient + " recibió " + amount + " en créditos de API.";
        const emailStatus = result.email_dispatched
          ? "Envío del certificado por correo solicitado."
          : "No se pudo despachar el certificado por correo.";
        deps.addActivity("Regalo enviado a " + recipient, deps.peso(result.amount_mxn));
        playTone("ping");
        renderSent(recipient, amount, detail, rawNote, emailStatus);
      } catch (error) {
        if (revision === sessionRevision) say("gift-error", deps.humanError(error));
      } finally {
        if (revision === sessionRevision) {
          submitting = false;
          renderCompose();
        }
      }
      return;
    }

    const mode = payment();
    if (!isCodiPayment(mode)) return;

    const codiMethod = mode === "push" ? "push" : "qr";
    const phoneMx = el<HTMLInputElement>("gift-phone")!.value.replaceAll(/\s/g, "");
    if (codiMethod === "push" && !/^\d{10}$/.test(phoneMx)) {
      say("gift-error", "Escribe un celular mexicano de 10 dígitos para CoDi Push.");
      el<HTMLInputElement>("gift-phone")?.focus();
      return;
    }

    const email = el<HTMLInputElement>("gift-email")!;
    const parsedHandle = rawRecipient.startsWith("@") ? fundHandle.safeParse(rawRecipient) : undefined;
    const sender = deps.senderHandle();
    const senderName = (el<HTMLInputElement>("gift-sender-name")?.value ?? "").trim();
    const phoneFields = codiMethod === "push" ? { phone_mx: phoneMx } : {};
    const supporter = {
      ...(senderName ? { supporter_name: senderName } : sender ? { supporter_name: "@" + sender } : {}),
      ...(rawNote ? { supporter_note: rawNote } : {}),
    };

    if (parsedHandle?.success) {
      const parsed = fundInput.safeParse({
        handle: parsedHandle.data,
        method: codiMethod,
        amount_mxn: giftAmount,
        ...phoneFields,
        ...supporter,
      });
      if (!parsed.success) {
        say("gift-error", "Revisa el monto, el destinatario y la nota (máx. 140 caracteres).");
        return;
      }

      submitting = true;
      renderCompose();
      clearError();
      try {
        const response = await fetch(deps.endpoint("/v1/charges/codi/fund"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(parsed.data),
        });
        if (response.status === 404) {
          throw new Error("No encontramos la cuenta «" + parsedHandle.data + "». Pídele su nombre de cuenta de Clabe402.");
        }
        const created = chargeSchema.parse(await deps.reply(response));
        if (revision !== sessionRevision) return;
        await renderStage({ charge: created, recipient: "@" + parsedHandle.data, note: rawNote });
        if (created.status === "PENDING" || created.status === "CREATING") {
          startPolling(created.id);
        } else if (created.status === "PAID") {
          confirmPaid(created.id, created);
        }
      } catch (error) {
        if (revision === sessionRevision) say("gift-error", deps.humanError(error));
      } finally {
        if (revision === sessionRevision) {
          submitting = false;
          renderCompose();
        }
      }
      return;
    }

    const parsed = giftCodiInput.safeParse({
      recipient_email: email.value,
      recipient_name: rawRecipient || undefined,
      method: codiMethod,
      amount_mxn: giftAmount,
      ...phoneFields,
      ...supporter,
    });
    if (!parsed.success) {
      const field = parsed.error.issues[0]?.path[0];
      say("gift-error", field === "recipient_email" ? "Escribe un correo válido."
        : field === "recipient_name" ? "El nombre admite hasta 80 caracteres."
        : field === "phone_mx" ? "Escribe un celular mexicano de 10 dígitos."
        : "Revisa el monto y el método de pago.");
      (field === "phone_mx" ? el("gift-phone") : field === "recipient_email" ? email : recipientInput)?.focus();
      return;
    }

    submitting = true;
    renderCompose();
    clearError();
    try {
      const response = await fetch(deps.endpoint("/v1/charges/codi/gift"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed.data),
      });
      if (response.status === 404) {
        throw new Error("No encontramos esa cuenta de Clabe402. Revisa el correo o usa el nombre de cuenta.");
      }
      const created = chargeSchema.parse(await deps.reply(response));
      if (revision !== sessionRevision) return;
      const label = rawRecipient || email.value.trim();
      await renderStage({ charge: created, recipient: label, note: rawNote });
      if (created.status === "PENDING" || created.status === "CREATING") {
        startPolling(created.id);
      } else if (created.status === "PAID") {
        confirmPaid(created.id, created);
      }
    } catch (error) {
      if (revision === sessionRevision) say("gift-error", deps.humanError(error));
    } finally {
      if (revision === sessionRevision) {
        submitting = false;
        renderCompose();
      }
    }
  };

  for (const button of document.querySelectorAll<HTMLButtonElement>("[data-gift-amount]")) {
    button.addEventListener("click", () => {
      giftAmount = Number(button.dataset.giftAmount) as GiftAmount;
      if (preference === "balance" && !balanceAvailable()) preference = undefined;
      clearError();
      renderCompose();
    });
  }

  const choosePayment = (next: GiftPayment) => {
    if (deps.codiOnly && !isCodiPayment(next)) return;
    preference = next;
    clearError();
    renderCompose();
  };
  el("gift-pay-balance")?.addEventListener("click", () => choosePayment("balance"));
  el("gift-pay-qr")?.addEventListener("click", () => choosePayment("qr"));
  el("gift-pay-push")?.addEventListener("click", () => choosePayment("push"));
  el("gift-pay-voucher")?.addEventListener("click", () => choosePayment("voucher"));
  el("voucher-copy")?.addEventListener("click", () => void copyVoucher());
  el("voucher-download")?.addEventListener("click", () => void saveVoucher());
  el("voucher-again")?.addEventListener("click", leaveVoucher);
  el("gift-use-qr")?.addEventListener("click", () => {
    choosePayment("qr");
    focusRecipient();
  });

  el<HTMLFormElement>("gift-compose")?.addEventListener("submit", (event) => void handleSubmit(event));
  el("gift-reset")?.addEventListener("click", () => {
    const wasPaid = el("gift-stage")?.dataset.giftStatus === "paid";
    stopTimers();
    void renderStage(null);
    if (wasPaid) {
      const noteInput = el<HTMLInputElement>("gift-note-input");
      if (noteInput) noteInput.value = "";
      el<HTMLInputElement>("gift-email")!.value = "";
      el<HTMLInputElement>("gift-recipient")!.value = "";
      if (preference === "balance" && !balanceAvailable()) preference = undefined;
      renderCompose();
    }
    focusRecipient();
  });
  el("gift-done-companion")?.addEventListener("click", () => {
    deps.onGoCompanion();
  });

  renderCompose();

  return {
    refreshBalance: renderCompose,
    hasPending: () => Boolean(active && (active.charge.status === "PENDING" || active.charge.status === "CREATING")),
    onGiftReceived: (chargeId) => confirmPaid(chargeId),
    clear: () => {
      sessionRevision++;
      submitting = false;
      preference = undefined;
      stopTimers();
      hideVoucher();
      void renderStage(null);
      el<HTMLFormElement>("gift-compose")?.reset();
      renderCompose();
    },
    focusRecipient,
  };
}
