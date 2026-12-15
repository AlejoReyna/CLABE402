import rawShapes from "./hero-shapes.json";

/**
 * Motor WebGL2 de partículas del hero (Arco de la Independencia · Ajolote · Sor Juana Inés de la Cruz)
 * con anillo orbital 3D. Conserva el motor y las figuras originales de Clabe402, reestilizado a la paleta
 * Obsidiana y Plata Acuñada (#f4f4f5 -> #a1a1b0 -> #52525b y anillo orbital plateado atenuado).
 */

interface RawShape {
  id: string;
  bill: string;
  label: string;
  aspect: number;
  scale?: number;
  big: string;
  small: string;
}

interface RawShapesPayload {
  bigCount: number;
  smallCount: number;
  shapes: RawShape[];
}

interface DecodedShape {
  id: string;
  bill: string;
  label: string;
  aspect: number;
  scale: number;
  n: number;
  x: Float32Array;
  y: Float32Array;
  w: Float32Array;
}

const SHAPES = rawShapes as RawShapesPayload;

function decodeShapes(small: boolean, maxCount: number): DecodedShape[] {
  const list = SHAPES.shapes ?? [];
  return list.map((s) => {
    const raw = Uint8Array.from(atob(small ? s.small : s.big), (c) => c.charCodeAt(0));
    const u32 = new Uint32Array(raw.buffer);
    const n = Math.min(u32.length, maxCount);
    const x = new Float32Array(n);
    const y = new Float32Array(n);
    const w = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const v = u32[i]!;
      x[i] = (v & 4095) / 4095;
      y[i] = ((v >>> 12) & 4095) / 4095;
      w[i] = ((v >>> 24) & 255) / 255;
    }
    return { id: s.id, bill: s.bill, label: s.label, aspect: s.aspect, scale: s.scale ?? 1, n, x, y, w };
  });
}

function startFallback2D(canvas: HTMLCanvasElement, reduceMotion: boolean): () => void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return () => {};
  const decoded = decodeShapes(true, 3600);
  if (!decoded.length) return () => {};

  const STEP = 3200;
  const MORPH = 900;
  const HOLD = STEP - MORPH;
  let raf = 0;
  const t0 = performance.now();

  const draw = (now: number) => {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(240, canvas.clientWidth || 360);
    const h = Math.max(240, canvas.clientHeight || 360);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const elapsed = reduceMotion ? 0 : now - t0;
    const stepIdx = Math.floor(elapsed / STEP);
    const local = elapsed - stepIdx * STEP;
    const from = decoded[stepIdx % decoded.length]!;
    const to = decoded[(stepIdx + 1) % decoded.length]!;
    const rawM = local < HOLD ? 0 : (local - HOLD) / MORPH;
    const m = rawM * rawM * (3 - 2 * rawM);

    const n = Math.min(from.n, to.n);
    const box = Math.min(w, h) * 0.72;
    const cx = w * 0.5;
    const cy = h * 0.5;

    for (let i = 0; i < n; i++) {
      const fx = (from.x[i]! - 0.5) * box * from.aspect * from.scale;
      const fy = -(from.y[i]! - 0.5) * box * from.scale;
      const tx = (to.x[i]! - 0.5) * box * to.aspect * to.scale;
      const ty = -(to.y[i]! - 0.5) * box * to.scale;
      const px = cx + fx + (tx - fx) * m;
      const py = cy + fy + (ty - fy) * m;
      const b = from.w[i]! + (to.w[i]! - from.w[i]!) * m;
      const c = Math.round(82 + 162 * b);
      const cB = Math.min(255, c + 6);
      ctx.fillStyle = `rgba(${c},${c},${cB},${(0.26 + 0.72 * b).toFixed(3)})`;
      ctx.fillRect(px, py, 1.35, 1.35);
    }
    if (!reduceMotion) raf = requestAnimationFrame(draw);
  };

  raf = requestAnimationFrame(draw);
  return () => cancelAnimationFrame(raf);
}

export function mountHeroParticles(canvas: HTMLCanvasElement, reduceMotion: boolean): () => void {
  const rawGl = canvas.getContext("webgl2", { antialias: false, alpha: true, powerPreference: "low-power" });
  if (!rawGl) return startFallback2D(canvas, reduceMotion);
  const gl: WebGL2RenderingContext = rawGl;

  const small = window.innerWidth < 768;
  const R = small ? 38 : 64;
  const P = small ? 150 : 260;
  const N = R * P;
  const getDpr = () => Math.min(window.devicePixelRatio || 1, (canvas.clientWidth || window.innerWidth) < 900 ? 1.5 : 2);

  const STEP = 3.2;
  const MORPH_DUR = 0.9;
  const HOLD_DUR = STEP - MORPH_DUR;

  const decoded = decodeShapes(small, N);
  const SC = decoded.length;
  const NE = SC ? Math.min(...decoded.map((d) => d.n)) : 0;

  // Vertex shader original (WebGL2, un solo draw call) adaptado al contenedor del hero
  const vs = `#version 300 es
  in vec2 aP; in vec4 aFrom; in vec4 aTo;
  uniform float uT,uAsp,uPulse,uPx,uM,uRingMix,uSw,uYBase,uFit;
  uniform vec2 uSizeFrom,uSizeTo,uEOff,uROff;
  out float vA; out float vR; out float vS; out float vB; out float vIsS;
  mat2 rot(float a){ float c=cos(a),s=sin(a); return mat2(c,-s,s,c); }
  void main(){
    float r=mix(.55,1.35,aP.x); float a=aP.y*6.2831853+uT*.035*(1.-aP.x*.5);
    vec3 p=vec3(cos(a)*r,0.,sin(a)*r);
    float wv=sin(r*9.-uT*.8)*.018; float d=abs(r-uPulse*1.6);
    wv+=exp(-d*d*120.)*.12*step(.001,uPulse)*(1.-uPulse); p.y+=wv;
    p.xy+=uROff;
    float rnd=fract(sin(dot(aP,vec2(12.9898,78.233)))*43758.5453);
    float isS=step(.25,aFrom.w), sd=aFrom.w, m=0., bw=1., shY=.5;
    if(isS>.5 && uRingMix>.001){
      vec3 f0=vec3((aFrom.x-.5)*uSizeFrom.x,(aFrom.y-.5)*uSizeFrom.y,(sd-.5)*.006);
      vec3 f1=vec3((aTo.x-.5)*uSizeTo.x,(aTo.y-.5)*uSizeTo.y,(sd-.5)*.006);
      float dl=mix(aFrom.y,aTo.y,.5)*.26+(sd-.5)*.24;
      float lm=clamp((uM*1.42-dl),0.,1.); lm=lm*lm*(3.-2.*lm);
      vec3 e=mix(f0,f1,lm);
      bw=mix(aFrom.z,aTo.z,lm);
      shY=mix(aFrom.y,aTo.y,lm);
      e.xy*=1.+.014*sin(uT*1.25);
      e.xy+=.0016*vec2(sin(uT*1.7+sd*40.),cos(uT*1.3+sd*31.));
      float arc=sin(3.14159*lm);
      float ph=sd*6.2831853+shY*4.2;
      float rad=(.10+.22*fract(sd*7.3))*arc;
      e.x+=cos(ph+lm*4.5)*rad;
      e.z+=sin(ph+lm*4.5)*rad*1.35;
      e.y+=arc*.14;
      e.xz=rot(uSw+arc*.52)*e.xz;
      e.xy+=uEOff;
      e.yz=rot(.3)*e.yz;
      float rm=clamp((uRingMix*1.4-dl),0.,1.); rm=rm*rm*(3.-2.*rm);
      vec3 q=mix(p,e,rm); float rarc=sin(3.14159*rm);
      q.y+=rarc*.22;
      float cx=mix(uROff.x,uEOff.x,rm);
      q.x-=cx; q.xz=rot(rarc*1.5)*q.xz; q.x+=cx;
      p=q; m=rm;
    }
    float t=.32; vec3 q=vec3(p.x,p.y*cos(t)-p.z*sin(t),p.y*sin(t)+p.z*cos(t)+2.1);
    vec2 sHero=q.xy/q.z*1.7; float k=min(1.,uAsp*1.25); sHero*=k*uFit; sHero.y+=uYBase; sHero.x/=uAsp;
    float dp=clamp((q.z-1.)/2.4,0.,1.);
    float ra=mix(.78,.10,dp)*smoothstep(0.,.08,aP.x);
    float tw=.5+.5*sin(uT*(1.2+sd*2.2)+sd*60.); tw=.64+.36*tw*tw;
    float sh=exp(-pow((shY-fract(uT*.24)*1.5+.25)*6.,2.));
    float pSz=((1.18+bw*.86)+sh*.45*bw)*mix(.88,1.,step(.9,uAsp));
    float ptSizeHero=uPx*mix(mix(2.2,.85,dp),pSz,m);
    float alphaHero=isS>.5 ? mix(ra,(.26+.74*bw)*tw+sh*.38*bw,m) : ra*mix(1.,.24,uRingMix);
    float sHeroGlow=sh*m*(.32+.68*bw);
    // Desvanece lo que se acerque al borde del lienzo para que nada se vea recortado en seco.
    float edge=max(abs(sHero.x),abs(sHero.y));
    alphaHero*=1.-smoothstep(.9,.995,edge);

    gl_Position=vec4(sHero,0.,1.);
    gl_PointSize=ptSizeHero;
    vA=alphaHero; vS=sHeroGlow; vR=rnd; vB=bw; vIsS=isS;
  }`;

  // Fragment shader reestilizado a Obsidiana y Plata Acuñada:
  // Figuras: alto contraste #52525b -> #a1a1b0 -> #f4f4f5 con destello platino #ffffff
  // Anillo orbital: plata atenuada #a1a1b0 -> #71717a
  const fs = `#version 300 es
  precision mediump float;
  in float vA; in float vR; in float vS; in float vB; in float vIsS;
  out vec4 o;
  void main(){
    if(vA<=.002) discard;
    vec2 c=gl_PointCoord-.5;
    if(dot(c,c)>.25) discard;
    vec3 silverDeep = vec3(0.322, 0.322, 0.357);   // #52525b
    vec3 silverMid  = vec3(0.631, 0.631, 0.690);   // #a1a1b0
    vec3 silverHigh = vec3(0.957, 0.957, 0.961);   // #f4f4f5
    vec3 platinum   = vec3(1.0, 1.0, 1.0);
    vec3 figCol = mix(silverDeep, silverMid, smoothstep(0.05, 0.55, vB));
    figCol = mix(figCol, silverHigh, smoothstep(0.45, 0.95, vB));
    vec3 ringCol = mix(silverMid, silverDeep, step(0.72, vR));
    vec3 col = mix(ringCol, figCol, vIsS);
    col = mix(col, platinum, min(1.0, vS * 0.68));
    float al = min(vA, 1.0);
    o = vec4(col * al, al);
  }`;

  const compile = (type: number, src: string) => {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    return shader;
  };
  const prog = gl.createProgram()!;
  gl.attachShader(prog, compile(gl.VERTEX_SHADER, vs));
  gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(prog);
  gl.useProgram(prog);

  const pts = new Float32Array(N * 2);
  let idx = 0;
  for (let i = 0; i < R; i++) {
    for (let j = 0; j < P; j++) {
      pts[idx++] = i / (R - 1);
      pts[idx++] = (j + (i % 2) * 0.5) / P;
    }
  }
  const ringBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, ringBuf);
  gl.bufferData(gl.ARRAY_BUFFER, pts, gl.STATIC_DRAW);
  const locP = gl.getAttribLocation(prog, "aP");
  gl.enableVertexAttribArray(locP);
  gl.vertexAttribPointer(locP, 2, gl.FLOAT, false, 0, 0);

  // Emparejamiento angular/radial estable para el remolino 3D entre figuras
  const proj = (x: number, y: number, z: number): [number, number] => {
    const t = 0.32;
    const qy = y * Math.cos(t) - z * Math.sin(t);
    const qz = y * Math.sin(t) + z * Math.cos(t) + 2.1;
    return [x / qz, qy / qz];
  };
  const ringOrder: { i: number; a: number; d: number }[] = [];
  for (let i = 0; i < NE; i++) {
    const x = pts[2 * i]!;
    const r = 0.55 + 0.8 * x;
    const a = pts[2 * i + 1]! * 6.2831853;
    const [sx, sy] = proj(Math.cos(a) * r, 0, Math.sin(a) * r);
    ringOrder.push({ i, a: Math.atan2(sy, sx), d: Math.hypot(sx, sy) });
  }
  ringOrder.sort((p, q) => p.a - q.a);
  const G = 40;
  const ringSlots = new Int32Array(NE);
  for (let g = 0; g < NE; g += G) {
    const slice = ringOrder.slice(g, g + G).sort((p, q) => p.d - q.d);
    for (let j = 0; j < slice.length; j++) ringSlots[g + j] = slice[j]!.i;
  }

  const shapeBufs = decoded.map((d) => {
    const data = new Float32Array(N * 4);
    const es: { i: number; a: number; d: number }[] = [];
    for (let i = 0; i < NE; i++) {
      const sx = (d.x[i]! - 0.5) * d.aspect;
      const sy = d.y[i]! - 0.5;
      es.push({ i, a: Math.atan2(sy, sx), d: Math.hypot(sx, sy) });
    }
    es.sort((p, q) => p.a - q.a);
    for (let g = 0; g < NE; g += G) {
      const slice = es.slice(g, g + G).sort((p, q) => p.d - q.d);
      for (let j = 0; j < slice.length; j++) {
        const slot = ringSlots[g + j]!;
        const o = slot * 4;
        const e = slice[j]!.i;
        data[o] = d.x[e]!;
        data[o + 1] = d.y[e]!;
        data[o + 2] = d.w[e]!;
        data[o + 3] = (Math.abs(Math.sin(slot * 12.9898) * 43758.5453) % 1) * 0.5 + 0.5;
      }
    }
    const buf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    return buf;
  });

  const locFrom = gl.getAttribLocation(prog, "aFrom");
  const locTo = gl.getAttribLocation(prog, "aTo");
  gl.enableVertexAttribArray(locFrom);
  gl.enableVertexAttribArray(locTo);

  let boundFrom = -1;
  let boundTo = -1;
  function bindPair(fi: number, ti: number) {
    if (!SC) return;
    if (fi !== boundFrom) {
      boundFrom = fi;
      gl.bindBuffer(gl.ARRAY_BUFFER, shapeBufs[fi]!);
      gl.vertexAttribPointer(locFrom, 4, gl.FLOAT, false, 0, 0);
    }
    if (ti !== boundTo) {
      boundTo = ti;
      gl.bindBuffer(gl.ARRAY_BUFFER, shapeBufs[ti]!);
      gl.vertexAttribPointer(locTo, 4, gl.FLOAT, false, 0, 0);
    }
  }
  if (SC) bindPair(0, SC > 1 ? 1 : 0);

  const U = (name: string) => gl.getUniformLocation(prog, name);
  const uT = U("uT"), uAsp = U("uAsp"), uPulse = U("uPulse"), uPx = U("uPx");
  const uM = U("uM"), uRingMix = U("uRingMix"), uSw = U("uSw"), uFit = U("uFit");
  const uSizeFrom = U("uSizeFrom"), uSizeTo = U("uSizeTo"), uYBase = U("uYBase");
  const uEOff = U("uEOff"), uROff = U("uROff");

  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

  const sizes: [number, number][] = decoded.map((d) => [d.aspect * 0.92, 0.92]);
  let yBase = -0.1;
  let eOffX = 0;
  let eOffY = 0.14;
  let rOffX = 0;
  let rOffY = 0;
  let fit = 1;

  /**
   * Escala que mete el anillo completo en el lienzo. Con la perspectiva del anillo (radio 1.35,
   * inclinado 0.32 rad, cámara a 2.1) su proyección llegaba a ±1.35 en x y a 1.1 en y con el
   * lienzo casi cuadrado del hero, así que los lados y la parte de arriba quedaban fuera del
   * viewport y el aro se veía cortado. Muestreamos el contorno exterior (con la ola y el pulso),
   * reducimos todo lo necesario para dejar un margen y centramos el aro en vertical.
   */
  function ringFit(asp: number): { fit: number; yB: number } {
    const k = Math.min(1, asp * 1.25);
    const t = 0.32;
    let maxX = 0;
    let maxY = -Infinity;
    let minY = Infinity;
    for (let i = 0; i < 360; i++) {
      const a = (i / 360) * Math.PI * 2;
      for (const y of [-0.14, 0.14]) {
        const x = Math.cos(a) * 1.35;
        const z = Math.sin(a) * 1.35;
        const qy = y * Math.cos(t) - z * Math.sin(t);
        const qz = y * Math.sin(t) + z * Math.cos(t) + 2.1;
        maxX = Math.max(maxX, Math.abs((x / qz) * 1.7 * k) / asp);
        maxY = Math.max(maxY, (qy / qz) * 1.7 * k);
        minY = Math.min(minY, (qy / qz) * 1.7 * k);
      }
    }
    const M = 0.9;
    const half = (maxY - minY) / 2;
    const fitted = Math.min(1, M / maxX, M / half);
    return { fit: fitted, yB: (-(maxY + minY) / 2) * fitted };
  }

  function fitShape(d: DecodedShape, maxW: number, maxH: number, scaleY: number, viewH: number): [number, number] {
    const hPx = Math.min(maxH * d.scale, maxW / d.aspect);
    const hW = ((hPx / viewH) * 2) / scaleY;
    return [hW * d.aspect, hW];
  }

  function layout() {
    const W = canvas.clientWidth || 420;
    const H = canvas.clientHeight || 420;
    if (!W || !H) return;
    const asp = W / H;
    const k = Math.min(1, asp * 1.25);
    ({ fit, yB: yBase } = ringFit(asp));
    // Las figuras conservan su tamaño en pantalla aunque el anillo se reduzca, sin pasar del borde inferior.
    const scaleY = (1.7 * k * fit) / 2.1;
    const availW = W * 0.8;
    const availH = H * Math.max(0.4, Math.min(0.62, 0.84 + yBase + 0.08));
    for (let i = 0; i < SC; i++) {
      sizes[i] = fitShape(decoded[i]!, availW, availH, scaleY, H);
    }
    eOffX = 0;
    eOffY = 0.08 / scaleY;
    rOffX = 0;
    rOffY = 0;
  }

  // Empezamos en Sor Juana (índice 2) -> Arco (0) -> Ajolote (1) para un primer cuadro icónico
  const ORDER = SC >= 3 ? [2, 0, 1] : decoded.map((_, i) => i);
  let vis = true;
  let running = false;
  let raf = 0;
  let pulseStart = -1;
  let lastStep = -1;
  const t0 = performance.now();
  layout();

  function stateAt(tt: number, now: number) {
    if (reduceMotion) return { ringMix: 1, from: ORDER[0] ?? 0, to: ORDER[0] ?? 0, m: 0 };
    if (!SC || !NE) return { ringMix: 0, from: 0, to: 0, m: 0 };
    const step = Math.floor(tt / STEP);
    const local = tt - step * STEP;
    const cur = ORDER[step % ORDER.length]!;
    const next = ORDER[(step + 1) % ORDER.length]!;
    if (step !== lastStep) {
      if (lastStep >= 0) pulseStart = now;
      lastStep = step;
    }
    if (local < HOLD_DUR) return { ringMix: 1, from: cur, to: next, m: 0 };
    return { ringMix: 1, from: cur, to: next, m: (local - HOLD_DUR) / MORPH_DUR };
  }

  function draw(now: number) {
    const dpr = getDpr();
    const cw = Math.round(canvas.clientWidth * dpr);
    const ch = Math.round(canvas.clientHeight * dpr);
    if (cw > 0 && ch > 0 && (canvas.width !== cw || canvas.height !== ch)) {
      canvas.width = cw;
      canvas.height = ch;
      gl!.viewport(0, 0, cw, ch);
      layout();
    }
    if (!canvas.width || !canvas.height) return;

    const tt = reduceMotion ? 0 : Math.max(0, (now - t0) / 1000);
    const st = stateAt(tt, now);
    if (SC) bindPair(st.from, st.to);
    const p = pulseStart < 0 ? 0 : Math.min((now - pulseStart) / 1800, 1);
    if (p >= 1) pulseStart = -1;

    gl!.clearColor(0, 0, 0, 0);
    gl!.clear(gl!.COLOR_BUFFER_BIT);
    gl!.uniform1f(uT, tt);
    gl!.uniform1f(uAsp, canvas.width / canvas.height);
    gl!.uniform1f(uPulse, p);
    gl!.uniform1f(uPx, dpr);
    gl!.uniform1f(uM, st.m);
    gl!.uniform1f(uRingMix, NE ? st.ringMix : 0);
    gl!.uniform1f(uSw, reduceMotion ? 0 : 0.22 * Math.sin(tt * 0.48));
    gl!.uniform2f(uSizeFrom, sizes[st.from]![0], sizes[st.from]![1]);
    gl!.uniform2f(uSizeTo, sizes[st.to]![0], sizes[st.to]![1]);
    gl!.uniform1f(uYBase, yBase);
    gl!.uniform1f(uFit, fit);
    gl!.uniform2f(uEOff, eOffX, eOffY);
    gl!.uniform2f(uROff, rOffX, rOffY);
    gl!.drawArrays(gl!.POINTS, 0, N);
  }

  function loop(now: number) {
    if (!vis || document.hidden) {
      running = false;
      return;
    }
    draw(now);
    raf = requestAnimationFrame(loop);
  }

  function kick() {
    if (reduceMotion) {
      if (vis) draw(performance.now());
      return;
    }
    if (!running && vis && !document.hidden) {
      running = true;
      raf = requestAnimationFrame(loop);
    }
  }

  const onResize = () => {
    layout();
    if (reduceMotion) {
      if (vis) draw(performance.now());
    } else {
      kick();
    }
  };

  const io = new IntersectionObserver((entries) => {
    vis = entries.some((e) => e.isIntersecting);
    if (vis) {
      layout();
      kick();
    }
  });
  io.observe(canvas);

  const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(onResize) : null;
  ro?.observe(canvas);

  document.addEventListener("visibilitychange", kick);
  window.addEventListener("resize", onResize);
  kick();

  return () => {
    cancelAnimationFrame(raf);
    io.disconnect();
    ro?.disconnect();
    document.removeEventListener("visibilitychange", kick);
    window.removeEventListener("resize", onResize);
  };
}
