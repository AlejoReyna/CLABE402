import { parseActivity } from "./activity-data.js";
import type { Activity } from "./activity-data.js";

/* Conversation history lives in this browser (localStorage), one store per signed-in account, and is also saved on
 * the gateway for that account (GET/PUT /v1/chat/threads) so it follows the account to other devices. The recent
 * turns of the open thread go to the model with each new message (bounded by HISTORY_TURNS and fitHistory). */
export type Message = {
  id: string; role: "user" | "assistant"; text: string; model?: string; at: number;
  /** Assistant only: the user prompt that produced this reply, plus real usage for the receipt / API view. */
  prompt?: string; inTokens?: number; outTokens?: number; costMxn?: number; maxTokens?: number;
  /** Assistant only: balance right after this reply was charged (receipt line). */
  balanceAfter?: number;
  /** User only: downscaled image data URLs attached to this message (sent as image_url parts). */
  images?: string[];
  /** User only: how many images were attached, when the images stayed in another browser (synced copy). */
  imageCount?: number;
  /** Assistant only: web sources cited by this reply (chips under the bubble). */
  sources?: Array<{ title: string; url: string }>;
  /** Assistant only: what the agent did before answering (thinking, searches, pages read). */
  activity?: Activity;
};
export type Thread = { id: string; title: string; updatedAt: number; messages: Message[] };

/** Threads saved before accounts had their own store, or with no account. Moved into the first account that syncs. */
export const LEGACY_STORE = "rfl.chat.threads";
let STORE = LEGACY_STORE;
const MAX_THREADS = 60;

/** Which account's threads this browser reads and writes: its handle, or null for no account. */
export function setThreadsOwner(owner: string | null) {
  STORE = owner ? LEGACY_STORE + "." + owner : LEGACY_STORE;
}
const MAX_MESSAGES = 200;

export const uid = () => crypto.randomUUID();

export function loadThreads(store = STORE): Thread[] {
  try {
    return normalizeThreads(JSON.parse(localStorage.getItem(store) ?? "[]"));
  } catch {
    return [];
  }
}

/** Validates threads read from storage or from the account copy, dropping what the UI cannot render. */
export function normalizeThreads(parsed: unknown): Thread[] {
  try {
    if (!Array.isArray(parsed)) return [];
    // Soft migration: threads saved before the API-view fields existed simply lack them; the UI guards for absence.
    return parsed.filter((t) => t && typeof t.id === "string" && Array.isArray(t.messages)).map((t) => ({
      ...t,
      title: typeof t.title === "string" ? t.title : "Hilo nuevo",
      updatedAt: Number(t.updatedAt) || Date.now(),
      messages: t.messages.filter((m: Message) => m && typeof m.text === "string" && (m.role === "user" || m.role === "assistant"))
        .map((m: Message) => ({
          ...m, id: typeof m.id === "string" ? m.id : uid(), at: Number(m.at) || Date.now(),
          balanceAfter: typeof m.balanceAfter === "number" && Number.isFinite(m.balanceAfter) ? m.balanceAfter : undefined,
          images: Array.isArray(m.images) ? m.images.filter((i) => typeof i === "string" && i.startsWith("data:image/")).slice(0, 4) : undefined,
          imageCount: Number.isInteger(m.imageCount) && m.imageCount! > 0 ? Math.min(m.imageCount!, 4) : undefined,
          sources: Array.isArray(m.sources)
            ? m.sources.filter((s) => s && typeof s.url === "string" && /^https?:\/\//.test(s.url))
              .map((s) => ({ title: typeof s.title === "string" ? s.title : s.url, url: s.url })).slice(0, 20)
            : undefined,
          activity: m.role === "assistant" ? parseActivity(m.activity) : undefined,
        })),
    }));
  } catch {
    return [];
  }
}

export function saveThreads(threads: Thread[]) {
  const trimmed = threads
    .filter((t) => t.messages.length)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_THREADS)
    .map((t) => ({ ...t, messages: t.messages.slice(-MAX_MESSAGES) }));
  try {
    localStorage.setItem(STORE, JSON.stringify(trimmed));
  } catch {
    // Storage full: keep the newest half so the open conversation still persists.
    localStorage.setItem(STORE, JSON.stringify(trimmed.slice(0, Math.ceil(trimmed.length / 2))));
  }
}

export function clearThreads(store = STORE) {
  localStorage.removeItem(store);
}

/* ─── Account sync ────────────────────────────────────────────────────────────
 * The gateway copy carries no images (they can weigh megabytes): only how many there were. */
export type StoredMessage = Omit<Message, "images">;
export type StoredThread = { id: string; title: string; updatedAt: number; messages: StoredMessage[] };

export function toStored(thread: Thread): StoredThread {
  return {
    id: thread.id, title: thread.title.slice(0, 200) || "Hilo nuevo", updatedAt: thread.updatedAt,
    messages: thread.messages.slice(-MAX_MESSAGES).map(({ images, ...m }) => {
      const count = images?.length ?? m.imageCount ?? 0;
      return count ? { ...m, imageCount: Math.min(count, 4) } : { ...m, imageCount: undefined };
    }),
  };
}

/**
 * Merges this browser's threads with the account's saved ones: the newer copy of each thread wins (by updatedAt),
 * and a saved copy keeps this browser's images for messages it already had. `upload` lists the local threads the
 * gateway lacks or has older.
 */
export function mergeThreads(local: Thread[], remote: Thread[]): { threads: Thread[]; upload: Thread[] } {
  const byId = new Map(remote.map((t) => [t.id, t]));
  const merged: Thread[] = [];
  const upload: Thread[] = [];
  for (const mine of local) {
    const theirs = byId.get(mine.id);
    byId.delete(mine.id);
    if (!theirs || mine.updatedAt > theirs.updatedAt) {
      merged.push(mine);
      if (mine.messages.length) upload.push(mine);
      continue;
    }
    const images = new Map(mine.messages.filter((m) => m.images?.length).map((m) => [m.id, m.images!]));
    merged.push({ ...theirs, messages: theirs.messages.map((m) => images.has(m.id) ? { ...m, images: images.get(m.id) } : m) });
  }
  merged.push(...byId.values());
  return { threads: merged.sort((a, b) => b.updatedAt - a.updatedAt), upload };
}

/** Fallback thread title (T9): the first 6 words of the first user message. */
export function fallbackTitle(text: string): string {
  const words = text.replace(/\s+/g, " ").trim().split(" ").filter(Boolean).slice(0, 6);
  return words.length ? words.join(" ") : "Hilo nuevo";
}

/** Cleans a model-generated title: one line, no surrounding quotes, bounded length. */
export function cleanGeneratedTitle(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim().replace(/^["'«“]+|["'»”]+$/g, "").trim();
  return clean.length > 60 ? clean.slice(0, 60).trimEnd() + "…" : clean;
}

export function titleFrom(text: string) {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > 42 ? clean.slice(0, 41).trimEnd() + "…" : clean || "Hilo nuevo";
}

/* ─── Old-image trimming (T10) ──────────────────────────────────────────────
 * The server rejects bodies over 3 MB. When the wire history would exceed 2.5 MB, the
 * oldest images are replaced by a placeholder (newest first protected: the current
 * message's images are never trimmed) until the body is back under 1.5 MB. */
export type HistoryPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };
export type HistoryMessage = { role: string; content: string | HistoryPart[] };

export const IMAGE_TRIM_PLACEHOLDER =
  "[Una imagen anterior se quitó para no exceder el límite de tamaño y ya no está visible. " +
  "No describas su contenido de memoria; pide al usuario que la vuelva a compartir si la necesitas.]";
export const IMAGE_TRIM_TRIGGER_BYTES = 2_500_000;
export const IMAGE_TRIM_TARGET_BYTES = 1_500_000;

const utf8Bytes = (text: string) => new TextEncoder().encode(text).length;

export function trimOldImages<T extends HistoryMessage>(input: readonly T[]): { messages: T[]; trimmed: number } {
  const messages = input.map((m) => structuredClone(m));
  const size = () => utf8Bytes(JSON.stringify(messages));
  if (size() <= IMAGE_TRIM_TRIGGER_BYTES) return { messages, trimmed: 0 };
  const protectedIndex = messages.map((m, i) => (m.role === "user" ? i : -1)).reduce((a, b) => Math.max(a, b), -1);
  let trimmed = 0;
  while (size() > IMAGE_TRIM_TARGET_BYTES) {
    const index = messages.findIndex((m, i) =>
      i !== protectedIndex && Array.isArray(m.content) && m.content.some((p) => p.type === "image_url"));
    if (index === -1) break;
    const message = messages[index]!;
    const texts = (message.content as HistoryPart[]).filter((p) => p.type === "text").map((p) => (p as { text: string }).text);
    message.content = [...texts, IMAGE_TRIM_PLACEHOLDER].filter(Boolean).join("\n");
    trimmed++;
  }
  return { messages, trimmed };
}

/* ─── History budget ──────────────────────────────────────────────────────────
 * Every turn resends the recent history, and it is billed as input tokens each time. Long replies (code, documents)
 * could make 20 messages cost and weigh far more than the question: keep the newest messages whose text fits in
 * HISTORY_CHAR_BUDGET (~8k tokens at 4 chars/token, which also leaves room in Nano's 16k context). The newest
 * message always goes, even alone over the budget. Images are bounded separately by trimOldImages. */
export const HISTORY_CHAR_BUDGET = 32_000;

export function fitHistory<T extends { text: string }>(messages: readonly T[], budget = HISTORY_CHAR_BUDGET): T[] {
  const kept: T[] = [];
  let used = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const size = messages[i]!.text.length;
    if (kept.length && used + size > budget) break;
    kept.unshift(messages[i]!);
    used += size;
  }
  // A reply must not lead the window: start on a user turn when there is one, as chat templates expect.
  while (kept.length > 1 && (kept[0] as { role?: string }).role === "assistant") kept.shift();
  return kept;
}

/** Context-meter estimate (T11): real prompt tokens of the last reply + the new message
 *  estimated at 4 bytes/token and 765 tokens per image. */
export function estimateContextTokens(lastPromptTokens: number, newText: string, imageCount: number): number {
  return Math.max(0, lastPromptTokens) + Math.ceil(utf8Bytes(newText) / 4) + Math.max(0, imageCount) * 765;
}

const day = 86_400_000;
export function when(at: number) {
  const now = new Date();
  const date = new Date(at);
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (at >= startToday) return date.toLocaleTimeString("es-MX", { hour: "numeric", minute: "2-digit" });
  if (at >= startToday - day) return "Ayer";
  if (at >= startToday - 6 * day) return date.toLocaleDateString("es-MX", { weekday: "long" });
  return date.toLocaleDateString("es-MX", { day: "numeric", month: "short" });
}
