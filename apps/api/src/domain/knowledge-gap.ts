/**
 * Detects when model reasoning or visible text signals missing current/external facts —
 * used to gate gateway implicit web_search (loop mode), not blanket prefetch.
 */

const GAP_PATTERNS: RegExp[] = [
  // Spanish
  /\bno\s+dispongo\b/i,
  /\bno\s+tengo\s+(datos|informaci[oó]n|acceso|cifras|resultados)\b/i,
  /\bno\s+cuento\s+con\b/i,
  /\bposterior\s+a\s+mi\s+entrenamiento\b/i,
  /\bdespu[eé]s\s+de\s+mi\s+corte\b/i,
  /\bno\s+puedo\s+verificar\b/i,
  /\bno\s+estoy\s+segur[oa]\s+de\s+(los\s+)?datos\s+actuales\b/i,
  /\bdatos\s+actuales\b/i,
  /\binformaci[oó]n\s+actualizada\b/i,
  /\bhechos\s+recientes\b/i,
  /\b¿?\s*quieres\s+que\s+busque\b/i,
  /\bquieres\s+que\s+busque\b/i,
  /\bsi\s+quieres\s+(puedo|podr[ií]a)\s+buscar\b/i,
  /\bpuedo\s+buscar\s+en\s+(internet|la\s+web)\b/i,
  /\bnecesitar[ií]a\s+buscar\b/i,
  /\bdeber[ií]a\s+buscar\b/i,
  /\bsin\s+acceso\s+a\s+internet\b/i,
  /\bno\s+tengo\s+acceso\s+a\s+informaci[oó]n\s+reciente\b/i,
  /\bmás\s+allá\s+de\s+mi\s+conocimiento\b/i,
  /\bas\s+de\s+mi\s+última\s+actualizaci[oó]n\b/i,
  // English
  /\bi\s+don['']t\s+have\s+(current|up[- ]to[- ]date|recent)\b/i,
  /\bi\s+do\s+not\s+have\s+(current|up[- ]to[- ]date|recent)\b/i,
  /\bcannot\s+verify\b/i,
  /\bcan['']t\s+verify\b/i,
  /\bafter\s+my\s+training\b/i,
  /\bknowledge\s+cut[- ]?off\b/i,
  /\bwould\s+need\s+to\s+search\b/i,
  /\bshould\s+search\s+the\s+web\b/i,
  /\bwant\s+me\s+to\s+search\b/i,
  /\bwithout\s+searching\b/i,
  /\bi\s+lack\s+current\b/i,
];

export function signalsKnowledgeGap(text: string): boolean {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return false;
  return GAP_PATTERNS.some((re) => re.test(normalized));
}