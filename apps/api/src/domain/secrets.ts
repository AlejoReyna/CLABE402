/**
 * Secret redaction for text that comes from outside the gateway (web pages, upstream
 * errors) before it reaches the model or the logs. User messages are never passed
 * through this: only server-tool results and log lines that may carry external text.
 */
const PATTERNS: RegExp[] = [
  // PEM private key blocks (multiline).
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  // OpenAI-style keys. The lookbehind keeps words like task-/disk-/risk- intact:
  // there `sk-` is mid-word, never at a boundary.
  /(?<![A-Za-z0-9])sk[-_][A-Za-z0-9_-]{8,}/g,
  // Tavily keys.
  /(?<![A-Za-z0-9])tvly-[A-Za-z0-9_-]{8,}/g,
  // AWS access key ids.
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
  // GitHub tokens.
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{8,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{8,}/g,
  // GitLab personal access tokens.
  /\bglpat-[A-Za-z0-9_-]{8,}/g,
  // Slack tokens.
  /\bxox[bap]-[A-Za-z0-9-]{8,}/g,
  /\bxapp-[A-Za-z0-9-]{8,}/g,
  // Google API keys: AIza + 35 chars.
  /\bAIza[A-Za-z0-9_-]{35}\b/g,
  // Webhook signing secrets.
  /\bwhsec_[A-Za-z0-9+/=_-]{8,}/g,
];

export function redactSecrets(text: string): string {
  let result = text;
  for (const pattern of PATTERNS) result = result.replace(pattern, "[secreto oculto]");
  return result;
}
