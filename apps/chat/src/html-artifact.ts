/** Helpers for sandboxed HTML previews in assistant replies (fenced ```html blocks). */

const HTML_LANG = new Set(["html", "htm"]);

export function isHtmlPreviewLang(lang: string): boolean {
  const key = lang.trim().toLowerCase().split(/[\s,|/]+/)[0] ?? "";
  return HTML_LANG.has(key);
}

/** True when the model sent a full document we can load as-is in srcdoc. */
export function isFullHtmlDocument(source: string): boolean {
  return /^\s*(<!DOCTYPE\s+html\b|<html[\s>])/i.test(source);
}

const FRAGMENT_SHELL = `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<base target="_blank">
<style>body{font-family:system-ui,sans-serif;line-height:1.45;margin:1rem;color:#e8e8e8;background:#111;}a{color:#6ee7b7;}</style>
</head>
<body>
`;

/** Normalizes assistant HTML for iframe srcdoc (wraps fragments in a minimal shell). */
export function prepareHtmlSrcdoc(raw: string): string {
  const trimmed = raw.replace(/\n$/, "");
  if (isFullHtmlDocument(trimmed)) return trimmed;
  return FRAGMENT_SHELL + trimmed + "\n</body>\n</html>\n";
}

/** sandbox token list: scripts OK for interactive demos; no same-origin escape hatch. */
export const HTML_ARTIFACT_SANDBOX = "allow-scripts allow-downloads";