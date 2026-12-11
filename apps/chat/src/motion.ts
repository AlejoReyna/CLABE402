/* Material 3 motion helpers (native CSS + rAF): delegated ripple, shared-axis
 * entrances, hero reveal, logo scramble and the rolling-balance tween.
 * No external animation library. */

export const prefersReducedMotion = () =>
  typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/* ─── Shared-axis entrances ───────────────────────────────────────────────────
 * Adds the enter class and removes it on animationend (guarded to this element,
 * since child animations bubble) so the `both` fill mode never overrides later
 * hover/press transforms. The fallback timeout covers elements that finish
 * while hidden. */
const ENTER_MS: Record<"y" | "x", number> = { y: 340, x: 300 };
const enterTimers = new WeakMap<HTMLElement, number>();

export function replayEnter(el: HTMLElement, axis: "y" | "x" = "y", delayMs = 0) {
  const cls = axis === "y" ? "md-enter-y" : "md-enter-x";
  const previous = enterTimers.get(el);
  if (previous !== undefined) window.clearTimeout(previous);
  el.classList.remove("md-enter-y", "md-enter-x");
  void el.offsetWidth; // restart the animation from its first frame
  el.style.animationDelay = delayMs > 0 ? delayMs + "ms" : "";
  el.classList.add(cls);
  const cleanup = () => {
    el.classList.remove(cls);
    el.style.animationDelay = "";
    el.removeEventListener("animationend", onEnd);
  };
  const onEnd = (event: AnimationEvent) => {
    if (event.target === el) cleanup();
  };
  el.addEventListener("animationend", onEnd);
  enterTimers.set(el, window.setTimeout(cleanup, delayMs + ENTER_MS[axis] + 120));
}

/* ─── Hero reveal: revealUp (540ms decel, backwards fill) with per-item delay ──
 * `backwards` keeps the from-frame during the stagger delay without locking the
 * element into a fill afterwards, so hover transforms keep working once it ends. */
const revealTimers = new WeakMap<HTMLElement, number>();
export function replayReveal(el: HTMLElement, delayMs = 0) {
  if (prefersReducedMotion()) return;
  const previous = revealTimers.get(el);
  if (previous !== undefined) window.clearTimeout(previous);
  el.classList.remove("reveal-item");
  void el.offsetWidth; // restart the animation from its first frame
  el.style.animationDelay = delayMs > 0 ? delayMs + "ms" : "";
  el.classList.add("reveal-item");
  const cleanup = () => {
    el.classList.remove("reveal-item");
    el.style.animationDelay = "";
    el.removeEventListener("animationend", onEnd);
  };
  const onEnd = (event: AnimationEvent) => {
    if (event.target === el) cleanup();
  };
  el.addEventListener("animationend", onEnd);
  revealTimers.set(el, window.setTimeout(cleanup, delayMs + 660));
}

/* ─── Logo scramble: CLABE402 decodes left to right over 720ms ───────────────── */
const SCRAMBLE_GLYPHS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/-*$#@%&_";
let scrambleRaf = 0;
export function runLogoScramble(el: HTMLElement | null) {
  if (!el) return;
  const target = "CLABE402";
  const settled = `CLABE<span class="font-digits brand-402">402</span>`;
  if (prefersReducedMotion()) {
    el.innerHTML = settled;
    return;
  }
  if (scrambleRaf) cancelAnimationFrame(scrambleRaf);
  const start = performance.now();
  const frame = (now: number) => {
    const progress = Math.min(1, (now - start) / 720);
    const locked = Math.floor(progress * target.length);
    let html = "";
    for (let i = 0; i < target.length; i++) {
      const isNum = i >= 5;
      if (i < locked || progress >= 1) {
        html += isNum
          ? `<span class="font-digits brand-402">${target[i]}</span>`
          : target[i]!;
      } else {
        const glyph = SCRAMBLE_GLYPHS[Math.floor(Math.random() * SCRAMBLE_GLYPHS.length)];
        html += `<span class="font-digits ${isNum ? "scramble-num" : "scramble-acc"}">${glyph}</span>`;
      }
    }
    el.innerHTML = html;
    if (progress < 1) scrambleRaf = requestAnimationFrame(frame);
    else scrambleRaf = 0;
  };
  scrambleRaf = requestAnimationFrame(frame);
}

/* ─── Material ripple: one delegated listener for every ripple host ───────────
 * Hosts carry .md-ripple (white ink) or .md-ripple-dark (dark ink on platinum
 * surfaces). Well-known action classes are also matched so dynamically built
 * buttons (payment card, wallet rail, API tabs…) ripple without each creation
 * site remembering the class; the host gains the positioning class on the fly. */
const RIPPLE_HOSTS =
  ".md-ripple, .md-ripple-dark, .btn-platinum, .btn-ghost, .prompt-card, .primary, .ghost-btn, " +
  ".segmented button, .api-tabs button, .amounts button, .methods button, .depths button, " +
  ".thread-open, .balance-pill, .model-pill, .gpu-pill, .icon-btn, .api-copy, .model-option";

export function initRipple(doc: Document = document): () => void {
  const timers = new Set<number>();
  const onPointerDown = (event: PointerEvent) => {
    if (prefersReducedMotion() || event.button > 0) return;
    const target = event.target instanceof Element ? event.target : null;
    const host = target?.closest<HTMLElement>(RIPPLE_HOSTS);
    if (!host || host.hasAttribute("disabled") || host.getAttribute("aria-disabled") === "true") return;
    const dark = host.classList.contains("md-ripple-dark") || host.matches(".btn-platinum, .primary");
    if (!host.classList.contains("md-ripple") && !host.classList.contains("md-ripple-dark")) {
      host.classList.add(dark ? "md-ripple-dark" : "md-ripple");
    }
    const rect = host.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const size = Math.max(rect.width, rect.height);
    const wave = document.createElement("span");
    wave.className = "md-ripple-wave";
    wave.setAttribute("aria-hidden", "true");
    wave.style.width = size + "px";
    wave.style.height = size + "px";
    wave.style.left = event.clientX - rect.left + "px";
    wave.style.top = event.clientY - rect.top + "px";
    host.append(wave);
    const timer = window.setTimeout(() => {
      timers.delete(timer);
      wave.remove();
    }, 580);
    timers.add(timer);
  };
  doc.addEventListener("pointerdown", onPointerDown);
  return () => {
    doc.removeEventListener("pointerdown", onPointerDown);
    for (const timer of timers) window.clearTimeout(timer);
    timers.clear();
  };
}

/* ─── Rolling balance: emphasized-decelerate interpolation over 480ms ─────────
 * Returns a cancel function; callers cancel the previous tween before starting
 * a new one. Reduced motion (or no change) paints the final value directly. */
export function tweenNumber(
  from: number,
  to: number,
  durationMs: number,
  onUpdate: (value: number) => void,
): () => void {
  if (prefersReducedMotion() || !Number.isFinite(from) || from === to) {
    onUpdate(to);
    return () => undefined;
  }
  let raf = 0;
  const start = performance.now();
  const step = (now: number) => {
    const p = Math.min(1, (now - start) / durationMs);
    const eased = 1 - Math.pow(1 - p, 4);
    onUpdate(from + (to - from) * eased);
    if (p < 1) raf = requestAnimationFrame(step);
  };
  raf = requestAnimationFrame(step);
  return () => cancelAnimationFrame(raf);
}

/* ─── Sliding pill (composer depth selector) ──────────────────────────────────
 * Measures the active button and glides the indicator under it. `animate=false`
 * places it instantly (first mount / reduced motion). */
export function positionSlidingPill(pill: HTMLElement, active: HTMLElement | null, animate = true) {
  if (!active || !active.offsetWidth) {
    pill.style.opacity = "0";
    return;
  }
  if (!animate) pill.style.transition = "none";
  pill.style.opacity = "1";
  pill.style.width = active.offsetWidth + "px";
  pill.style.transform = "translateX(" + active.offsetLeft + "px)";
  if (!animate) {
    void pill.offsetWidth; // commit the jump before restoring the transition
    pill.style.transition = "";
  }
}
