const xmlEntities: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;",
};

function escapeXml(text: string) {
  return text.replace(/[&<>"']/g, (character) => xmlEntities[character]!);
}

function labelWidth(label: string) {
  return [...label].length * 8 + 16;
}

export function renderFundBadge(handle: string) {
  const left = "@" + handle + " · RefillMX";
  const right = "CoDi · 0% comisión";
  const leftWidth = labelWidth(left);
  const rightWidth = labelWidth(right);
  const width = leftWidth + rightWidth;
  const height = 24;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="title">
  <title id="title">${escapeXml(left)} | ${escapeXml(right)}</title>
  <clipPath id="badge-corners"><rect width="${width}" height="${height}" rx="4"/></clipPath>
  <g clip-path="url(#badge-corners)">
    <rect width="${leftWidth}" height="${height}" fill="#0f172a"/>
    <rect x="${leftWidth}" width="${rightWidth}" height="${height}" fill="#10b981"/>
    <g font-family="monospace" font-size="12" text-anchor="middle">
      <text x="${leftWidth / 2}" y="16" fill="#fff">${escapeXml(left)}</text>
      <text x="${leftWidth + rightWidth / 2}" y="16" fill="#06281e" font-weight="bold">${escapeXml(right)}</text>
    </g>
  </g>
</svg>`;
}
