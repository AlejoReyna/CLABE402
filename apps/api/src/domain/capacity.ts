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

/** Who a seat is for: anyone, the judges (PRIORITY_CAMPAIGNS) or the owner (GPU_OWNER_ACCOUNT_IDS). */
export type SeatKind = "public" | "judge" | "owner";

export type SeatPolicy = {
  /** Everyone at once, reserved seats included. */
  total: number;
  /** Seats only judges can take. They also take a public seat when theirs are taken. */
  judgeSeats: number;
  /** Seats only the owner can take, with the same fallback. */
  ownerSeats: number;
  /** A person stops being active this long after their last answer ends, unless a request is still running. */
  idleMs: number;
};

export type SeatRefusal = { full: true; active: number; capacity: number; retryAfterSeconds: number };

type Seat = { pool: SeatKind; inflight: number; lastSeen: number };

/**
 * Active people on the GPU. An account is active from its first request until it has had nothing running for
 * `idleMs`. While it is active it keeps its seat, so a conversation in progress is never cut off; a newcomer
 * waits when the seats it may take are all held. Two pools are reserved: one for judges and one for the owner.
 *
 * Counts live in this process, like InflightGate: a restart frees every seat.
 */
export class ActiveSeats {
  private readonly seats = new Map<string, Seat>();
  readonly capacity: Record<SeatKind, number>;

  constructor(
    private readonly policy: SeatPolicy,
    private readonly now: () => number = Date.now,
    /** A request that never finishes still frees its seat's slot after this long. */
    private readonly maxHoldMs = 15 * 60_000,
  ) {
    const reserved = policy.judgeSeats + policy.ownerSeats;
    if (policy.total <= reserved) throw new Error("ActiveSeats: total must leave at least one public seat");
    this.capacity = { public: policy.total - reserved, judge: policy.judgeSeats, owner: policy.ownerSeats };
  }

  /** Pools an account of this kind may sit in, its own first. */
  private poolsFor(kind: SeatKind): SeatKind[] {
    return kind === "public" ? ["public"] : [kind, "public"];
  }

  private sweep(now: number) {
    for (const [account, seat] of this.seats) {
      if (seat.inflight === 0 && now - seat.lastSeen >= this.policy.idleMs) this.seats.delete(account);
    }
  }

  private used(pool: SeatKind) {
    let n = 0;
    for (const seat of this.seats.values()) if (seat.pool === pool) n++;
    return n;
  }

  /** Active people right now, per pool. */
  snapshot() {
    this.sweep(this.now());
    return {
      active: this.seats.size,
      total: this.policy.total,
      used: { public: this.used("public"), judge: this.used("judge"), owner: this.used("owner") },
      capacity: { ...this.capacity },
      idleSeconds: Math.round(this.policy.idleMs / 1000),
    };
  }

  /**
   * Takes (or keeps) this account's seat for one request. A release function, or why it can't come in.
   * `release(false)` says the request was refused: a seat it had just taken is given back at once.
   */
  enter(account: string, kind: SeatKind): ((keep?: boolean) => void) | SeatRefusal {
    const now = this.now();
    this.sweep(now);
    let seat = this.seats.get(account);
    const created = !seat;
    if (!seat) {
      const pool = this.poolsFor(kind).find((p) => this.used(p) < this.capacity[p]);
      if (!pool) return this.refusal(kind, now);
      seat = { pool, inflight: 0, lastSeen: now };
      this.seats.set(account, seat);
    }
    const held = seat;
    held.inflight++;
    held.lastSeen = now;
    let released = false;
    const release = (keep = true) => {
      if (released) return;
      released = true;
      clearTimeout(timer);
      held.inflight = Math.max(0, held.inflight - 1);
      held.lastSeen = this.now();
      if (!keep && created && held.inflight === 0 && this.seats.get(account) === held) this.seats.delete(account);
    };
    const timer = setTimeout(release, this.maxHoldMs);
    timer.unref?.();
    return release;
  }

  /** The soonest one of the seats this account could take frees up (an estimate: people may keep going). */
  private refusal(kind: SeatKind, now: number): SeatRefusal {
    const pools = this.poolsFor(kind);
    let soonest = this.policy.idleMs;
    for (const seat of this.seats.values()) {
      if (!pools.includes(seat.pool) || seat.inflight > 0) continue;
      soonest = Math.min(soonest, Math.max(0, seat.lastSeen + this.policy.idleMs - now));
    }
    const capacity = pools.reduce((sum, p) => sum + this.capacity[p], 0);
    return {
      full: true, active: this.seats.size, capacity,
      retryAfterSeconds: Math.min(Math.max(5, Math.ceil(soonest / 1000)), Math.ceil(this.policy.idleMs / 1000)),
    };
  }
}
