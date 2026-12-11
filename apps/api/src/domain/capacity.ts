/**
 * In-flight limits for the public lane of the dedicated GPU. vLLM serves at most MAX_NUM_SEQS
 * requests at once (64 by default); the gateway lets the public hold only part of them, and a few
 * per account, so judges (the priority lane, which skips this gate) always find room.
 *
 * Counts live in this process. With more than one gateway instance each one applies its own limit.
 */
export class InflightGate {
  private total = 0;
  private readonly perAccount = new Map<string, number>();

  constructor(
    private readonly maxTotal: number,
    private readonly maxPerAccount: number,
    /** A request that never finishes still frees its slot after this long. */
    private readonly maxHoldMs = 15 * 60_000,
  ) {}

  get inFlight() {
    return this.total;
  }

  /** A release function, or null when the public lane or this account is full. */
  tryAcquire(account: string): (() => void) | null {
    const mine = this.perAccount.get(account) ?? 0;
    if (this.total >= this.maxTotal || mine >= this.maxPerAccount) return null;
    this.total++;
    this.perAccount.set(account, mine + 1);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      clearTimeout(timer);
      this.total--;
      const left = (this.perAccount.get(account) ?? 1) - 1;
      if (left > 0) this.perAccount.set(account, left);
      else this.perAccount.delete(account);
    };
    const timer = setTimeout(release, this.maxHoldMs);
    timer.unref?.();
    return release;
  }
}

/** Calls `release` once the response body has been fully sent, failed or been cancelled. */
export function releaseWhenDone(response: Response, release: () => void): Response {
  if (!response.body) {
    release();
    return response;
  }
  const reader = response.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          release();
          controller.close();
        } else {
          controller.enqueue(value);
        }
      } catch (error) {
        release();
        controller.error(error);
      }
    },
    cancel(reason) {
      release();
      return reader.cancel(reason);
    },
  });
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}
