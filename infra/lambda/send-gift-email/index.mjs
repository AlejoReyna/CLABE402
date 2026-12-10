import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";
import { renderEmailByTemplate, validateEvent } from "./template.mjs";

const REGION = process.env.AWS_REGION || "us-east-2";
const FROM_EMAIL = process.env.SES_FROM_EMAIL || "";
const DEFAULT_APP_URL = process.env.APP_PUBLIC_URL || "https://refillmx.app";

const ses = new SESv2Client({ region: REGION });

export async function handler(event) {
  if (!FROM_EMAIL) {
    throw new Error("SES_FROM_EMAIL environment variable is required.");
  }

  const gift = validateEvent(event, DEFAULT_APP_URL);
  const email = renderEmailByTemplate(gift);

  const response = await ses.send(
    new SendEmailCommand({
      FromEmailAddress: FROM_EMAIL,
      Destination: {
        ToAddresses: [gift.recipientEmail],
      },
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

  return {
    ok: true,
    gift_id: gift.giftId,
    message_id: response.MessageId ?? null,
    recipient_email: gift.recipientEmail,
    amount_mxn: gift.amountLabel,
  };
}
