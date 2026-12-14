import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";
import type { AdminOtpNotifier, LoginCodeNotifier } from "../ports/services.js";

export interface SesSender {
  send(command: SendEmailCommand): Promise<unknown>;
}

/**
 * OTP del Admin Console por SES v2 directo (misma cadena de credenciales/región
 * que el adaptador de regalos). El remitente debe ser una identidad verificada en SES.
 */
export class SesAdminOtpAdapter implements AdminOtpNotifier {
  private readonly client: SesSender;

  constructor(
    private readonly fromEmail: string,
    region: string,
    client?: SesSender,
    credentials?: { accessKeyId: string; secretAccessKey: string },
  ) {
    this.client = client ?? new SESv2Client({ region, credentials });
  }

  async sendAdminOtp(payload: { to: string; code: string; expiresMinutes: number }): Promise<boolean> {
    try {
      await this.client.send(new SendEmailCommand({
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
      return true;
    } catch {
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

  constructor(
    private readonly fromEmail: string,
    region: string,
    client?: SesSender,
    credentials?: { accessKeyId: string; secretAccessKey: string },
  ) {
    this.client = client ?? new SESv2Client({ region, credentials });
  }

  async sendLoginCode(payload: { to: string; code: string; expiresMinutes: number }): Promise<boolean> {
    try {
      await this.client.send(new SendEmailCommand({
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
      return true;
    } catch {
      return false;
    }
  }
}
