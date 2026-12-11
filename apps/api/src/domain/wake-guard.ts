import { AsyncLocalStorage } from "node:async_hooks";

/** The account behind the current request, set by the authenticated routes (http/app.ts). */
export type WakeRequester = { account: string; ip: string; priority?: () => Promise<boolean> };
export const wakeRequester = new AsyncLocalStorage<WakeRequester>();

type Rate = (scope: string, maximum: number, seconds: number) => Promise<boolean>;

/**
 * Caps how often one account, and one network, may start a cold GPU. Each start the GPU then sits through
 * costs about 12.5 minutes of g6e (2.5 to boot, 10 idle before it turns itself off), about 7.7 MXN, and the
 * person who caused it pays nothing unless they actually chat. Without a cap, an account with 0.10 MXN could
 * keep the GPU on all day by waking it every 12 minutes.
 *
 * Not counted: a start already under way (another request caused it), judges (priority campaigns), and
 * starts with no requester (the payment webhook: a real payment already covers a start).
 */
export class WakeGuard {
  private readonly counted = new Map<string, number>();
  private readonly denied = new Map<string, number>();

  constructor(
    private readonly rate: Rate,
    private readonly perAccountDay: number,
    private readonly perIpDay: number,
    /** Calls from the same account within this window belong to the same start and count once. */
    private readonly sameStartMs = 15 * 60_000,
    private readonly now = () => Date.now(),
  ) {}

  /** True when the current requester may start the GPU now. */
  async allow(): Promise<boolean> {
    const who = wakeRequester.getStore();
    if (!who) return true;
    const now = this.now();
    const last = this.counted.get(who.account);
    if (last !== undefined && now - last < this.sameStartMs) return true;
    if (await who.priority?.().catch(() => false)) return true;
    const ok = (this.perAccountDay === 0 || await this.rate("gpu-wake:" + who.account, this.perAccountDay, 86_400))
      && (this.perIpDay === 0 || await this.rate("gpu-wake:ip:" + who.ip, this.perIpDay, 86_400));
    if (this.counted.size > 10_000) this.counted.clear();
    if (this.denied.size > 10_000) this.denied.clear();
    if (ok) {
      this.counted.set(who.account, now);
      this.denied.delete(who.account);
    } else {
      this.denied.set(who.account, now);
    }
    return ok;
  }

  /** Whether this account was refused a start in the last `withinMs` (so /v1/warmup can tell the client). */
  deniedRecently(account: string, withinMs = 10 * 60_000) {
    const at = this.denied.get(account);
    return at !== undefined && this.now() - at < withinMs;
  }
}
