import { HTML_ARTIFACT_SANDBOX, isHtmlPreviewLang, prepareHtmlSrcdoc } from "./html-artifact";

/* Minimal, safe rendering of model replies: code blocks, inline code, bold, lists and paragraphs.
 * Markdown-ish prose uses DOM textContent only. Fenced ```html blocks get a sandboxed iframe preview once the reply ends: while it streams they stay as code,
 * because every chunk rebuilds the bubble and would reload the iframe. */
export function renderReply(target: HTMLElement, raw: string, { streaming = false } = {}) {
  const text = raw.replace(/<think>[\s\S]*?(<\/think>|$)/g, "").trimStart();
  target.replaceChildren();
  const parts = text.split(/```/);
  parts.forEach((part, index) => {
    if (index % 2 === 1) {
      const newline = part.indexOf("\n");
      const lang = newline > -1 ? part.slice(0, newline).trim() : "";
      const code = newline > -1 ? part.slice(newline + 1) : part;
      const body = code.replace(/\n$/, "");
      target.append(!streaming && isHtmlPreviewLang(lang) ? htmlArtifactBlock(body) : codeBlock(body, lang));
    } else {
      blocks(target, part);
    }
  });
}

/** Source chips under an assistant reply: short title + domain, opened safely in a new tab. */
export function renderSources(sources: Array<{ title: string; url: string }>): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "source-chips";
  for (const source of sources) {
    let domain = source.url;
    try {
      domain = new URL(source.url).hostname;
    } catch { /* keep the raw url as label */ }
    const chip = document.createElement("a");
    chip.className = "source-chip";
    chip.href = source.url;
    chip.target = "_blank";
    chip.rel = "noopener noreferrer";
    const title = source.title && source.title !== source.url ? source.title : domain;
    const short = title.length > 48 ? title.slice(0, 47).trimEnd() + "…" : title;
    const label = document.createElement("span");
    label.className = "source-chip-title";
    label.textContent = short;
    const host = document.createElement("span");
    host.className = "source-chip-domain";
    host.textContent = domain;
    chip.append(label, host);
    wrap.append(chip);
  }
  return wrap;
}

function htmlArtifactBlock(code: string) {
  const wrap = document.createElement("div");
  wrap.className = "code html-artifact";
  const srcdoc = prepareHtmlSrcdoc(code);

  const bar = document.createElement("div");
  bar.className = "code-bar";
  const label = document.createElement("span");
  label.textContent = "HTML · vista previa";

  const actions = document.createElement("div");
  actions.className = "code-actions";

  const previewBtn = document.createElement("button");
  previewBtn.type = "button";
  previewBtn.className = "link-btn";
  previewBtn.textContent = "Vista previa";
  previewBtn.setAttribute("aria-pressed", "true");

  const codeBtn = document.createElement("button");
  codeBtn.type = "button";
  codeBtn.className = "link-btn";
  codeBtn.textContent = "Código";
  codeBtn.setAttribute("aria-pressed", "false");

  const fullBtn = document.createElement("button");
  fullBtn.type = "button";
  fullBtn.className = "link-btn";
  fullBtn.textContent = "Pantalla completa";

  const downloadBtn = document.createElement("button");
  downloadBtn.type = "button";
  downloadBtn.className = "link-btn";
  downloadBtn.textContent = "Descargar";

  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = "link-btn";
  copy.textContent = "Copiar";

  const preview = document.createElement("div");
  preview.className = "html-artifact-preview";
  const iframe = document.createElement("iframe");
  iframe.title = "Vista previa HTML";
  iframe.setAttribute("sandbox", HTML_ARTIFACT_SANDBOX);
  iframe.setAttribute("referrerpolicy", "no-referrer");
  iframe.setAttribute("loading", "lazy");
  iframe.src = import.meta.env.BASE_URL + "artifact.html";
  // The sandboxed page has an opaque origin, so "*" is the only target that reaches it.
  iframe.addEventListener("load", () => iframe.contentWindow?.postMessage({ html: srcdoc }, "*"), { once: true });
  preview.append(iframe);

  const pre = document.createElement("pre");
  pre.hidden = true;
  const el = document.createElement("code");
  el.textContent = code;
  pre.append(el);

  const setMode = (mode: "preview" | "code") => {
    const isPreview = mode === "preview";
    preview.hidden = !isPreview;
    pre.hidden = isPreview;
    previewBtn.setAttribute("aria-pressed", String(isPreview));
    codeBtn.setAttribute("aria-pressed", String(!isPreview));
  };
  previewBtn.addEventListener("click", () => setMode("preview"));
  codeBtn.addEventListener("click", () => setMode("code"));

  fullBtn.addEventListener("click", () => {
    setMode("preview");
    void iframe.requestFullscreen?.().catch(() => undefined);
  });
  downloadBtn.addEventListener("click", () => {
    const url = URL.createObjectURL(new Blob([srcdoc], { type: "text/html;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "clabe402-artifact.html";
    link.click();
    URL.revokeObjectURL(url);
  });
  copy.addEventListener("click", async () => {
    await navigator.clipboard.writeText(code).catch(() => undefined);
    copy.textContent = "Copiado";
    setTimeout(() => (copy.textContent = "Copiar"), 1500);
  });

  actions.append(previewBtn, codeBtn, fullBtn, downloadBtn, copy);
  bar.append(label, actions);
  wrap.append(bar, preview, pre);
  return wrap;
}

function codeBlock(code: string, lang: string) {
  const wrap = document.createElement("div");
  wrap.className = "code";
  const bar = document.createElement("div");
  bar.className = "code-bar";
  const label = document.createElement("span");
  label.textContent = lang || "código";
  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = "link-btn";
  copy.textContent = "Copiar";
  copy.addEventListener("click", async () => {
    await navigator.clipboard.writeText(code).catch(() => undefined);
    copy.textContent = "Copiado";
    setTimeout(() => (copy.textContent = "Copiar"), 1500);
  });
  bar.append(label, copy);
  const pre = document.createElement("pre");
  const el = document.createElement("code");
  el.textContent = code;
  pre.append(el);
  wrap.append(bar, pre);
  return wrap;
}

function blocks(target: HTMLElement, text: string) {
  let list: HTMLElement | undefined;
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) {
      const p = document.createElement("p");
      inline(p, paragraph.join("\n"));
      target.append(p);
    }
    paragraph = [];
  };
  for (const line of text.split("\n")) {
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
    const numbered = /^\s*(\d+)[.)]\s+(.*)$/.exec(line);
    const heading = /^\s*#{1,6}\s+(.*)$/.exec(line);
    if (bullet || numbered) {
      flush();
      const tag = bullet ? "UL" : "OL";
      if (!list || list.tagName !== tag) {
        list = document.createElement(tag.toLowerCase());
        target.append(list);
      }
      const li = document.createElement("li");
      inline(li, (bullet ? bullet[1] : numbered![2]) ?? "");
      list.append(li);
    } else if (heading) {
      flush();
      list = undefined;
      const h = document.createElement("p");
      h.className = "reply-heading";
      inline(h, heading[1] ?? "");
      target.append(h);
    } else if (!line.trim()) {
      flush();
      list = undefined;
    } else {
      if (list) list = undefined;
      paragraph.push(line);
    }
  }
  flush();
}

function inline(target: HTMLElement, text: string) {
  for (const piece of text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g)) {
    if (!piece) continue;
    if (piece.startsWith("`") && piece.endsWith("`") && piece.length > 2) {
      const code = document.createElement("code");
      code.textContent = piece.slice(1, -1);
      target.append(code);
    } else if (piece.startsWith("**") && piece.endsWith("**") && piece.length > 4) {
      const strong = document.createElement("strong");
      strong.textContent = piece.slice(2, -2);
      target.append(strong);
    } else {
      target.append(document.createTextNode(piece));
    }
  }
}
