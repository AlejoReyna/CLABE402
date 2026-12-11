/* Spatial background: ~170 stars inside <main>, DPR-aware, ultra-slow cosmic drift with an
 * independent sinusoidal twinkle per star. About 1 in 19 stars is brighter with a soft halo.
 * Respects prefers-reduced-motion by rendering one static frame (no loop). */
type Star = { x: number; y: number; r: number; gold: boolean; bright: boolean; speed: number; phase: number; twinkle: number };

export function startStarfield(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return () => undefined;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let stars: Star[] = [];
  let w = 0;
  let h = 0;
  let raf = 0;

  function seed() {
    stars = Array.from({ length: 170 }, (_, i) => ({
      x: Math.random() * w,
      y: Math.random() * h,
      bright: i % 19 === 0,
      r: i % 19 === 0 ? 1.35 + Math.random() * 0.55 : 0.5 + Math.random() * 0.85,
      gold: i % 3 === 2,
      speed: 0.008 + Math.random() * 0.025,
      phase: Math.random() * Math.PI * 2,
      twinkle: 0.4 + Math.random() * 0.9,
    }));
  }

  function resize() {
    const rect = canvas.parentElement?.getBoundingClientRect();
    if (!rect?.width) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = rect.width;
    h = rect.height;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!stars.length) seed();
    if (reduced) draw(0);
  }

  function draw(now: number) {
    ctx!.clearRect(0, 0, w, h);
    const t = now / 1000;
    for (const s of stars) {
      const x = ((s.x + now * s.speed) % (w + 4)) - 2;
      const y = s.y + Math.sin(t * 0.05 + s.phase) * 1.5;
      const alpha = (0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * s.twinkle + s.phase))) * (reduced ? 0.8 : 1);
      const tint = s.gold ? "245, 197, 66" : "244, 244, 248";
      if (s.bright) {
        const g = ctx!.createRadialGradient(x, y, 0, x, y, s.r * 4.2);
        g.addColorStop(0, `rgba(${tint}, ${alpha * 0.55})`);
        g.addColorStop(1, `rgba(${tint}, 0)`);
        ctx!.fillStyle = g;
        ctx!.beginPath();
        ctx!.arc(x, y, s.r * 4.2, 0, Math.PI * 2);
        ctx!.fill();
      }
      ctx!.fillStyle = `rgba(${tint}, ${Math.min(1, alpha + 0.15)})`;
      ctx!.beginPath();
      ctx!.arc(x, y, s.r, 0, Math.PI * 2);
      ctx!.fill();
    }
  }

  function loop(now: number) {
    draw(now);
    raf = requestAnimationFrame(loop);
  }

  resize();
  const ro = new ResizeObserver(resize);
  if (canvas.parentElement) ro.observe(canvas.parentElement);
  window.addEventListener("resize", resize);
  if (!reduced) raf = requestAnimationFrame(loop);
  return () => {
    cancelAnimationFrame(raf);
    ro.disconnect();
    window.removeEventListener("resize", resize);
  };
}
