import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";
import type { AdminOtpNotifier, LoginCodeNotifier } from "../ports/services.js";
import {
  SesSuppressionCleaner,
  logEmailFailed,
  logEmailSent,
  type SesSuppressionClient,
} from "./ses-delivery.js";

export interface SesSender {
  send(command: SendEmailCommand): Promise<unknown>;
}

/**
 * OTP del Admin Console por SES v2 directo (misma cadena de credenciales/región
 * que el adaptador de regalos). El remitente debe ser una identidad verificada en SES.
 */
export class SesAdminOtpAdapter implements AdminOtpNotifier {
  private readonly client: SesSender;
  private readonly cleaner?: SesSuppressionCleaner;

  constructor(
    private readonly fromEmail: string,
    region: string,
    client?: SesSender,
    credentials?: { accessKeyId: string; secretAccessKey: string },
    /** Lista de supresión de SES. Por omisión el mismo SESv2Client real; con un cliente de prueba, ninguno. */
    suppression?: SesSuppressionClient,
  ) {
    const real = client ? undefined : new SESv2Client({ region, credentials });
    this.client = client ?? real!;
    const suppressionClient = suppression ?? real;
    this.cleaner = suppressionClient ? new SesSuppressionCleaner(suppressionClient) : undefined;
  }

  async sendAdminOtp(payload: { to: string; code: string; expiresMinutes: number }): Promise<boolean> {
    await this.cleaner?.clearBounce(payload.to, "admin_otp");
    try {
      const result = await this.client.send(new SendEmailCommand({
        FromEmailAddress: this.fromEmail,
        Destination: { ToAddresses: [payload.to] },
        Content: {
          Simple: {
            Subject: { Data: "Tu código de acceso al panel Clabe402", Charset: "UTF-8" },
            Body: {
              Text: {
                Data: [
                  `Tu código de acceso al Admin Console de Clabe402 es: ${payload.code}`,
                  "",
                  `Expira en ${payload.expiresMinutes} minutos y solo sirve una vez.`,
                  "Si no pediste este código, ignora este correo: nadie podrá entrar sin él.",
                  "Nunca compartas este código con nadie.",
                ].join("\n"),
                Charset: "UTF-8",
              },
            },
          },
        },
      }));
      logEmailSent("admin_otp", payload.to, result);
      return true;
    } catch (error) {
      logEmailFailed("admin_otp", payload.to, error);
      return false;
    }
  }
}

/**
 * Código para entrar a la plataforma Clabe402 (registro y entrada con correo). Mismo SES que el OTP del panel,
 * pero otra clase y otro texto: este correo nunca habla del panel admin ni sirve para entrar a él.
 */
export class SesLoginCodeAdapter implements LoginCodeNotifier {
  private readonly client: SesSender;
  private readonly cleaner?: SesSuppressionCleaner;

  constructor(
    private readonly fromEmail: string,
    region: string,
    client?: SesSender,
    credentials?: { accessKeyId: string; secretAccessKey: string },
    /** Lista de supresión de SES. Por omisión el mismo SESv2Client real; con un cliente de prueba, ninguno. */
    suppression?: SesSuppressionClient,
  ) {
    const real = client ? undefined : new SESv2Client({ region, credentials });
    this.client = client ?? real!;
    const suppressionClient = suppression ?? real;
    this.cleaner = suppressionClient ? new SesSuppressionCleaner(suppressionClient) : undefined;
  }

  async sendLoginCode(payload: { to: string; code: string; expiresMinutes: number }): Promise<boolean> {
    await this.cleaner?.clearBounce(payload.to, "login_code");
    try {
      const result = await this.client.send(new SendEmailCommand({
        FromEmailAddress: this.fromEmail,
        Destination: { ToAddresses: [payload.to] },
        Content: {
          Simple: {
            Subject: { Data: "Tu código para entrar a Clabe402", Charset: "UTF-8" },
            Body: {
              Text: {
                Data: [
                  `Tu código para entrar a Clabe402 es: ${payload.code}`,
                  "",
                  `Expira en ${payload.expiresMinutes} minutos y solo sirve una vez.`,
                  "Si no pediste este código, ignora este correo: nadie podrá entrar sin él.",
                  "Nunca compartas este código con nadie.",
                ].join("\n"),
                Charset: "UTF-8",
              },
            },
          },
        },
      }));
      logEmailSent("login_code", payload.to, result);
      return true;
    } catch (error) {
      logEmailFailed("login_code", payload.to, error);
      return false;
    }
  }
}
