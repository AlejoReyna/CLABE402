import figuras from "./figuras.json";

/**
 * Logo de la portada: Sor Juana, el Arco de la Independencia y el ajolote en puntos dorados, en miniatura.
 * Se alternan cada 2 s (1.3 s quietos, 0.7 s de transformación con la curva enfatizada de Material 3).
 * Los puntos salen de las mismas figuras del hero (/portada, shapes de hero-aguila), submuestreados.
 */
type Shape = { id: string; aspect: number; scale: number; x: Float32Array; y: Float32Array; w: Float32Array };

const HOLD_MS = 1300;
const MORPH_MS = 700;
const GOLD = "201,201,207";

function decode(entry: { id: string; aspect: number; scale: number; pts: string }): Shape {
  const raw = Uint8Array.from(atob(entry.pts), (c) => c.charCodeAt(0));
  const n = raw.length / 3;
  const x = new Float32Array(n), y = new Float32Array(n), w = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    x[i] = raw[i * 3]! / 255;
    y[i] = raw[i * 3 + 1]! / 255;
    w[i] = raw[i * 3 + 2]! / 255;
  }
  return { id: entry.id, aspect: entry.aspect, scale: entry.scale, x, y, w };
}

/** cubic-bezier(0.2, 0, 0, 1) (M3 emphasized), resuelta por bisección. */
function emphasized(t: number) {
  const bez = (p1: number, p2: number, s: number) => 3 * (1 - s) ** 2 * s * p1 + 3 * (1 - s) * s * s * p2 + s ** 3;
  let lo = 0, hi = 1;
  for (let i = 0; i < 18; i++) {
    const mid = (lo + hi) / 2;
    if (bez(0.2, 0, mid) < t) lo = mid; else hi = mid;
  }
  return bez(0, 1, (lo + hi) / 2);
}

export function startLogoDots(canvas: HTMLCanvasElement, reduceMotion: boolean) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const shapes = (figuras as { id: string; aspect: number; scale: number; pts: string }[]).map(decode);
  const n = Math.min(...shapes.map((s) => s.x.length));
  const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
  const cssW = canvas.clientWidth || 40, cssH = canvas.clientHeight || 32;
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  const W = canvas.width, H = canvas.height;

  // Posiciones en píxeles del canvas para cada figura, centradas y con su proporción.
  const placed = shapes.map((shape) => {
    const box = Math.min(W / shape.aspect, H) * 0.96 * Math.min(shape.scale, 1);
    const px = new Float32Array(n), py = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      px[i] = W / 2 + (shape.x[i]! - 0.5) * box * shape.aspect;
      // Los puntos vienen del hero en WebGL (Y hacia arriba): se voltean para el canvas 2D (Y hacia abajo).
      py[i] = H / 2 - (shape.y[i]! - 0.5) * box;
    }
    return { px, py, w: shape.w };
  });
  // Cada punto viaja a un destino barajado: la transformación se ve como un remolino, no como un deslizamiento.
  const order = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(((i * 2654435761) >>> 0) % (i + 1));
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  const dot = 0.9 * dpr;
  const BUCKETS = 8;
  const bucketX = Array.from({ length: BUCKETS }, () => new Float32Array(n));
  const bucketY = Array.from({ length: BUCKETS }, () => new Float32Array(n));
  const bucketN = new Int32Array(BUCKETS);

  // Brillo al cuadrado: los rasgos (cara, ventanas del Arco, branquias) se leen aun en 40 × 32 px.
  // Los puntos se agrupan por opacidad para pintar cada grupo de una sola vez.
  const draw = (from: number, to: number, t: number, now: number) => {
    ctx.clearRect(0, 0, W, H);
    const a = placed[from]!, b = placed[to]!;
    const e = emphasized(t);
    const swirl = Math.sin(Math.PI * e);
    const shimmer = reduceMotion ? 0 : now / 900;
    bucketN.fill(0);
    for (let i = 0; i < n; i++) {
      const k = t > 0 ? order[i]! : i;
      const fx = a.px[i]!, fy = a.py[i]!;
      const tx = b.px[k]!, ty = b.py[k]!;
      let x = fx + (tx - fx) * e;
      let y = fy + (ty - fy) * e;
      if (swirl > 0) {
        const dx = x - W / 2, dy = y - H / 2;
        x += -dy * 0.35 * swirl;
        y += dx * 0.35 * swirl;
      }
      const bright = a.w[i]! + (b.w[k]! - a.w[i]!) * e;
      const glint = reduceMotion ? 1 : 0.85 + 0.15 * Math.sin(shimmer + i * 0.37);
      const level = Math.min(BUCKETS - 1, Math.floor(bright * bright * glint * BUCKETS));
      const m = bucketN[level]!++;
      bucketX[level]![m] = x;
      bucketY[level]![m] = y;
    }
    ctx.fillStyle = `rgb(${GOLD})`;
    for (let level = 0; level < BUCKETS; level++) {
      const count = bucketN[level]!;
      if (!count) continue;
      ctx.globalAlpha = 0.04 + 0.96 * ((level + 0.5) / BUCKETS) ** 1.6;
      ctx.beginPath();
      const xs = bucketX[level]!, ys = bucketY[level]!;
      for (let j = 0; j < count; j++) ctx.rect(xs[j]! - dot / 2, ys[j]! - dot / 2, dot, dot);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  };

  // Tras una transformación los puntos quedan en el orden barajado: se reasignan para que la siguiente parta de ahí.
  const remap = (index: number) => {
    const p = placed[index]!;
    const px = new Float32Array(n), py = new Float32Array(n), w = new Float32Array(n);
    for (let i = 0; i < n; i++) { const k = order[i]!; px[i] = p.px[k]!; py[i] = p.py[k]!; w[i] = p.w[k]!; }
    placed[index] = { px, py, w };
  };

  let current = 0;
  if (reduceMotion) {
    // Sin movimiento: cambia de figura cada 2 s sin transformación.
    draw(0, 0, 0, 0);
    setInterval(() => { current = (current + 1) % shapes.length; draw(current, current, 0, 0); }, HOLD_MS + MORPH_MS);
    return;
  }
  let phaseStart = performance.now();
  let morphing = false;
  const frame = (now: number) => {
    if (document.hidden) { phaseStart = now; requestAnimationFrame(frame); return; }
    const next = (current + 1) % shapes.length;
    const elapsed = now - phaseStart;
    if (!morphing && elapsed >= HOLD_MS) { morphing = true; phaseStart = now; }
    if (morphing) {
      const t = Math.min(1, (now - phaseStart) / MORPH_MS);
      draw(current, next, t, now);
      if (t >= 1) {
        remap(next);
        current = next;
        morphing = false;
        phaseStart = now;
      }
    } else {
      draw(current, current, 0, now);
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
