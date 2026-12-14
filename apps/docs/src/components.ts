export const esc = (text: string): string =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** Light JSON / HTTP coloring on already-escaped text. */
export function highlight(text: string): string {
  return esc(text.trim())
    .replace(/&quot;((?:[^&]|&(?!quot;)|\\&quot;)*?)&quot;(\s*:)?/g, (_m, body: string, colon?: string) =>
      colon
        ? `<span class="t-key">&quot;${body}&quot;</span>${colon}`
        : `<span class="t-str">&quot;${body}&quot;</span>`
    )
    .replace(/(:\s*)(-?\d+(?:\.\d+)?|null|true|false)(?=[,\s}\]]|$)/gm, '$1<span class="t-num">$2</span>')
    .replace(/^(POST|GET|PATCH|DELETE)( .*)$/gm, '<span class="t-verb">$1</span>$2')
    .replace(
      /^(HTTP\/1\.1 (\d{3}) [A-Za-z ]+|(\d{3}) [A-Za-z ]+)$/gm,
      (_m, line: string, httpCode?: string, plainCode?: string) => {
        const codeNum = Number(httpCode ?? plainCode ?? "200");
        const cls = codeNum >= 400 ? "t-status-warn" : "t-status";
        return `<span class="${cls}">${line}</span>`;
      }
    )
    .replace(/^(Host:|Authorization:|Content-Type:|Last-Event-ID:|X-RefillMX-Session:|X-Clabe402-[A-Za-z-]+:)(.*)$/gm, '<span class="t-dim">$1$2</span>');
}

export function code(label: string, text: string, opts?: { highlight?: boolean }): string {
  const rendered = opts?.highlight === false ? esc(text.trim()) : highlight(text);
  return `<figure class="code">
    <figcaption>
      <span>${esc(label)}</span>
      <span class="copy-wrap">
        <span class="copy-hint" aria-hidden="true"></span>
        <button type="button" class="copy">Copiar</button>
      </span>
    </figcaption>
    <pre><code>${rendered}</code></pre>
  </figure>`;
}

export function tabs(id: string, items: { label: string; body: string }[], style: "default" | "pills" = "default"): string {
  const buttons = items
    .map(
      (item, i) =>
        `<button type="button" role="tab" id="${esc(id)}-tab-${i}" aria-selected="${i === 0}" aria-controls="${esc(id)}-panel-${i}" tabindex="${i === 0 ? "0" : "-1"}" data-tab="${esc(id)}-${i}">${esc(item.label)}</button>`
    )
    .join("");
  const panels = items
    .map(
      (item, i) =>
        `<div role="tabpanel" id="${esc(id)}-panel-${i}" aria-labelledby="${esc(id)}-tab-${i}" data-panel="${esc(id)}-${i}"${i === 0 ? "" : " hidden"}>${item.body}</div>`
    )
    .join("");
  const cls = style === "pills" ? "tabs pills" : "tabs";
  return `<div class="${cls}" data-tabs="${esc(id)}"><div role="tablist">${buttons}</div>${panels}</div>`;
}

export function pills(id: string, items: { label: string; body: string }[]): string {
  return tabs(id, items, "pills");
}

export function endpoint(method: "GET" | "POST", path: string): string {
  return `<p class="endpoint"><span class="verb ${method.toLowerCase()}">${method}</span><code>${esc(path)}</code></p>`;
}

export function metaStrip(items: string[]): string {
  return `<div class="meta-strip">${items.map((item) => `<span class="pill">${esc(item)}</span>`).join("")}</div>`;
}

export function badge(label: string, tone: "default" | "ok" | "warn" | "no" = "default"): string {
  const cls = tone === "default" ? "pill" : `pill ${tone}`;
  return `<span class="${cls}">${esc(label)}</span>`;
}

export function callout(bodyHtml: string, tone: "info" | "warn" | "danger" | "ok" = "info"): string {
  const cls = tone === "info" ? "note" : `note ${tone}`;
  return `<div class="${cls}">${bodyHtml}</div>`;
}

export function table(headers: string[], rows: string[][]): string {
  const ths = headers.map((h) => `<th>${esc(h)}</th>`).join("");
  const trs = rows
    .map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`)
    .join("");
  return `<div class="table-wrap"><table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`;
}

export function heading(slug: string, id: string, title: string): string {
  const href = slug ? `#/${slug}#${id}` : `#/${id}`;
  return `<h2 id="${esc(id)}">${esc(title)} <a class="heading-anchor" href="${esc(href)}" aria-label="Enlace directo a ${esc(title)}">#</a></h2>`;
}

export function exchange(sent: string, receivedLabel: string, received: string, foot: string): string {
  return `<div class="ex"><p class="ex-label">Tú envías</p><pre>${highlight(sent)}</pre></div>
    <div class="ex"><p class="ex-label">${esc(receivedLabel)}</p><pre>${highlight(received)}</pre></div>
    <div class="ex-foot">${esc(foot)}</div>`;
}
