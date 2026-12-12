// Mints a paid voucher batch and prints the codes only after the CoDi payment is confirmed.
// The batch is one real charge for count × amount × uses; the codes redeem once Pey's signed webhook marks it PAID.
//
//   ADMIN_TOKEN=… node scripts/mint-vouchers.mjs --origin https://vitalik-satoshi.getanepub.com \
//     --count 5 --amount 10 --phone 5512345678
//
// --phone sends a CoDi Push to that number (recommended: approve it in your banking app).
// Without --phone it creates a QR charge and prints the payload and payment link instead.
// The charge expires in about 6 minutes; if it does, run the command again.
import { parseArgs } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { createInterface } from "node:readline/promises";

const { values } = parseArgs({ options: {
  origin: { type: "string" }, count: { type: "string", default: "5" }, amount: { type: "string", default: "10" },
  uses: { type: "string", default: "1" }, days: { type: "string", default: "14" },
  campaign: { type: "string", default: "amigos" }, phone: { type: "string" },
} });
const token = process.env.ADMIN_TOKEN;
if (!token || !values.origin?.startsWith("https://")) {
  console.error("Uso: ADMIN_TOKEN=… node scripts/mint-vouchers.mjs --origin https://HOST --count 5 --amount 10 [--phone 10dígitos]");
  process.exit(2);
}
const origin = new URL(values.origin).origin;

// 2FA estricto: la llave sola ya no autoriza datos. Se pide el OTP por correo y se
// cambia por una sesion corta; con el servidor en modo legado (sin 2FA) se usa la llave.
let authToken = token;
const codeResponse = await fetch(origin + "/v1/admin/auth/request-code", {
  method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
}).catch(() => null);
if (codeResponse?.status === 409) {
  console.error("Servidor sin 2FA por correo: usando la llave directa (modo legado).");
} else if (codeResponse?.ok) {
  const { email_masked } = await codeResponse.json().catch(() => ({}));
  console.error(`Te envié un código de 6 dígitos a ${email_masked ?? "tu correo"} (expira en 10 min).`);
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  const code = (await rl.question("Código: ")).trim();
  rl.close();
  const verifyResponse = await fetch(origin + "/v1/admin/auth/verify-code", {
    method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
  });
  if (!verifyResponse.ok) {
    console.error("Código inválido o expirado. Vuelve a correr el comando.");
    process.exit(1);
  }
  authToken = (await verifyResponse.json()).session_token;
} else {
  console.error("No se pudo pedir el código 2FA. Revisa ADMIN_API_KEY y el correo del panel.");
  process.exit(1);
}
const headers = { Authorization: "Bearer " + authToken, "Content-Type": "application/json" };

const response = await fetch(origin + "/v1/admin/vouchers", {
  method: "POST", headers,
  body: JSON.stringify({
    count: Number(values.count), amount_mxn: Number(values.amount), uses: Number(values.uses), days: Number(values.days),
    campaign: values.campaign, ...(values.phone ? { method: "push", phone_mx: values.phone } : { method: "qr" }),
  }),
});
const batch = await response.json();
if (!response.ok) { console.error("No se pudo crear el lote:", batch.error?.message ?? response.status); process.exit(1); }

console.error(`Lote de ${batch.vouchers} voucher(s) · cobro total $${batch.total_mxn} MXN · ${batch.uses} uso(s) c/u.`);
if (values.phone) console.error("Aprueba el CoDi Push en tu app del banco.");
else {
  console.error("Paga este cobro CoDi (QR):");
  console.error(batch.charge.qr_payload ?? "(sin payload)");
  if (batch.charge.payment_url) console.error("Enlace de pago:", batch.charge.payment_url);
}
console.error("Esperando la confirmación del webhook de Pey…");

const deadline = Date.now() + 7 * 60_000;
while (Date.now() < deadline) {
  await delay(3000);
  const status = await fetch(origin + "/v1/admin/vouchers/" + batch.charge.id, { headers }).then((r) => r.json()).catch(() => ({}));
  if (status.status === "PAID") {
    console.error("Pago confirmado. Códigos activos (se muestran una sola vez):");
    for (const code of batch.codes) console.log(code);
    process.exit(0);
  }
  if (status.status === "FAILED" || status.status === "EXPIRED") break;
}
console.error("El cobro no se confirmó a tiempo. Los códigos de este lote no sirven; vuelve a correr el comando.");
process.exit(1);
