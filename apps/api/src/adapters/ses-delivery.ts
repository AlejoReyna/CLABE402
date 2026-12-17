import {
  DeleteSuppressedDestinationCommand,
  GetSuppressedDestinationCommand,
  type GetSuppressedDestinationCommandOutput,
} from "@aws-sdk/client-sesv2";

/** Tipo de correo, solo para los registros (nunca se registra el código ni la dirección completa). */
export type SesEmailKind = "login_code" | "admin_otp" | "gift";

/** Cliente para leer y limpiar la lista de supresión de la cuenta SES (el SESv2Client real lo cumple). */
export interface SesSuppressionClient {
  send(command: GetSuppressedDestinationCommand | DeleteSuppressedDestinationCommand): Promise<unknown>;
}

export const recipientDomain = (email: string) => email.split("@")[1]?.trim().toLowerCase() ?? "";

export function errorLabel(error: unknown) {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return "unknown_error";
}

/** Registro de un envío aceptado por SES: con el MessageId se puede rastrear el correo en SES. */
export function logEmailSent(kind: SesEmailKind, to: string, result: unknown) {
  const messageId = (result as { MessageId?: unknown } | undefined)?.MessageId;
  console.log({
    event: "ses_email_sent",
    kind,
    to_domain: recipientDomain(to),
    message_id: typeof messageId === "string" ? messageId : undefined,
  });
}

export function logEmailFailed(kind: SesEmailKind, to: string, error: unknown) {
  console.error({ event: "ses_email_failed", kind, to_domain: recipientDomain(to), error: errorLabel(error) });
}

const DENIED = new Set(["AccessDeniedException", "AccessDenied", "UnauthorizedOperation"]);

/**
 * SES acepta el envío a una dirección que está en la lista de supresión de la cuenta y luego no la entrega: la
 * persona nunca recibe nada y el gateway no se entera. Eso pasa con los correos de Gmail que rebotaron mientras el
 * dominio no estaba autenticado (sin DKIM alineado). Antes de mandar un código que la persona pidió para sí misma,
 * esto revisa la lista y quita la dirección si está ahí por un rebote. Una queja (marcó el correo como spam) se
 * respeta y no se toca. Necesita ses:GetSuppressedDestination y ses:DeleteSuppressedDestination; sin esos permisos
 * lo registra una vez y deja de intentarlo, y el envío sigue igual que antes.
 */
export class SesSuppressionCleaner {
  private denied = false;

  constructor(private readonly client: SesSuppressionClient) {}

  async clearBounce(to: string, kind: SesEmailKind): Promise<void> {
    if (this.denied) return;
    const toDomain = recipientDomain(to);
    try {
      const out = await this.client.send(new GetSuppressedDestinationCommand({ EmailAddress: to })) as
        GetSuppressedDestinationCommandOutput | undefined;
      const entry = out?.SuppressedDestination;
      if (!entry?.Reason) return;
      if (entry.Reason !== "BOUNCE") {
        console.warn({ event: "ses_recipient_suppressed", kind, to_domain: toDomain, reason: entry.Reason });
        return;
      }
      await this.client.send(new DeleteSuppressedDestinationCommand({ EmailAddress: to }));
      console.warn({
        event: "ses_suppression_cleared",
        kind,
        to_domain: toDomain,
        reason: entry.Reason,
        suppressed_at: entry.LastUpdateTime instanceof Date ? entry.LastUpdateTime.toISOString() : undefined,
      });
    } catch (error) {
      const name = error instanceof Error ? error.name : "";
      if (name === "NotFoundException") return;
      if (DENIED.has(name)) {
        this.denied = true;
        console.warn({
          event: "ses_suppression_check_denied",
          kind,
          hint: "Da ses:GetSuppressedDestination y ses:DeleteSuppressedDestination al usuario IAM del gateway",
        });
        return;
      }
      console.warn({ event: "ses_suppression_check_failed", kind, to_domain: toDomain, error: errorLabel(error) });
    }
  }
}

/** Buzones gratuitos: SES no puede firmar por ellos, así que Gmail rechaza o manda a spam lo que salga "de" ellos. */
const FREE_MAIL_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "yahoo.com", "icloud.com", "me.com",
  "proton.me", "protonmail.com", "aol.com",
]);

export function senderWarning(fromEmail: string | undefined) {
  if (!fromEmail) return undefined;
  const domain = recipientDomain(fromEmail.replace(/^.*<|>.*$/g, ""));
  if (FREE_MAIL_DOMAINS.has(domain)) {
    return `El remitente es @${domain}: Gmail exige que el remitente sea de un dominio autenticado (DKIM/SPF alineados ` +
      "con DMARC). Usa una dirección @clabe402.xyz en EMAIL_LOGIN_FROM_EMAIL / ADMIN_2FA_FROM_EMAIL.";
  }
  return undefined;
}

/** Al arrancar: de qué dominio salen los correos y por qué región, sin la dirección completa. */
export function logEmailSender(loginFrom: string | undefined, adminFrom: string | undefined, region: string) {
  if (!loginFrom && !adminFrom) return;
  const loginDomain = loginFrom ? recipientDomain(loginFrom) : undefined;
  const adminDomain = adminFrom ? recipientDomain(adminFrom) : undefined;
  console.log({ event: "email_sender", login_from_domain: loginDomain, admin_from_domain: adminDomain, region });
  for (const warning of new Set([senderWarning(loginFrom), senderWarning(adminFrom)])) {
    if (warning) console.warn({ event: "email_sender_warning", warning });
  }
}
