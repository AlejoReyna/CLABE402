import { randomInt } from "node:crypto";
import { z } from "zod";

// Crockford base32 without I, L, O, U: easy to read aloud and to type from a LinkedIn post.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** Uppercases and drops dashes/spaces, so "rfl-ab12-…" and "RFLAB12…" are the same code. */
export const voucherCode = z.string().max(64)
  .transform((value) => value.toUpperCase().replace(/[\s-]/g, ""))
  .pipe(z.string().regex(/^[0-9A-Z]{8,32}$/));

export const redeemInput = z.object({ code: voucherCode }).strict();

/** Gift vouchers read CLBE-XXXX-XXXX: 8 random symbols (40 bits), made safe by the redeem rate limits. */
export function newGiftVoucherCode() {
  const body = Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
  return { display: "CLBE-" + body.match(/.{4}/g)!.join("-"), normalized: "CLBE" + body };
}

/** 12 random symbols = 60 bits, shown as RFL-XXXX-XXXX-XXXX. */
export function newVoucherCode() {
  const body = Array.from({ length: 12 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
  return { display: "RFL-" + body.match(/.{4}/g)!.join("-"), normalized: "RFL" + body };
}
