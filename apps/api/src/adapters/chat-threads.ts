import type { Pool } from "pg";
import { z } from "zod";

/**
 * Chat web threads, stored per account (migration 017). The browser keeps its own copy; this is what lets the
 * history follow the account to another device. Images are not stored: only text and the reply's receipt fields.
 */
export const MAX_STORED_THREADS = 60;
export const MAX_STORED_MESSAGES = 200;

const source = z.object({ title: z.string().max(300), url: z.string().url().max(2000).regex(/^https?:\/\//) });
const message = z.object({
  id: z.string().min(1).max(64),
  role: z.enum(["user", "assistant"]),
  text: z.string().max(200_000),
  at: z.number().finite().nonnegative(),
  model: z.string().max(120).optional(),
  prompt: z.string().max(200_000).optional(),
  inTokens: z.number().finite().nonnegative().optional(),
  outTokens: z.number().finite().nonnegative().optional(),
  costMxn: z.number().finite().nonnegative().optional(),
  maxTokens: z.number().finite().nonnegative().optional(),
  balanceAfter: z.number().finite().nonnegative().optional(),
  /** How many images the user attached here (the images themselves stay in the browser that sent them). */
  imageCount: z.number().int().min(0).max(4).optional(),
  sources: z.array(source).max(20).optional(),
  /** The agent timeline (thinking, searches). Opaque here; the chat re-validates it when it loads. */
  activity: z.unknown().optional(),
}).strip();

export const threadBody = z.object({
  title: z.string().max(200),
  updatedAt: z.number().finite().nonnegative(),
  messages: z.array(message).min(1).max(MAX_STORED_MESSAGES),
});
export type StoredThread = z.infer<typeof threadBody> & { id: string };

export class ChatThreadStore {
  constructor(private readonly pool: Pool) {}

  /** The account's newest threads, whole (text only, so a few hundred KB at most). */
  async list(account: string): Promise<StoredThread[]> {
    const { rows } = await this.pool.query<{ id: string; title: string; messages: StoredThread["messages"]; updated_at: Date }>(
      `SELECT id, title, messages, updated_at FROM chat_threads WHERE account_id = $1
       ORDER BY updated_at DESC LIMIT $2`, [account, MAX_STORED_THREADS]);
    return rows.map((row) => ({ id: row.id, title: row.title, messages: row.messages, updatedAt: row.updated_at.getTime() }));
  }

  /** Creates or replaces one thread; an older copy (by updatedAt) never overwrites a newer one. Keeps the newest 60. */
  async put(account: string, id: string, thread: z.infer<typeof threadBody>) {
    const updatedAt = new Date(Math.min(thread.updatedAt, Date.now() + 60_000));
    const { rowCount } = await this.pool.query(
      `INSERT INTO chat_threads (account_id, id, title, messages, updated_at) VALUES ($1, $2, $3, $4::jsonb, $5)
       ON CONFLICT (account_id, id) DO UPDATE SET title = EXCLUDED.title, messages = EXCLUDED.messages,
         updated_at = EXCLUDED.updated_at
       WHERE chat_threads.updated_at <= EXCLUDED.updated_at`,
      [account, id, thread.title, JSON.stringify(thread.messages), updatedAt]);
    await this.pool.query(
      `DELETE FROM chat_threads WHERE account_id = $1 AND id NOT IN (
         SELECT id FROM chat_threads WHERE account_id = $1 ORDER BY updated_at DESC LIMIT $2)`,
      [account, MAX_STORED_THREADS]);
    return { stored: (rowCount ?? 0) > 0 };
  }

  async remove(account: string, id: string) {
    await this.pool.query("DELETE FROM chat_threads WHERE account_id = $1 AND id = $2", [account, id]);
  }

  async clear(account: string) {
    await this.pool.query("DELETE FROM chat_threads WHERE account_id = $1", [account]);
  }
}
