import { VERSION } from "./version.js";
import type { Settings } from "./config.js";

export type Charge = {
  id: string;
  method: "qr" | "push" | "link";
  amount_mxn: string;
  status: "CREATING" | "PENDING" | "PAID" | "FAILED" | "EXPIRED";
  qr_payload: string | null;
  payment_url: string | null;
  expires_at: string | null;
};

export type Account = {
  handle: string;
  balance_mxn: string;
  event_cursor: string;
  pending_charge: Charge | null;
  usage_stats?: { samples: number; avg_cost_mxn: string; last: { model: string; cost_mxn: string } | null };
};

export type Warmup = { status: "warming" | "ready"; model: string; checked_at?: string | null; needs_balance?: boolean };

/** GET /v1/gpu/status: read-only, it never starts the GPU. */
export type GpuStatus = {
  state: "off" | "starting" | "loading" | "ready" | "stuck" | "stopping" | "unknown";
  since?: string | null; normal_seconds?: number; checked_at?: string; reason?: string; message?: string;
};

/**
 * One entry of GET /v1/models. Only id and label are guaranteed; the rest is optional metadata the CLI uses
 * when present (older gateways send less): context_length, max_output_tokens, always_on (managed models that
 * need no GPU), interfaces (APIs that serve it) and default (the account's default model).
 */
export type CatalogModel = {
  id: string; label: string; context_length?: number; max_output_tokens?: number; always_on?: boolean;
  served_on?: string; interfaces?: string[]; supports_tools?: boolean; default?: boolean;
};

export type DeviceStart = {
  device_code: string; user_code: string; verification_uri: string; verification_uri_complete?: string;
  expires_in: number; interval: number;
};
export type DeviceToken = { api_key: string; handle: string; balance_mxn: string };

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export class Gateway {
  constructor(private readonly settings: Pick<Settings, "url" | "api_key">) {}

  get url() {
    return this.settings.url;
  }

  private headers(json = false): Record<string, string> {
    return {
      "User-Agent": "clabe402-cli/" + VERSION,
      ...(this.settings.api_key ? { Authorization: "Bearer " + this.settings.api_key } : {}),
      ...(json ? { "Content-Type": "application/json" } : {}),
    };
  }

  async request<T>(path: string, init: { method?: string; body?: unknown; timeoutMs?: number } = {}): Promise<T> {
    let response: Response;
    try {
      response = await fetch(this.settings.url + path, {
        method: init.method ?? "GET",
        headers: this.headers(init.body !== undefined),
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: AbortSignal.timeout(init.timeoutMs ?? 20_000),
      });
    } catch (error) {
      const reason = error instanceof Error && error.name === "TimeoutError" ? "no respondió a tiempo" : "no se pudo conectar";
      throw new ApiError(0, "network", `El gateway ${reason} (${this.settings.url}).`);
    }
    const text = await response.text();
    let body: unknown = undefined;
    try {
      body = text ? JSON.parse(text) : undefined;
    } catch {
      // Non-JSON error page.
    }
    if (!response.ok) {
      const error = (body as { error?: { code?: string; message?: string } } | undefined)?.error;
      throw new ApiError(response.status, error?.code ?? "http_" + response.status,
        error?.message ?? `El gateway respondió ${response.status}.`);
    }
    return body as T;
  }

  balance() {
    return this.request<Account>("/v1/account/balance");
  }

  publicConfig() {
    return this.request<{ allow_test_cent: boolean }>("/v1/public/config").catch(() => ({ allow_test_cent: false }));
  }

  createCharge(amount: number, phone?: string) {
    return this.request<Charge>("/v1/charges/codi", {
      method: "POST",
      body: phone ? { method: "push", amount_mxn: amount, phone_mx: phone } : { method: "qr", amount_mxn: amount },
    });
  }

  redeem(code: string) {
    return this.request<{ api_key: string; handle: string; balance_mxn: string }>("/v1/vouchers/redeem", {
      method: "POST", body: { code },
    });
  }

  demoSession() {
    return this.request<{ api_key: string; handle: string }>("/v1/demo/session", { method: "POST" });
  }

  warmup() {
    return this.request<Warmup>("/v1/warmup", { method: "POST" });
  }

  models() {
    return this.request<{ data: CatalogModel[] }>("/v1/models");
  }

  gpuStatus() {
    return this.request<GpuStatus>("/v1/gpu/status");
  }

  /** Same signup the home page uses: a new account plus a $0.01 CoDi charge (QR or push to a phone). */
  earlyAccessCodi(method: "qr" | "push", phone: string) {
    return this.request<{ api_key: string; charge: Charge }>("/v1/early-access/codi", {
      method: "POST", body: { method, phone_mx: phone },
    });
  }

  /** Device authorization (RFC 8628 style): the secret device_code only ever travels in POST bodies. */
  deviceAuthorize(client: string) {
    return this.request<DeviceStart>("/v1/device/authorize", { method: "POST", body: { client } });
  }

  deviceToken(deviceCode: string) {
    return this.request<DeviceToken>("/v1/device/token", { method: "POST", body: { device_code: deviceCode } });
  }

  deviceCancel(deviceCode: string) {
    return this.request<{ ok: true }>("/v1/device/cancel", { method: "POST", body: { device_code: deviceCode } });
  }

  /** Revokes the key this request is signed with. The gateway only allows it for terminal keys. */
  revokeCurrentKey() {
    return this.request<{ revoked: true }>("/v1/account/keys/current/revoke", { method: "POST" });
  }

  /**
   * Waits for CHARGE_PAID of one charge on GET /v1/events (SSE), reconnecting from the last event id if the
   * stream drops. Resolves with the new balance, or null once `deadline` passes.
   */
  async waitForPayment(chargeId: string, cursor: string, deadline: number): Promise<string | null> {
    let lastId = cursor;
    while (Date.now() < deadline) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.max(0, deadline - Date.now()));
      try {
        const response = await fetch(this.settings.url + "/v1/events?cursor=" + encodeURIComponent(lastId), {
          headers: { ...this.headers(), Accept: "text/event-stream" },
          signal: controller.signal,
        });
        if (!response.ok || !response.body) throw new Error("events " + response.status);
        for await (const frame of readSse(response.body)) {
          if (frame.id) lastId = frame.id;
          let event: { type?: string; charge_id?: string; balance_mxn?: string };
          try {
            event = JSON.parse(frame.data) as typeof event;
          } catch {
            continue;
          }
          if (event.type === "CHARGE_PAID" && event.charge_id === chargeId) return event.balance_mxn ?? "";
        }
      } catch {
        if (Date.now() >= deadline) break;
        await new Promise((resolve) => setTimeout(resolve, 2_000));
      } finally {
        clearTimeout(timer);
      }
    }
    return null;
  }
}

async function* readSse(body: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder();
  let buffer = "";
  let data: string[] = [];
  let id: string | undefined;
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    let end: number;
    while ((end = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, end).replace(/\r$/, "");
      buffer = buffer.slice(end + 1);
      if (line === "") {
        if (data.length) yield { data: data.join("\n"), id };
        data = [];
        id = undefined;
      } else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
      else if (line.startsWith("id:")) id = line.slice(3).trim();
    }
  }
}
