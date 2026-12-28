**English** · [Español](README.es.md)

# CLABE402

CLABE402 is an LLM inference service that runs open-weight models on its own GPU and bills per token in Mexican pesos. It exposes OpenAI- and Anthropic-compatible APIs, and users top up with CoDi (Mexico's bank-to-bank QR and push payments) instead of an international card. When the balance runs out, the API answers `HTTP 402` with a top-up charge that can be paid on the spot.

[Website](https://www.clabe402.xyz) · [Web chat](https://www.clabe402.xyz/chat/) · [Docs](https://docs.clabe402.xyz/) · [CLI on npm](https://www.npmjs.com/package/clabe402)

<img src="docs/img/chat.jpg" alt="CLABE402 web chat: conversation in the center, peso balance, CoDi top-up button and per-message costs on the right" width="760">

The product interface and most of the documentation are in Spanish, because the users are in Mexico. The project was built for Hackatón México 2026.

## Architecture

```text
Browser · Desktop companion · CLI (npx clabe402) · Codex / Claude Code / OpenCode / Grok Build
        │  HTTPS
        ▼
┌──────────────────────────── AWS ────────────────────────────┐
│ Lightsail container service (one container)                 │
│   Node 22 gateway + website + /chat/ + /admin/ + docs       │
│        │ TLS, verify-full            │                      │
│        ▼                             ▼                      │
│   Managed PostgreSQL             Amazon SES                 │
│   (ledger in MXN)                (login codes, gift emails) │
└────────┬─────────────────────────────────────┬──────────────┘
         │ HTTPS + signed webhooks             │ HTTPS + bearer key
         ▼                                     ▼
   pey (CoDi API)        ┌────────── Google Cloud, us-central1 ──────────┐
                         │ Cloud Run + vLLM, Gemma 4 26B (NVFP4)         │
                         │   half an NVIDIA RTX PRO 6000 Blackwell, 48 GB│
                         │   scales to zero, at most 1 instance          │
                         │        ▲ weights (Run:ai Model Streamer)      │
                         │ Cloud Storage · Secret Manager                │
                         └───────────────────────────────────────────────┘
```

What happens to a request:

1. The gateway authenticates the key. Only its SHA-256 hash is stored.
2. It checks for a free seat on the GPU. If there is none, the caller gets `429 gpu_full` with `Retry-After` and is not charged.
3. It estimates the cost and reserves that amount in PostgreSQL. If the balance is too low, it answers `402`, with a CoDi charge attached when one can be created.
4. It forwards the request to vLLM. If the GPU does not become ready in time, it releases the reservation and answers `503 gpu_warming_up`.
5. It settles the real cost from the token usage vLLM reports, writes a ledger entry and releases what was left of the reservation.

## What is interesting technically

**Metered billing that holds up under concurrency**

- All money is integer micro-pesos (`bigint`). Token price, exchange rate and markup are multiplied first and rounded once: [`money.ts`](apps/api/src/domain/money.ts).
- Requests follow reserve, then settle or release, under a row lock per account, so parallel requests cannot spend the same balance twice: [`postgres.ts`](apps/api/src/adapters/postgres.ts).
- The ledger is append-only. A PostgreSQL trigger rejects `UPDATE`, `DELETE` and `TRUNCATE`: [`001_initial.sql`](apps/api/db/001_initial.sql).
- Payment webhooks are verified against the raw body and credited through a unique idempotency key, so a replayed webhook adds nothing: [`webhook.ts`](apps/api/src/application/webhook.ts).

**One gateway, three API formats**

- `/v1/chat/completions`, `/v1/responses` and `/v1/messages` share the same billing and streaming core. That is what lets Codex, Claude Code, OpenCode and Grok Build run on the same balance: [`responses.ts`](apps/api/src/domain/responses.ts), [`messages.ts`](apps/api/src/domain/messages.ts).
- The gateway can run `web_search`, `web_fetch`, a clock and a calculator on the server. Calls to any other tool go back to the client untouched: [`web-tools.ts`](apps/api/src/domain/web-tools.ts).
- In the web chat, a dropped connection does not lose the answer. The gateway keeps recent frames in memory and the client resumes by frame ID. This works because there is a single gateway instance; more replicas would need a shared store.

**Serving on a fractional, scale-to-zero GPU**

- vLLM serves Gemma 4 26B in NVIDIA's 4-bit NVFP4 format with an FP8 KV cache, a 65,536-token context and up to 16 concurrent sequences, on half a card: [`gpu-gcp.sh`](infra/gcp-gpu/gpu-gcp.sh).
- Weights stream from Cloud Storage straight to the GPU, with no local disk. A cold start still takes several minutes, so the gateway waits up to 10 minutes by default and the reservation is held for longer than that wait.
- Admission control caps active accounts (5 by default) below the 16-sequence limit, which leaves room for coding agents that send parallel requests with long contexts: [`tope-usuarios-gpu.md`](docs/tope-usuarios-gpu.md).

**Operations**

- A push to `main` runs CI, builds one image, deploys it to Lightsail, waits for the deployment to become active and checks `/health`. GitHub Actions signs in to AWS with OIDC: [`deploy-api.yml`](.github/workflows/deploy-api.yml).
- API tests run against a real PostgreSQL 16, with Playwright for the browser flows: [`ci.yml`](.github/workflows/ci.yml).
- Sentinel is a separate Telegram bot that watches the GPU, the gateway and estimated costs with read-only cloud roles: [`apps/sentinel`](apps/sentinel/README.md).

## What is in production and what is not

| Setup | Status |
| --- | --- |
| Gemma 4 26B on Cloud Run, half an RTX PRO 6000 | **In production.** Serves all public traffic. |
| Gemma 4 26B and Qwen3 1.7B sharing the same half GPU | Tested on an isolated revision, not published. [Results](docs/infra-gcp-dual-mini-nano.md) |
| Gemma on L4 Spot VMs, with Terraform and Workload Identity Federation | Prepared, with provisioning locked. No command creates a VM. [Details](infra/gcp-spot/README.md) |
| Qwen3.6 35B on AWS EC2 (`g6e.xlarge`, L40S) | Retired. The scripts remain in [`infra/aws-gpu`](infra/aws-gpu/README.md). |
| Qwen3.6 35B on Modal | Earlier setup. The code remains in [`infra/modal`](infra/modal/README.md). |

## Try it

**In the browser.** Open the [web chat](https://www.clabe402.xyz/chat/). You can look around without an account. Sending a message needs a voucher or a six-digit code sent to your email.

**From the terminal.** With Node.js 22 or newer:

```sh
npx clabe402          # menu: coding agents, balance, top-ups, settings
npx clabe402 codex    # or claude, opencode, grok
npx clabe402 doctor   # checks server, session, models and apps; free, does not start the GPU
```

The CLI configures each agent for you and backs up any config file before changing it.

<img src="docs/img/cli.png" alt="CLABE402 CLI menu listing Codex, Claude Code, OpenCode and Grok Build, with balance and top-up options" width="620">

**From code.** The API follows the OpenAI Chat Completions format:

```sh
curl https://www.clabe402.xyz/v1/chat/completions \
  -H "Authorization: Bearer $CLABE402_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"gemma-4-26b","messages":[{"role":"user","content":"Hello"}]}'
```

## Run it locally

You need Node.js 22+, pnpm 10 and PostgreSQL 16.

```sh
cp env.example .env     # then fill it in, see below
pnpm install --frozen-lockfile
pnpm --filter @refillmx/shared build
pnpm --filter api migrate
pnpm dev                # http://127.0.0.1:5173
```

The gateway validates its settings on startup. `env.example` leaves `PEY_API_KEY`, `PEY_WEBHOOK_SECRET` and `UPSTREAM_LLM_API_KEY` empty, and all three are required (the webhook secret must be base64, at least 16 bytes). `UPSTREAM_LLM_BASE_URL` must be the HTTPS address of an OpenAI-compatible server.

The tests are the easiest way to exercise the billing flow, because they bring their own payment and inference stand-ins. They only need an empty database:

```sh
pnpm -r typecheck && pnpm -r build
DATABASE_URL="$TEST_DATABASE_URL" pnpm --filter api migrate
pnpm --filter api test
```

Export `TEST_DATABASE_URL` first. Browser tests are skipped unless you also set `TEST_BROWSER=chromium` and install it with `pnpm --filter api exec playwright install chromium`.

## Repository map

| Path | What it is |
| --- | --- |
| [`apps/api`](apps/api) | Gateway: API, billing, payments, admin and audit routes (TypeScript, Hono, PostgreSQL) |
| [`apps/chat`](apps/chat/README.md) | Web chat |
| [`apps/cli`](apps/cli/README.md) | `clabe402` command, published on npm |
| [`apps/ui`](apps/ui), [`apps/admin`](apps/admin), [`apps/docs`](apps/docs/README.md) | Website, admin console and docs site |
| [`apps/terminal`](apps/terminal/README.md) | Browser terminal for redeeming vouchers |
| [`apps/desktop`](apps/desktop) | Desktop companion (Tauri, Rust) |
| [`apps/sentinel`](apps/sentinel/README.md) | Monitoring bot |
| [`packages/shared`](packages/shared) | Schemas shared by the gateway and its clients |
| [`infra`](infra) | GPU deployments and the alternate email Lambda |

Names such as `refillmx` in packages and services come from the project's earlier name, RefillMX.

## More documentation

All of these are in Spanish.

- [Infrastructure](https://docs.clabe402.xyz/#/infraestructura): full GPU settings, every AWS and Google Cloud service, and sources.
- [CI/CD](docs/CI-CD.md): workflows, environments and rollback.
- [Development and operations](docs/DESARROLLO.md): deployment, model context, web search and hooks. Its inference section still describes the earlier Modal and EC2 setup.
- [Dated update log](README.es.md): at the top of the Spanish README.
- [Video of the first trial at a secondary school](https://www.clabe402.xyz/#historia-cetis).
