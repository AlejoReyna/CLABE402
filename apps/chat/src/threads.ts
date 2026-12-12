/* Conversation history lives only in this browser (localStorage). Nothing here is sent anywhere except the
 * recent turns of the open thread, which go to the model with each new message. */
export type Message = {
  id: string; role: "user" | "assistant"; text: string; model?: string; at: number;
  /** Assistant only: the user prompt that produced this reply, plus real usage for the receipt / API view. */
  prompt?: string; inTokens?: number; outTokens?: number; costMxn?: number; maxTokens?: number;
  /** Assistant only: balance right after this reply was charged (receipt line). */
  balanceAfter?: number;
  /** User only: downscaled image data URLs attached to this message (sent as image_url parts). */
  images?: string[];
  /** Assistant only: web sources cited by this reply (chips under the bubble). */
  sources?: Array<{ title: string; url: string }>;
};
export type Thread = { id: string; title: string; updatedAt: number; messages: Message[] };

const STORE = "rfl.chat.threads";
const MAX_THREADS = 60;
const MAX_MESSAGES = 200;

export const uid = () => crypto.randomUUID();

export function loadThreads(): Thread[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORE) ?? "[]");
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
          sources: Array.isArray(m.sources)
            ? m.sources.filter((s) => s && typeof s.url === "string" && /^https?:\/\//.test(s.url))
              .map((s) => ({ title: typeof s.title === "string" ? s.title : s.url, url: s.url })).slice(0, 20)
            : undefined,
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

export function clearThreads() {
  localStorage.removeItem(STORE);
}

export function titleFrom(text: string) {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > 42 ? clean.slice(0, 41).trimEnd() + "…" : clean || "Hilo nuevo";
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
