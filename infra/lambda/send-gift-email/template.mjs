const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const HANDLE_RE = /^@?[a-zA-Z0-9_-]{1,64}$/;

const mxnFormat = new Intl.NumberFormat("es-MX", {
  style: "currency",
  currency: "MXN",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function safeHttpUrl(value, fallbackUrl) {
  try {
    const parsed = new URL(value);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
  } catch {
    // Fall back to default public URL.
  }
  return fallbackUrl;
}

function normalizeHandle(raw, fallback) {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (!trimmed || !HANDLE_RE.test(trimmed)) return fallback;
  return trimmed.startsWith("@") ? trimmed : "@" + trimmed;
}

function formatIssuedDate(iso) {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  return new Intl.DateTimeFormat("es-MX", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "America/Mexico_City",
  }).format(new Date(parsed));
}

function formatIssuedDay(iso) {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return "";
  return new Intl.DateTimeFormat("es-MX", { dateStyle: "medium", timeZone: "America/Mexico_City" })
    .format(new Date(parsed)).replace(/\./g, "");
}

const GIFT_CODE_RE = /^[A-Z0-9]{4,8}(?:-[A-Z0-9]{4,8}){1,3}$/;

function parsePositiveAmount(raw, fieldName = "amount_mxn") {
  const numericAmount = Number(raw);
  if (!Number.isFinite(numericAmount) || numericAmount <= 0 || numericAmount > 100000) {
    throw new Error(`Invalid ${fieldName}.`);
  }
  return numericAmount;
}

function parseOptionalAmount(raw) {
  if (raw === undefined || raw === null || raw === "") return "";
  const numeric = Number(raw);
  if (!Number.isFinite(numeric) || numeric < 0 || numeric > 1000000) return "";
  return mxnFormat.format(numeric) + " MXN";
}

export function validateEvent(event, defaultAppUrl = "https://refillmx.app") {
  if (!event || typeof event !== "object") {
    throw new Error("Event payload must be a JSON object.");
  }

  const recipientEmail = typeof event.recipient_email === "string" ? event.recipient_email.trim() : "";
  if (!EMAIL_RE.test(recipientEmail)) {
    throw new Error("Invalid recipient_email.");
  }

  const numericAmount = parsePositiveAmount(event.amount_mxn, "amount_mxn");
  const note = typeof event.note === "string" ? event.note.trim().slice(0, 140) : "";
  const giftId = typeof event.gift_id === "string" && event.gift_id.trim()
    ? event.gift_id.trim().slice(0, 64)
    : "GIFT-" + Date.now().toString(36).toUpperCase();

  return {
    template: typeof event.template === "string" ? event.template.trim() : "gift",
    giftId,
    recipientEmail,
    recipientHandle: normalizeHandle(event.recipient_handle, ""),
    senderHandle: normalizeHandle(event.sender_handle, "Un desarrollador"),
    amountLabel: mxnFormat.format(numericAmount) + " MXN",
    amountValue: numericAmount,
    code: typeof event.code === "string" && GIFT_CODE_RE.test(event.code.trim().toUpperCase())
      ? event.code.trim().toUpperCase() : "",
    senderName: typeof event.sender_name === "string" ? event.sender_name.trim().slice(0, 60) : "",
    expiresAt: typeof event.expires_at === "string" ? event.expires_at : "",
    balanceLabel: parseOptionalAmount(event.balance_mxn),
    note,
    failureReason: typeof event.failure_reason === "string" ? event.failure_reason.trim().slice(0, 180) : "",
    paymentMethod: typeof event.payment_method === "string" && event.payment_method.trim()
      ? event.payment_method.trim().slice(0, 48)
      : "CoDi (0% comisión)",
    ctaUrl: safeHttpUrl(typeof event.redeem_url === "string" && event.redeem_url ? event.redeem_url : defaultAppUrl, defaultAppUrl),
    issuedAt: typeof event.issued_at === "string" && event.issued_at ? event.issued_at : new Date().toISOString(),
  };
}

function renderEmailShell({ subject, innerHtml, footerHtml }) {
  return `<!doctype html>
<html lang="es-MX">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="color-scheme" content="dark">
  <title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background-color:#151717;color:#f3f1e9;font-family:'Avenir Next','Segoe UI',system-ui,-apple-system,sans-serif;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#151717;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:540px;">
          <tr>
            <td>
              ${innerHtml}
            </td>
          </tr>
          <tr>
            <td style="padding:16px 12px 0 12px;text-align:center;font-size:12px;line-height:1.5;color:#8e948f;">
              ${footerHtml}
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

/** Renders the Golden Ticket ("Boleto Dorado") gift certificate email. */
export function renderGiftEmail(gift) {
  const subject = `${gift.senderHandle} te regalo ${gift.amountLabel} en creditos de API (Clabe402)`;
  const recipientLine = gift.recipientHandle
    ? `Para <strong style="color:#f3f1e9;">${escapeHtml(gift.recipientHandle)}</strong>`
    : "Para tu cuenta de Clabe402";
  const issuedDate = formatIssuedDate(gift.issuedAt);

  const noteBlockHtml = gift.note
    ? `<tr>
        <td style="padding:0 28px 18px 28px;">
          <div style="background-color:rgba(25,27,24,0.10);border-left:3px solid #191b18;border-radius:0 8px 8px 0;padding:11px 14px;color:#191b18;font-size:14px;line-height:1.45;font-style:italic;">
            &laquo;${escapeHtml(gift.note)}&raquo;
          </div>
        </td>
      </tr>`
    : "";

  const innerHtml = `
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#f6cb58;background-image:linear-gradient(145deg,#fae084 0%,#f6cb58 38%,#d89f2a 76%,#f3c854 100%);border:1px solid #ffe49c;border-radius:18px;overflow:hidden;box-shadow:0 18px 40px rgba(0,0,0,0.45);">
      <!-- Top foil header -->
      <tr>
        <td style="padding:20px 28px 16px 28px;border-bottom:1px solid rgba(25,27,24,0.14);">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
            <tr>
              <td style="vertical-align:middle;">
                <span style="display:inline-block;width:28px;height:28px;line-height:28px;text-align:center;background-color:#191b18;color:#f6cb58;border-radius:7px;font-weight:800;font-size:15px;vertical-align:middle;">C</span>
                <span style="margin-left:8px;font-size:19px;font-weight:800;letter-spacing:-0.03em;color:#191b18;vertical-align:middle;">Clabe402</span>
              </td>
              <td align="right" style="vertical-align:middle;">
                <span style="display:inline-block;padding:5px 11px;border-radius:999px;background-color:#191b18;color:#f6cb58;font-size:10px;font-weight:800;letter-spacing:0.08em;text-transform:uppercase;">BOLETO DORADO · CERTIFICADO DE REGALO</span>
              </td>
            </tr>
          </table>
        </td>
      </tr>

      <!-- Title & sender -->
      <tr>
        <td style="padding:24px 28px 16px 28px;">
          <div style="font-size:11px;font-weight:800;letter-spacing:0.12em;text-transform:uppercase;color:#4f3b0d;margin-bottom:6px;">VALE DE CÓMPUTO PREPAGADO</div>
          <h1 style="margin:0 0 8px 0;font-size:25px;line-height:1.18;letter-spacing:-0.03em;color:#191b18;">Recibiste créditos de API</h1>
          <p style="margin:0;font-size:14px;line-height:1.5;color:#2e240c;">
            <strong style="color:#191b18;">${escapeHtml(gift.senderHandle)}</strong> te envió un boleto dorado de créditos prepagados para seguir programando sin cortar el hilo.
          </p>
        </td>
      </tr>

      <!-- Dark contrasting inset ticket face -->
      <tr>
        <td style="padding:0 28px 18px 28px;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#191b18;border:1px solid #3c341d;border-radius:14px;">
            <tr>
              <td style="padding:20px 22px;">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                  <tr>
                    <td>
                      <div style="font-size:11px;color:#aeb4af;text-transform:uppercase;letter-spacing:0.08em;margin-bottom:6px;">Saldo acreditado</div>
                      <div style="font-size:34px;font-weight:800;letter-spacing:-0.04em;color:#f6cb58;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">${escapeHtml(gift.amountLabel)}</div>
                      <div style="margin-top:10px;font-size:13px;color:#aeb4af;">${recipientLine}</div>
                    </td>
                    <td align="right" style="vertical-align:top;">
                      <span style="display:inline-block;padding:4px 10px;border-radius:999px;background-color:#273b2a;border:1px solid #4f7a4c;color:#a9d9a4;font-size:11px;font-weight:700;">Listo para usar</span>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
          </table>
        </td>
      </tr>

      ${noteBlockHtml}

      <!-- Perforated ticket tear line with side notches -->
      <tr>
        <td style="padding:0;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
            <tr>
              <td width="14" style="width:14px;height:28px;background-color:#151717;border-radius:0 14px 14px 0;">&nbsp;</td>
              <td style="padding:0 10px;vertical-align:middle;">
                <div style="border-top:2px dashed rgba(25,27,24,0.34);height:1px;line-height:1px;">&nbsp;</div>
              </td>
              <td width="14" style="width:14px;height:28px;background-color:#151717;border-radius:14px 0 0 14px;">&nbsp;</td>
            </tr>
          </table>
        </td>
      </tr>

      <!-- Ticket stub: folio + CTA -->
      <tr>
        <td style="padding:14px 28px 24px 28px;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
            <tr>
              <td style="vertical-align:middle;padding-right:12px;">
                <div style="font-size:10px;font-weight:800;letter-spacing:0.1em;text-transform:uppercase;color:#4f3b0d;">Folio del boleto</div>
                <div style="margin-top:2px;font-size:13px;font-weight:700;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:#191b18;">${escapeHtml(gift.giftId)}</div>
                <div style="margin-top:4px;font-size:11px;color:#3d2f0f;">${escapeHtml(issuedDate)}</div>
              </td>
              <td align="right" style="vertical-align:middle;">
                <a href="${escapeHtml(gift.ctaUrl)}" style="display:inline-block;background-color:#191b18;color:#f6cb58;text-decoration:none;font-weight:800;font-size:14px;padding:12px 20px;border-radius:10px;white-space:nowrap;">Abrir Clabe402 &rarr;</a>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>`;

  const footerHtml = `Créditos de cómputo prepagados para Clabe402, no retirables en efectivo. Integrado con CoDi a través del API de pey.`;
  const html = renderEmailShell({ subject, innerHtml, footerHtml });

  const textLines = [
    "Clabe402 - Boleto Dorado (Certificado de regalo)",
    "",
    `${gift.senderHandle} te regalo ${gift.amountLabel} en creditos de API.`,
    ...(gift.recipientHandle ? [`Destinatario: ${gift.recipientHandle}`] : []),
    ...(gift.note ? [`Nota: "${gift.note}"`] : []),
    "",
    `Abrir Clabe402: ${gift.ctaUrl}`,
    `Folio: ${gift.giftId}`,
    "",
    "Creditos de computo prepagados para Clabe402, no retirables en efectivo.",
  ];

  return { subject, html, text: textLines.join("\n") };
}

/** Renders the payment credited confirmation email. */
export function renderPaymentCreditedEmail(payment) {
  const subject = `Pago acreditado: +${payment.amountLabel} en tu saldo de Clabe402`;
  const issuedDate = formatIssuedDate(payment.issuedAt);
  const recipientLine = payment.recipientHandle
    ? `Cuenta <strong style="color:#f3f1e9;">${escapeHtml(payment.recipientHandle)}</strong>`
    : "Tu cuenta de Clabe402";

  const balanceRow = payment.balanceLabel
    ? `<tr>
        <td style="padding:8px 0 0 0;font-size:13px;color:#aeb4af;">Saldo disponible actual</td>
        <td align="right" style="padding:8px 0 0 0;font-size:13px;font-weight:700;color:#f3f1e9;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">${escapeHtml(payment.balanceLabel)}</td>
      </tr>`
    : "";

  const innerHtml = `
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#1d2020;border:1px solid #3c593b;border-radius:18px;overflow:hidden;box-shadow:0 18px 40px rgba(0,0,0,0.35);">
      <tr>
        <td style="height:4px;background-color:#a9d9a4;background-image:linear-gradient(90deg,#4f7a4c,#a9d9a4,#f6cb58);line-height:4px;font-size:0;">&nbsp;</td>
      </tr>
      <tr>
        <td style="padding:20px 28px;background-color:#191c1c;border-bottom:1px solid #2d3131;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
            <tr>
              <td style="vertical-align:middle;">
                <span style="display:inline-block;width:26px;height:26px;line-height:26px;text-align:center;background-color:#f6cb58;color:#191b18;border-radius:6px;font-weight:800;font-size:15px;vertical-align:middle;">C</span>
                <span style="margin-left:8px;font-size:18px;font-weight:800;letter-spacing:-0.03em;color:#f3f1e9;vertical-align:middle;">Clabe<span style="color:#f6cb58;">402</span></span>
              </td>
              <td align="right" style="vertical-align:middle;">
                <span style="display:inline-block;padding:4px 10px;border-radius:999px;background-color:#223424;border:1px solid #4f7a4c;color:#a9d9a4;font-size:11px;font-weight:700;letter-spacing:0.05em;">PAGO ACREDITADO</span>
              </td>
            </tr>
          </table>
        </td>
      </tr>

      <tr>
        <td style="padding:26px 28px 16px 28px;">
          <h1 style="margin:0 0 8px 0;font-size:22px;line-height:1.22;letter-spacing:-0.03em;color:#f3f1e9;">Tu recarga ya está acreditada</h1>
          <p style="margin:0;font-size:14px;line-height:1.5;color:#aeb4af;">
            Confirmamos tu pago vía <strong style="color:#f3f1e9;">${escapeHtml(payment.paymentMethod)}</strong>. Tus peticiones al API Gateway ya pueden continuar con tu misma API key.
          </p>
        </td>
      </tr>

      <tr>
        <td style="padding:0 28px 20px 28px;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#161a17;border:1px solid #354c35;border-radius:14px;">
            <tr>
              <td style="padding:18px 20px;">
                <div style="font-size:11px;color:#a9d9a4;text-transform:uppercase;letter-spacing:0.08em;margin-bottom:6px;">Monto acreditado</div>
                <div style="font-size:32px;font-weight:800;letter-spacing:-0.04em;color:#a9d9a4;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">+${escapeHtml(payment.amountLabel)}</div>
                <div style="margin-top:8px;font-size:13px;color:#aeb4af;">${recipientLine}</div>

                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin-top:14px;padding-top:12px;border-top:1px dashed #2f3b30;">
                  ${balanceRow}
                  <tr>
                    <td style="padding:6px 0 0 0;font-size:13px;color:#aeb4af;">Método</td>
                    <td align="right" style="padding:6px 0 0 0;font-size:13px;color:#f3f1e9;">${escapeHtml(payment.paymentMethod)}</td>
                  </tr>
                  <tr>
                    <td style="padding:6px 0 0 0;font-size:13px;color:#aeb4af;">Folio</td>
                    <td align="right" style="padding:6px 0 0 0;font-size:12px;color:#f3f1e9;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">${escapeHtml(payment.giftId)}</td>
                  </tr>
                  <tr>
                    <td style="padding:6px 0 0 0;font-size:13px;color:#aeb4af;">Fecha</td>
                    <td align="right" style="padding:6px 0 0 0;font-size:12px;color:#aeb4af;">${escapeHtml(issuedDate)}</td>
                  </tr>
                </table>
              </td>
            </tr>
          </table>
        </td>
      </tr>

      <tr>
        <td style="padding:0 28px 26px 28px;">
          <a href="${escapeHtml(payment.ctaUrl)}" style="display:block;text-align:center;background-color:#f6cb58;color:#191b18;text-decoration:none;font-weight:800;font-size:15px;padding:13px 18px;border-radius:10px;">Ir a mi panel de Clabe402</a>
        </td>
      </tr>
    </table>`;

  const footerHtml = `Recibo de recarga prepagada para Clabe402. Integrado con CoDi a través del API de pey.`;
  const html = renderEmailShell({ subject, innerHtml, footerHtml });

  const textLines = [
    "Clabe402 - Pago acreditado",
    "",
    `Se acreditaron +${payment.amountLabel} a tu cuenta.`,
    ...(payment.balanceLabel ? [`Saldo actual: ${payment.balanceLabel}`] : []),
    `Metodo: ${payment.paymentMethod}`,
    `Folio: ${payment.giftId}`,
    `Fecha: ${issuedDate}`,
    "",
    `Ir a Clabe402: ${payment.ctaUrl}`,
  ];

  return { subject, html, text: textLines.join("\n") };
}

/** Renders the payment failed / expired notification email. */
export function renderPaymentFailedEmail(payment) {
  const subject = `No se pudo completar tu recarga de ${payment.amountLabel} (Clabe402)`;
  const issuedDate = formatIssuedDate(payment.issuedAt);
  const reason = payment.failureReason || "El cobro CoDi expiró o fue cancelado antes de confirmarse.";
  const recipientLine = payment.recipientHandle
    ? `Cuenta <strong style="color:#f3f1e9;">${escapeHtml(payment.recipientHandle)}</strong>`
    : "Tu cuenta de Clabe402";

  const innerHtml = `
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#1d2020;border:1px solid #6b3634;border-radius:18px;overflow:hidden;box-shadow:0 18px 40px rgba(0,0,0,0.35);">
      <tr>
        <td style="height:4px;background-color:#e57373;background-image:linear-gradient(90deg,#c94a4a,#e57373,#f6cb58);line-height:4px;font-size:0;">&nbsp;</td>
      </tr>
      <tr>
        <td style="padding:20px 28px;background-color:#191c1c;border-bottom:1px solid #2d3131;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
            <tr>
              <td style="vertical-align:middle;">
                <span style="display:inline-block;width:26px;height:26px;line-height:26px;text-align:center;background-color:#f6cb58;color:#191b18;border-radius:6px;font-weight:800;font-size:15px;vertical-align:middle;">C</span>
                <span style="margin-left:8px;font-size:18px;font-weight:800;letter-spacing:-0.03em;color:#f3f1e9;vertical-align:middle;">Clabe<span style="color:#f6cb58;">402</span></span>
              </td>
              <td align="right" style="vertical-align:middle;">
                <span style="display:inline-block;padding:4px 10px;border-radius:999px;background-color:#3a2020;border:1px solid #8c4542;color:#f4a6a3;font-size:11px;font-weight:700;letter-spacing:0.05em;">PAGO NO COMPLETADO</span>
              </td>
            </tr>
          </table>
        </td>
      </tr>

      <tr>
        <td style="padding:26px 28px 16px 28px;">
          <h1 style="margin:0 0 8px 0;font-size:22px;line-height:1.22;letter-spacing:-0.03em;color:#f3f1e9;">No pudimos acreditar tu recarga</h1>
          <p style="margin:0;font-size:14px;line-height:1.5;color:#aeb4af;">
            Tu intento de recarga vía <strong style="color:#f3f1e9;">${escapeHtml(payment.paymentMethod)}</strong> no se completó. No se realizó ningún cargo ni movimiento a tu saldo.
          </p>
        </td>
      </tr>

      <tr>
        <td style="padding:0 28px 18px 28px;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#1a1616;border:1px solid #4d2e2d;border-radius:14px;">
            <tr>
              <td style="padding:18px 20px;">
                <div style="font-size:11px;color:#f4a6a3;text-transform:uppercase;letter-spacing:0.08em;margin-bottom:6px;">Monto no acreditado</div>
                <div style="font-size:30px;font-weight:800;letter-spacing:-0.04em;color:#f4a6a3;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">${escapeHtml(payment.amountLabel)}</div>
                <div style="margin-top:8px;font-size:13px;color:#aeb4af;">${recipientLine}</div>

                <div style="margin-top:12px;background-color:#2a1b1b;border-left:3px solid #e57373;border-radius:0 8px 8px 0;padding:10px 12px;color:#f6c8c6;font-size:13px;line-height:1.45;">
                  ${escapeHtml(reason)}
                </div>

                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin-top:12px;padding-top:10px;border-top:1px dashed #3d2a2a;">
                  <tr>
                    <td style="padding:4px 0 0 0;font-size:13px;color:#aeb4af;">Folio</td>
                    <td align="right" style="padding:4px 0 0 0;font-size:12px;color:#f3f1e9;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">${escapeHtml(payment.giftId)}</td>
                  </tr>
                  <tr>
                    <td style="padding:6px 0 0 0;font-size:13px;color:#aeb4af;">Fecha</td>
                    <td align="right" style="padding:6px 0 0 0;font-size:12px;color:#aeb4af;">${escapeHtml(issuedDate)}</td>
                  </tr>
                </table>
              </td>
            </tr>
          </table>
        </td>
      </tr>

      <tr>
        <td style="padding:0 28px 26px 28px;">
          <a href="${escapeHtml(payment.ctaUrl)}" style="display:block;text-align:center;background-color:#f6cb58;color:#191b18;text-decoration:none;font-weight:800;font-size:15px;padding:13px 18px;border-radius:10px;">Generar nuevo cobro CoDi</a>
        </td>
      </tr>
    </table>`;

  const footerHtml = `Si tu banco descontó el monto por error, contáctanos con el folio <span style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:#f3f1e9;">${escapeHtml(payment.giftId)}</span>. Integrado con CoDi a través del API de pey.`;
  const html = renderEmailShell({ subject, innerHtml, footerHtml });

  const textLines = [
    "Clabe402 - Pago no completado",
    "",
    `No se pudo acreditar tu recarga de ${payment.amountLabel}.`,
    `Motivo: ${reason}`,
    `Folio: ${payment.giftId}`,
    `Fecha: ${issuedDate}`,
    "",
    `Intentar de nuevo en Clabe402: ${payment.ctaUrl}`,
  ];

  return { subject, html, text: textLines.join("\n") };
}

/** Dispatches to the requested email template ("gift", "payment_credited", or "payment_failed"). */
/** Gift voucher: golden Boleto Dorado with amount, sender, and redeem code. */
export function renderGiftVoucherEmail(gift) {
  if (!gift.code) throw new Error("Invalid code.");
  const whole = Number.isInteger(gift.amountValue) ? String(gift.amountValue) : gift.amountValue.toFixed(2);
  const sender = gift.senderName || gift.senderHandle;
  const subject = `${sender} te regaló $${whole} MXN en Clabe402`;
  const day = formatIssuedDay(gift.issuedAt);
  const expiry = formatIssuedDay(gift.expiresAt);
  const handleLine = [gift.senderName ? gift.senderHandle : "", day].filter(Boolean).join(" · ");
  const sans = "'Helvetica Neue',Helvetica,Arial,sans-serif";
  const mono = "'SFMono-Regular',Menlo,Consolas,'Courier New',monospace";

  const noteHtml = gift.note
    ? `<div style="margin-top:6px;color:#9e2f1b;font-size:14px;line-height:1.45;font-style:italic;">&laquo;${escapeHtml(gift.note)}&raquo;</div>`
    : "";
  const innerHtml = `
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#f6cb58;background-image:linear-gradient(145deg,#fae084 0%,#f6cb58 38%,#d89f2a 76%,#f3c854 100%);border:1px solid #ffe49c;border-radius:18px;overflow:hidden;box-shadow:0 18px 40px rgba(0,0,0,0.45);">
      <tr>
        <td style="padding:22px 28px 12px 28px;border-bottom:1px dashed rgba(25,27,24,0.22);">
          <div style="font:700 11px/1.2 Georgia,serif;letter-spacing:0.14em;text-transform:uppercase;color:#7a4e08;margin-bottom:8px;">Kubo · Vale por $${escapeHtml(whole)} MXN</div>
          <span style="display:inline-block;padding:5px 11px;border-radius:999px;background-color:#191b18;color:#f6cb58;font-size:10px;font-weight:800;letter-spacing:0.08em;text-transform:uppercase;">BOLETO DORADO · CÓDIGO DE REGALO</span>
        </td>
      </tr>
      <tr>
        <td style="padding:28px 28px 8px 28px;font-family:${sans};">
          <span style="font-size:86px;line-height:1;font-weight:700;letter-spacing:-0.04em;color:#3b2604;">$${escapeHtml(whole)}</span>
          <span style="font-size:22px;letter-spacing:0.1em;color:#5c3d0a;padding-left:8px;">MXN</span>
        </td>
      </tr>
      <tr>
        <td style="padding:8px 28px 26px 28px;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
            <tr>
              <td valign="bottom" style="font-family:${sans};font-size:15px;line-height:1.5;color:#3b2604;">
                <span style="color:#5c3d0a;">De</span> <strong>${escapeHtml(sender)}</strong><br>
                <span style="color:#5c3d0a;">${escapeHtml(handleLine)}</span>
                ${noteHtml}
              </td>
              <td valign="bottom" align="right" style="font-family:${sans};padding-left:12px;">
                <div style="font-size:10px;font-weight:800;letter-spacing:0.16em;color:#7a4e08;padding-bottom:8px;">CÓDIGO</div>
                <div style="display:inline-block;border:2px dashed #7a4e08;background-color:#fff8dcb3;padding:12px 16px;border-radius:8px;font-family:${mono};font-size:18px;font-weight:600;letter-spacing:0.08em;color:#3b2604;">${escapeHtml(gift.code)}</div>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin-top:18px;">
      <tr>
        <td align="center" style="padding:6px 0;">
          <a href="${escapeHtml(gift.ctaUrl)}" style="display:inline-block;background-color:#191b18;color:#f6cb58;text-decoration:none;font-family:${sans};font-weight:800;font-size:15px;padding:13px 28px;border-radius:8px;">Canjear mi boleto</a>
        </td>
      </tr>
      <tr>
        <td align="center" style="padding:10px 12px 0 12px;font-family:${sans};font-size:12px;line-height:1.5;color:#8a8a8a;">
          Créditos de cómputo prepagados para Clabe402, no retirables en efectivo.${expiry ? ` Canjéalo antes del ${escapeHtml(expiry)}.` : ""}
        </td>
      </tr>
    </table>`;
  const html = renderEmailShell({ subject, innerHtml, footerHtml: "" });

  const text = [
    "Clabe402 - Boleto dorado (código de regalo)",
    "",
    `$${whole} MXN`,
    `De: ${sender}${handleLine ? ` (${handleLine})` : ""}`,
    gift.note ? `Nota: «${gift.note}»` : "",
    "",
    `Código: ${gift.code}`,
    `Canjear: ${gift.ctaUrl}`,
    expiry ? `Canjéalo antes del ${expiry}.` : "",
    "Créditos de cómputo prepagados para Clabe402, no retirables en efectivo.",
  ].filter((line, i, all) => line !== "" || all[i - 1] !== "").join("\n");

  return { subject, html, text };
}

export function renderEmailByTemplate(payload) {
  switch (payload.template) {
    case "gift_voucher":
      return renderGiftVoucherEmail(payload);
    case "payment_credited":
      return renderPaymentCreditedEmail(payload);
    case "payment_failed":
      return renderPaymentFailedEmail(payload);
    case "gift":
    default:
      return renderGiftEmail(payload);
  }
}
