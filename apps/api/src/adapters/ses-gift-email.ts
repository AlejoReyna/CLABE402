import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";
import { logEmailSent, recipientDomain } from "./ses-delivery.js";
import type { GiftEmailNotifier, GiftEmailPayload } from "../ports/services.js";
import type { SesSender } from "./ses-otp-email.js";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const mxnFormat = new Intl.NumberFormat("es-MX", {
  style: "currency",
  currency: "MXN",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function safeHttpUrl(value: string | undefined, fallback: string): string {
  if (value) {
    try {
      const parsed = new URL(value);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") return parsed.toString();
    } catch {
      // Fall back to default public URL.
    }
  }
  return fallback;
}

function formatIssuedDate(iso: string): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  return new Intl.DateTimeFormat("es-MX", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "America/Mexico_City",
  }).format(new Date(parsed));
}

function formatIssuedDay(iso: string | undefined): string {
  if (!iso) return "";
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return "";
  return new Intl.DateTimeFormat("es-MX", {
    dateStyle: "medium",
    timeZone: "America/Mexico_City",
  }).format(new Date(parsed)).replace(/\./g, "");
}

function renderEmailShell({ subject, innerHtml, footerHtml }: { subject: string; innerHtml: string; footerHtml: string }): string {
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
          <tr><td>${innerHtml}</td></tr>
          ${footerHtml ? `<tr><td style="padding:16px 12px 0 12px;text-align:center;font-size:12px;line-height:1.5;color:#8e948f;">${footerHtml}</td></tr>` : ""}
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function renderGiftEmailMessage(
  payload: GiftEmailPayload,
  defaultPublicUrl = "https://www.clabe402.xyz",
): { subject: string; html: string; text: string } {
  const numericAmount = Number(payload.amount_mxn);
  if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
    throw new Error("Invalid amount_mxn");
  }
  const amountLabel = mxnFormat.format(numericAmount) + " MXN";
  const whole = Number.isInteger(numericAmount) ? String(numericAmount) : numericAmount.toFixed(2);
  const senderName = payload.sender_name?.trim().slice(0, 60) || "";
  const senderHandle = payload.sender_handle?.trim().slice(0, 64) || "";
  const sender = senderName || senderHandle || "Un amigo";
  const note = payload.note?.trim().slice(0, 140) || "";
  const ctaUrl = safeHttpUrl(payload.redeem_url, defaultPublicUrl);

  if (payload.template === "gift_voucher") {
    const code = payload.code?.trim().toUpperCase() || "";
    if (!code) throw new Error("Missing voucher code");
    const subject = `${sender} te regaló $${whole} MXN en Clabe402`;
    const day = formatIssuedDay(payload.issued_at);
    const expiry = formatIssuedDay(payload.expires_at);
    const handleLine = [senderName && senderHandle && senderHandle !== senderName ? senderHandle : "", day].filter(Boolean).join(" · ");
    const sans = "'Helvetica Neue',Helvetica,Arial,sans-serif";
    const mono = "'SFMono-Regular',Menlo,Consolas,'Courier New',monospace";
    const noteHtml = note
      ? `<div style="margin-top:6px;color:#9e2f1b;font-size:14px;line-height:1.45;font-style:italic;">&laquo;${escapeHtml(note)}&raquo;</div>`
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
                ${handleLine ? `<span style="color:#5c3d0a;">${escapeHtml(handleLine)}</span>` : ""}
                ${noteHtml}
              </td>
              <td valign="bottom" align="right" style="font-family:${sans};padding-left:12px;">
                <div style="font-size:10px;font-weight:800;letter-spacing:0.16em;color:#7a4e08;padding-bottom:8px;">CÓDIGO</div>
                <div style="display:inline-block;border:2px dashed #7a4e08;background-color:#fff8dc;padding:12px 16px;border-radius:8px;font-family:${mono};font-size:18px;font-weight:600;letter-spacing:0.08em;color:#3b2604;">${escapeHtml(code)}</div>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin-top:18px;">
      <tr>
        <td align="center" style="padding:6px 0;">
          <a href="${escapeHtml(ctaUrl)}" style="display:inline-block;background-color:#191b18;color:#f6cb58;text-decoration:none;font-family:${sans};font-weight:800;font-size:15px;padding:13px 28px;border-radius:8px;">Canjear mi boleto</a>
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
      note ? `Nota: «${note}»` : "",
      "",
      `Código: ${code}`,
      `Canjear: ${ctaUrl}`,
      expiry ? `Canjéalo antes del ${expiry}.` : "",
      "Créditos de cómputo prepagados para Clabe402, no retirables en efectivo.",
    ].filter((line, i, all) => line !== "" || all[i - 1] !== "").join("\n");
    return { subject, html, text };
  }

  // Default: balance-credited gift (CoDi QR/Push gift or direct balance transfer).
  const recipientLabel = payload.recipient_name?.trim() || payload.recipient_handle?.trim() || "";
  const recipientLine = recipientLabel
    ? `Para <strong style="color:#f3f1e9;">${escapeHtml(recipientLabel)}</strong>`
    : "Para tu cuenta de Clabe402";
  const subject = `${sender} te regaló ${amountLabel} en créditos de IA (Clabe402)`;
  const issuedDate = formatIssuedDate(payload.issued_at);
  const claimHintHtml = payload.recipient_invited
    ? `<p style="margin:10px 0 0 0;font-size:13px;line-height:1.5;color:#3d2f0f;">Entra a Clabe402 con este correo (<strong>${escapeHtml(payload.recipient_email)}</strong>) para activar tu cuenta y usar tu saldo.</p>`
    : "";
  const noteBlockHtml = note
    ? `<tr>
        <td style="padding:0 28px 18px 28px;">
          <div style="background-color:rgba(25,27,24,0.10);border-left:3px solid #191b18;border-radius:0 8px 8px 0;padding:11px 14px;color:#191b18;font-size:14px;line-height:1.45;font-style:italic;">
            &laquo;${escapeHtml(note)}&raquo;
          </div>
        </td>
      </tr>`
    : "";

  const innerHtml = `
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#f6cb58;background-image:linear-gradient(145deg,#fae084 0%,#f6cb58 38%,#d89f2a 76%,#f3c854 100%);border:1px solid #ffe49c;border-radius:18px;overflow:hidden;box-shadow:0 18px 40px rgba(0,0,0,0.45);">
      <tr>
        <td style="padding:20px 28px 16px 28px;border-bottom:1px solid rgba(25,27,24,0.14);">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
            <tr>
              <td style="vertical-align:middle;">
                <span style="display:inline-block;width:28px;height:28px;line-height:28px;text-align:center;background-color:#191b18;color:#f6cb58;border-radius:7px;font-weight:800;font-size:15px;vertical-align:middle;">C</span>
                <span style="margin-left:8px;font-size:19px;font-weight:800;letter-spacing:-0.03em;color:#191b18;vertical-align:middle;">Clabe402</span>
              </td>
              <td align="right" style="vertical-align:middle;">
                <span style="display:inline-block;padding:5px 11px;border-radius:999px;background-color:#191b18;color:#f6cb58;font-size:10px;font-weight:800;letter-spacing:0.08em;text-transform:uppercase;">BOLETO DORADO · REGALO ACREDITADO</span>
              </td>
            </tr>
          </table>
        </td>
      </tr>
      <tr>
        <td style="padding:24px 28px 16px 28px;">
          <div style="font-size:11px;font-weight:800;letter-spacing:0.12em;text-transform:uppercase;color:#4f3b0d;margin-bottom:6px;">CRÉDITOS DE CÓMPUTO PREPAGADOS</div>
          <h1 style="margin:0 0 8px 0;font-size:25px;line-height:1.18;letter-spacing:-0.03em;color:#191b18;">Recibiste créditos de Clabe402</h1>
          <p style="margin:0;font-size:14px;line-height:1.5;color:#2e240c;">
            <strong style="color:#191b18;">${escapeHtml(sender)}</strong> te regaló saldo prepagado para usar modelos de IA sin tarjeta ni suscripciones.
          </p>
          ${claimHintHtml}
        </td>
      </tr>
      <tr>
        <td style="padding:0 28px 18px 28px;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#191b18;border:1px solid #3c341d;border-radius:14px;">
            <tr>
              <td style="padding:20px 22px;">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                  <tr>
                    <td>
                      <div style="font-size:11px;color:#aeb4af;text-transform:uppercase;letter-spacing:0.08em;margin-bottom:6px;">Saldo acreditado</div>
                      <div style="font-size:34px;font-weight:800;letter-spacing:-0.04em;color:#f6cb58;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">${escapeHtml(amountLabel)}</div>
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
      <tr>
        <td style="padding:14px 28px 24px 28px;border-top:1px dashed rgba(25,27,24,0.28);">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
            <tr>
              <td style="vertical-align:middle;padding-right:12px;">
                <div style="font-size:10px;font-weight:800;letter-spacing:0.1em;text-transform:uppercase;color:#4f3b0d;">Folio</div>
                <div style="margin-top:2px;font-size:12px;font-weight:700;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:#191b18;">${escapeHtml(payload.gift_id)}</div>
                <div style="margin-top:4px;font-size:11px;color:#3d2f0f;">${escapeHtml(issuedDate)}</div>
              </td>
              <td align="right" style="vertical-align:middle;">
                <a href="${escapeHtml(ctaUrl)}" style="display:inline-block;background-color:#191b18;color:#f6cb58;text-decoration:none;font-weight:800;font-size:14px;padding:12px 20px;border-radius:10px;white-space:nowrap;">Abrir Clabe402 &rarr;</a>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>`;
  const footerHtml = "Créditos de cómputo prepagados para Clabe402, no retirables en efectivo.";
  const html = renderEmailShell({ subject, innerHtml, footerHtml });
  const text = [
    "Clabe402 - Boleto Dorado (Regalo acreditado)",
    "",
    `${sender} te regaló ${amountLabel} en créditos de IA.`,
    ...(recipientLabel ? [`Para: ${recipientLabel}`] : []),
    ...(payload.recipient_invited ? [`Entra con este correo (${payload.recipient_email}) para activar tu cuenta y usar tu saldo.`] : []),
    ...(note ? [`Nota: «${note}»`] : []),
    "",
    `Abrir Clabe402: ${ctaUrl}`,
    `Folio: ${payload.gift_id}`,
    "",
    "Créditos de cómputo prepagados para Clabe402, no retirables en efectivo.",
  ].join("\n");

  return { subject, html, text };
}

/**
 * Envía correos de regalo y vouchers directamente por AWS SES v2 usando el mismo remitente
 * verificado y credenciales que el flujo de acceso con correo (sin requerir Lambda aparte).
 */
export class SesGiftEmailAdapter implements GiftEmailNotifier {
  private readonly client: SesSender;

  constructor(
    private readonly fromEmail: string,
    region: string,
    private readonly defaultPublicUrl = "https://www.clabe402.xyz",
    client?: SesSender,
    credentials?: { accessKeyId: string; secretAccessKey: string },
  ) {
    this.client = client ?? new SESv2Client({ region, credentials });
  }

  async sendGiftCertificate(payload: GiftEmailPayload): Promise<boolean> {
    const recipient = payload.recipient_email?.trim() ?? "";
    if (!EMAIL_RE.test(recipient)) return false;

    try {
      const email = renderGiftEmailMessage(payload, this.defaultPublicUrl);
      const result = await this.client.send(
        new SendEmailCommand({
          FromEmailAddress: this.fromEmail,
          Destination: { ToAddresses: [recipient] },
          Content: {
            Simple: {
              Subject: { Data: email.subject, Charset: "UTF-8" },
              Body: {
                Html: { Data: email.html, Charset: "UTF-8" },
                Text: { Data: email.text, Charset: "UTF-8" },
              },
            },
          },
        }),
      );
      logEmailSent("gift", recipient, result);
      return true;
    } catch (error) {
      console.error({
        event: "ses_gift_email_failed",
        to_domain: recipientDomain(recipient),
        gift_id: payload.gift_id,
        template: payload.template ?? "gift",
        error: error instanceof Error ? `${error.name}: ${error.message}` : "unknown_error",
      });
      return false;
    }
  }
}
