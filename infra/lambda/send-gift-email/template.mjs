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

export function validateEvent(event, defaultAppUrl = "https://refillmx.app") {
  if (!event || typeof event !== "object") {
    throw new Error("Event payload must be a JSON object.");
  }

  const recipientEmail = typeof event.recipient_email === "string" ? event.recipient_email.trim() : "";
  if (!EMAIL_RE.test(recipientEmail)) {
    throw new Error("Invalid recipient_email.");
  }

  const numericAmount = Number(event.amount_mxn);
  if (!Number.isFinite(numericAmount) || numericAmount <= 0 || numericAmount > 100000) {
    throw new Error("Invalid amount_mxn.");
  }

  const note = typeof event.note === "string" ? event.note.trim().slice(0, 140) : "";
  const giftId = typeof event.gift_id === "string" && event.gift_id.trim()
    ? event.gift_id.trim().slice(0, 64)
    : "GIFT-" + Date.now().toString(36).toUpperCase();

  return {
    giftId,
    recipientEmail,
    recipientHandle: normalizeHandle(event.recipient_handle, ""),
    senderHandle: normalizeHandle(event.sender_handle, "Un desarrollador"),
    amountLabel: mxnFormat.format(numericAmount) + " MXN",
    note,
    ctaUrl: safeHttpUrl(typeof event.redeem_url === "string" && event.redeem_url ? event.redeem_url : defaultAppUrl, defaultAppUrl),
    issuedAt: typeof event.issued_at === "string" && event.issued_at ? event.issued_at : new Date().toISOString(),
  };
}

export function renderGiftEmail(gift) {
  const subject = `${gift.senderHandle} te regalo ${gift.amountLabel} en creditos de API (Clabe402)`;
  const recipientLine = gift.recipientHandle
    ? `Para <strong style="color:#f3f1e9;">${escapeHtml(gift.recipientHandle)}</strong>`
    : "Para tu cuenta de Clabe402";

  const noteBlockHtml = gift.note
    ? `<tr>
        <td style="padding:0 28px 20px 28px;">
          <div style="background:#221f16;border-left:3px solid #f6cb58;border-radius:0 8px 8px 0;padding:12px 14px;color:#ffdc78;font-size:14px;line-height:1.45;font-style:italic;">
            &laquo;${escapeHtml(gift.note)}&raquo;
          </div>
        </td>
      </tr>`
    : "";

  const html = `<!doctype html>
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
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:520px;background-color:#1d2020;border:1px solid #343838;border-radius:16px;overflow:hidden;">
          <tr>
            <td style="padding:20px 28px;background-color:#191c1c;border-bottom:1px solid #2d3131;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td style="vertical-align:middle;">
                    <span style="display:inline-block;width:26px;height:26px;line-height:26px;text-align:center;background-color:#f6cb58;color:#191b18;border-radius:6px;font-weight:800;font-size:15px;vertical-align:middle;">C</span>
                    <span style="margin-left:8px;font-size:18px;font-weight:800;letter-spacing:-0.03em;color:#f3f1e9;vertical-align:middle;">Clabe<span style="color:#f6cb58;">402</span></span>
                  </td>
                  <td align="right" style="vertical-align:middle;">
                    <span style="display:inline-block;padding:4px 10px;border-radius:999px;background-color:#3b3320;border:1px solid #a68235;color:#ffdc78;font-size:11px;font-weight:700;letter-spacing:0.04em;">CERTIFICADO DE REGALO</span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <tr>
            <td style="padding:26px 28px 16px 28px;">
              <h1 style="margin:0 0 8px 0;font-size:22px;line-height:1.25;letter-spacing:-0.03em;color:#f3f1e9;">Recibiste creditos de API</h1>
              <p style="margin:0;font-size:14px;line-height:1.5;color:#aeb4af;">
                <strong style="color:#f3f1e9;">${escapeHtml(gift.senderHandle)}</strong> te envio un certificado de creditos de computo prepagados para seguir trabajando sin cortar el hilo.
              </p>
            </td>
          </tr>

          <tr>
            <td style="padding:0 28px 20px 28px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#181a19;border:1px solid #3e413a;border-radius:12px;">
                <tr>
                  <td style="padding:18px 20px;">
                    <div style="font-size:12px;color:#aeb4af;text-transform:uppercase;letter-spacing:0.06em;margin-bottom:6px;">Saldo acreditado</div>
                    <div style="font-size:32px;font-weight:800;letter-spacing:-0.04em;color:#f6cb58;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">${escapeHtml(gift.amountLabel)}</div>
                    <div style="margin-top:10px;font-size:13px;color:#aeb4af;">${recipientLine}</div>
                    <div style="margin-top:10px;">
                      <span style="display:inline-block;padding:3px 9px;border-radius:6px;background-color:#273b2a;border:1px solid #4f7a4c;color:#a9d9a4;font-size:12px;font-weight:700;">Listo para usar en tu editor</span>
                    </div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          ${noteBlockHtml}

          <tr>
            <td style="padding:0 28px 24px 28px;">
              <a href="${escapeHtml(gift.ctaUrl)}" style="display:block;text-align:center;background-color:#f6cb58;color:#201c12;text-decoration:none;font-weight:700;font-size:15px;padding:13px 18px;border-radius:9px;">Abrir Clabe402</a>
            </td>
          </tr>

          <tr>
            <td style="padding:16px 28px 20px 28px;border-top:1px solid #2d3131;background-color:#191c1c;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="font-size:12px;color:#aeb4af;line-height:1.45;">
                <tr>
                  <td>
                    Folio: <span style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:#f3f1e9;">${escapeHtml(gift.giftId)}</span>
                  </td>
                </tr>
                <tr>
                  <td style="padding-top:8px;">
                    Creditos de computo prepagados para Clabe402, no retirables en efectivo. Integrado con CoDi a traves del API de pey.
                  </td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const textLines = [
    "Clabe402 - Certificado de regalo",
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
