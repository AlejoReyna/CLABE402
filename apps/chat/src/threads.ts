/* Conversation history lives only in this browser (localStorage). Nothing here is sent anywhere except the
 * recent turns of the open thread, which go to the model with each new message. */
export type Message = { id: string; role: "user" | "assistant"; text: string; model?: string; at: number };
export type Thread = { id: string; title: string; updatedAt: number; messages: Message[] };

const STORE = "rfl.chat.threads";
const MAX_THREADS = 60;
const MAX_MESSAGES = 200;

export const uid = () => crypto.randomUUID();

export function loadThreads(): Thread[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORE) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((t) => t && typeof t.id === "string" && Array.isArray(t.messages)) : [];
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
