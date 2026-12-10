/**
 * Voucher de regalo con código: la tarjeta negra (en pantalla y como PNG 1200×1200).
 * Solo presentación: el flujo de emisión vive en gift.ts.
 * Sin estilos inline (CSP style-src 'self'): todo el estilo está en gift-voucher.css.
 */
import "./gift-voucher.css";

const zone = "America/Mexico_City";
const logoSrc = "/logo.png";
const fontStack = '"Geist", "Avenir Next", "Helvetica Neue", system-ui, sans-serif';
const monoStack = 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace';

export interface VoucherCard {
  code: string;
  amount: string;
  senderName?: string;
  senderHandle: string;
  note?: string;
  issuedAt: string;
}

/** «9 dic 2026», siempre en hora de la Ciudad de México. */
export function shortDate(iso: string): string {
  const parts = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short", year: "numeric", timeZone: zone })
    .formatToParts(new Date(iso));
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value ?? "";
  return [part("day"), part("month").replace(".", ""), part("year")].join(" ");
}

/** Monto sin decimales cuando es entero: «50.000000» → «$50». */
export function wholePesos(amount: string): string {
  const value = Number(amount);
  return "$" + (Number.isInteger(value) ? String(value) : value.toFixed(2));
}

export const handleLabel = (handle: string) => (handle.startsWith("@") ? handle : "@" + handle);

/** Las dos primeras líneas del remitente: «De {nombre}» y «{@handle} · {fecha}». */
export function senderLines(card: VoucherCard): { name: string; meta: string } {
  const handle = handleLabel(card.senderHandle);
  const date = shortDate(card.issuedAt);
  return card.senderName
    ? { name: card.senderName, meta: handle + " · " + date }
    : { name: handle, meta: date };
}

/** Esqueleto de la vista emitida. Los textos se llenan con textContent en fillVoucher. */
export function renderVoucherStage(): string {
  return `<section id="gift-voucher" class="gift-voucher" aria-labelledby="gift-voucher-title" hidden>
    <h3 id="gift-voucher-title" class="visually-hidden">Voucher de regalo emitido</h3>
    <p id="gift-voucher-status" class="gift-voucher-status" role="status"></p>
    <figure class="voucher-card" aria-labelledby="voucher-card-label">
      <figcaption id="voucher-card-label" class="visually-hidden"></figcaption>
      <div class="voucher-top" aria-hidden="true">
        <span class="voucher-brand"><img src="${logoSrc}" alt="" width="26" height="26">Clabe402</span>
        <span>Voucher de regalo</span>
      </div>
      <p class="voucher-amount" aria-hidden="true"><span id="voucher-amount">$50</span><small>MXN</small></p>
      <div class="voucher-row">
        <p class="voucher-from" aria-hidden="true">De <b id="voucher-from-name"></b><br><span id="voucher-from-meta"></span>
          <span id="voucher-from-note" class="voucher-note"></span></p>
        <div class="voucher-code">
          <span id="voucher-code-label">Código</span>
          <b id="voucher-code" aria-labelledby="voucher-code-label voucher-code"></b>
        </div>
      </div>
    </figure>
    <p class="gift-voucher-warning"><strong>Este código no se vuelve a mostrar.</strong> Cópialo o descarga la tarjeta antes de salir.</p>
    <div class="gift-voucher-actions">
      <button id="voucher-copy" class="primary" type="button">Copiar código</button>
      <button id="voucher-download" class="secondary" type="button">Descargar tarjeta</button>
    </div>
    <p id="gift-voucher-feedback" class="gift-voucher-feedback" role="status"></p>
    <p id="gift-voucher-email" class="subtle gift-voucher-line"></p>
    <p id="gift-voucher-expiry" class="subtle gift-voucher-line"></p>
    <button id="voucher-again" class="secondary gift-voucher-again" type="button">Regalar otro</button>
  </section>`;
}

const setText = (id: string, text: string) => {
  const target = document.getElementById(id);
  if (target) target.textContent = text;
};

export function fillVoucher(card: VoucherCard): void {
  const { name, meta } = senderLines(card);
  const amount = wholePesos(card.amount);
  setText("voucher-amount", amount);
  setText("voucher-from-name", name);
  setText("voucher-from-meta", meta);
  setText("voucher-from-note", card.note ? "«" + card.note + "»" : "");
  setText("voucher-code", card.code);
  setText("voucher-card-label", [
    "Voucher de regalo Clabe402 por " + amount + " MXN.",
    "De " + name + ", " + meta + ".",
    card.note ? "Dedicatoria: " + card.note + "." : "",
    "Código " + card.code + ".",
  ].filter(Boolean).join(" "));
}

/* ---------- PNG 1200×1200 (mismas medidas que el diseño, a escala 2×) ---------- */

export const VOUCHER_PNG_SIZE = 1200;

let logoPromise: Promise<HTMLImageElement | null> | undefined;
const loadLogo = () => {
  logoPromise ??= new Promise((resolve) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => {
      logoPromise = undefined;
      resolve(null);
    };
    image.src = logoSrc;
  });
  return logoPromise;
};

/** Texto con tracking manual: ctx.letterSpacing no existe en todos los WebView. */
function spaced(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, tracking: number, align: "left" | "right" = "left") {
  const chars = [...text];
  const width = chars.reduce((sum, char) => sum + ctx.measureText(char).width, 0) + tracking * (chars.length - 1);
  let cursor = align === "right" ? x - width : x;
  ctx.textAlign = "left";
  for (const char of chars) {
    ctx.fillText(char, cursor, y);
    cursor += ctx.measureText(char).width + tracking;
  }
  return width;
}

/** Recorta la dedicatoria para que quepa a la izquierda de la caja del código. */
function fit(ctx: CanvasRenderingContext2D, text: string, max: number) {
  if (ctx.measureText(text).width <= max) return text;
  let cut = text;
  while (cut.length > 1 && ctx.measureText(cut + "…»").width > max) cut = cut.slice(0, -1);
  return cut.trimEnd() + "…»";
}

export async function drawVoucher(card: VoucherCard): Promise<HTMLCanvasElement> {
  const size = VOUCHER_PNG_SIZE;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Tu navegador no puede dibujar la tarjeta.");
  await document.fonts?.ready;

  // Fondo y tarjeta: 960 px con margen de 120, relleno de 7 % (67 px).
  ctx.fillStyle = "#1a1a1a";
  ctx.fillRect(0, 0, size, size);
  const inset = 120;
  const pad = 67;
  const left = inset + pad;
  const right = size - inset - pad;
  const bottom = size - inset - pad;
  ctx.fillStyle = "#000";
  ctx.fillRect(inset, inset, size - inset * 2, size - inset * 2);
  ctx.textBaseline = "alphabetic";

  // Arriba: águila + CLABE402 y «VOUCHER DE REGALO».
  const logo = await loadLogo();
  if (logo) ctx.drawImage(logo, left, 187, 52, 52);
  ctx.fillStyle = "#fff";
  ctx.font = `400 26px ${fontStack}`;
  spaced(ctx, "CLABE402", left + (logo ? 72 : 0), 222, 26 * 0.14);
  ctx.fillStyle = "#8a8a8a";
  spaced(ctx, "VOUCHER DE REGALO", right, 213, 26 * 0.14, "right");

  // Monto enorme + MXN.
  const amount = wholePesos(card.amount);
  ctx.fillStyle = "#fff";
  ctx.font = `700 300px ${fontStack}`;
  const amountWidth = spaced(ctx, amount, left, 620, -300 * 0.04);
  ctx.fillStyle = "#8a8a8a";
  ctx.font = `500 48px ${fontStack}`;
  spaced(ctx, "MXN", left + amountWidth + 29, 646, 48 * 0.1);

  // Divisoria.
  ctx.fillStyle = "#333";
  ctx.fillRect(left, 849, right - left, 2);

  // Abajo a la derecha: CÓDIGO y la caja punteada.
  ctx.font = `500 32px ${monoStack}`;
  const codeWidth = [...card.code].reduce((sum, char) => sum + ctx.measureText(char).width, 0) + 32 * 0.08 * (card.code.length - 1);
  const boxWidth = codeWidth + 40;
  const boxHeight = 76;
  const boxTop = bottom - boxHeight;
  ctx.strokeStyle = "#555";
  ctx.lineWidth = 2;
  ctx.setLineDash([6, 5]);
  ctx.strokeRect(right - boxWidth + 1, boxTop + 1, boxWidth - 2, boxHeight - 2);
  ctx.setLineDash([]);
  ctx.fillStyle = "#fff";
  spaced(ctx, card.code, right - 20, boxTop + 49, 32 * 0.08, "right");
  ctx.fillStyle = "#8a8a8a";
  ctx.font = `400 20px ${fontStack}`;
  spaced(ctx, "CÓDIGO", right, boxTop - 14, 20 * 0.14, "right");

  // Abajo a la izquierda: De {nombre}, {@handle} · fecha, «nota».
  const { name, meta } = senderLines(card);
  const maxText = right - left - boxWidth - 36;
  // Tres renglones de 42 px que terminan en el borde inferior del contenido (como en el diseño).
  const [first, second, third] = card.note ? [920, 962, 1004] : [962, 1004, 0];
  ctx.font = `400 28px ${fontStack}`;
  ctx.fillStyle = "#bdbdbd";
  ctx.fillText("De ", left, first);
  const deWidth = ctx.measureText("De ").width;
  ctx.fillStyle = "#fff";
  ctx.font = `500 28px ${fontStack}`;
  ctx.fillText(fit(ctx, name, maxText - deWidth).replace(/…»$/, "…"), left + deWidth, first);
  ctx.font = `400 28px ${fontStack}`;
  ctx.fillStyle = "#bdbdbd";
  ctx.fillText(meta, left, second);
  if (card.note) ctx.fillText(fit(ctx, "«" + card.note + "»", maxText), left, third);
  return canvas;
}

export const voucherFileName = (code: string) => "clabe402-voucher-" + code + ".png";

export async function downloadVoucher(card: VoucherCard): Promise<void> {
  const canvas = await drawVoucher(card);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("No se pudo generar la imagen.");
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = voucherFileName(card.code);
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
