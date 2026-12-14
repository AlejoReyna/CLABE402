import type { Context } from "grammy";
import type { Settings } from "../config.js";

export function isAuthorized(s: Settings, ctx: Context): boolean {
  const users = s.TELEGRAM_ALLOW_USER_IDS;
  const chats = s.TELEGRAM_ALLOW_CHAT_IDS;
  if (users.length === 0 && chats.length === 0) return false;
  const uid = ctx.from?.id;
  const cid = ctx.chat?.id;
  if (uid != null && users.includes(uid)) return true;
  if (cid != null && chats.includes(cid)) return true;
  return false;
}

export function rejectUnauthorized(): string {
  return "⛔ No autorizado. Este bot es solo para operadores de Clabe402.";
}