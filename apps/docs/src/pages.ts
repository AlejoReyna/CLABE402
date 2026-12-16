import { home } from "./content/home";
import { chatWeb, cliPage, connect, quickstart } from "./content/getting-started";
import { balance, charges, pay402 } from "./content/billing";
import { auth, chat, messagesPage, models, responsesPage } from "./content/inference";
import { infraPage } from "./content/infrastructure";
import { changelogPage, errorsPage, eventsPage, notFoundPage } from "./content/operations";

export type TopSection = "guias" | "cli" | "referencia" | "infra" | "cambios" | "";

export type Page = {
  slug: string;
  title: string;
  group: string;
  top: TopSection;
  keywords: string;
  html: () => string;
};

/** Navigation order for sidebar, next/prev pager and local filter. */
export const pages: Page[] = [
  {
    slug: "",
    title: "Inicio",
    group: "Introducción",
    top: "",
    keywords: "portada clabe402 inicio pesos mxn codi 402",
    html: home,
  },
  {
    slug: "inicio-rapido",
    title: "Inicio rápido",
    group: "Primeros pasos",
    top: "guias",
    keywords: "primera solicitud curl python node jq openai_base_url clabe402_api_key clabe402_model llave api key",
    html: quickstart,
  },
  {
    slug: "chat-web",
    title: "Chat web",
    group: "Primeros pasos",
    top: "guias",
    keywords: "chat exploracion borrador voucher cupo acceso anticipado pending expired insufficient_balance",
    html: chatWeb,
  },
  {
    slug: "cli",
    title: "CLI universal (npx)",
    group: "Primeros pasos",
    top: "cli",
    keywords: "npx clabe402 codex claude opencode grok vincular doctor saldo modelos recargar seguir logout",
    html: cliPage,
  },
  {
    slug: "conectar",
    title: "Editores y config manual",
    group: "Primeros pasos",
    top: "cli",
    keywords: "conectar app codex claude code opencode grok build kimi code continue cursor cline zed toml yaml",
    html: connect,
  },
  {
    slug: "pagos-402",
    title: "Pagos con CoDi y 402",
    group: "Saldo y pagos",
    top: "guias",
    keywords: "402 payment_required insufficient_quota reserva liquidacion codi pey charge null reintento streaming cancelacion",
    html: pay402,
  },
  {
    slug: "autenticacion",
    title: "Autenticación",
    group: "Referencia de la API",
    top: "referencia",
    keywords: "bearer sk-refill x-refillmx-session 401 invite_required invalid_api_key revocar",
    html: auth,
  },
  {
    slug: "modelos",
    title: "Modelos",
    group: "Referencia de la API",
    top: "referencia",
    keywords: "/v1/models /v1/public/chat-models pricing_mxn_per_million max_output_tokens interfaces auto_saver manual fallback",
    html: models,
  },
  {
    slug: "chat",
    title: "Chat Completions",
    group: "Referencia de la API",
    top: "referencia",
    keywords: "/v1/chat/completions stream sse done tools vision max_tokens max_completion_tokens 400 413",
    html: chat,
  },
  {
    slug: "responses",
    title: "Responses",
    group: "Referencia de la API",
    top: "referencia",
    keywords: "/v1/responses codex input output_text function_call payment_url 402 sse",
    html: responsesPage,
  },
  {
    slug: "messages",
    title: "Messages",
    group: "Referencia de la API",
    top: "referencia",
    keywords: "/v1/messages /v1/messages/count_tokens claude anthropic_base_url billing_error 529 overloaded_error",
    html: messagesPage,
  },
  {
    slug: "saldo",
    title: "Cuenta y saldo",
    group: "Referencia de la API",
    top: "referencia",
    keywords: "/v1/account/access /v1/account/balance /v1/account/usage/today ledger event_cursor 501 email",
    html: balance,
  },
  {
    slug: "recargas",
    title: "Recargas CoDi",
    group: "Referencia de la API",
    top: "referencia",
    keywords: "/v1/charges/codi qr push link phone_mx 10 20 50 201 202 creating pending paid expired failed 503 link_unavailable",
    html: charges,
  },
  {
    slug: "eventos",
    title: "Kubo y eventos SSE",
    group: "Referencia de la API",
    top: "referencia",
    keywords: "/v1/events /v1/threads/notify last-event-id cursor heartbeat kubo working thread_done charge_paid gift_received fund",
    html: eventsPage,
  },
  {
    slug: "errores",
    title: "Errores",
    group: "Referencia de la API",
    top: "referencia",
    keywords: "400 401 402 403 404 413 429 502 503 529 invite_required invalid_api_key gpu_paused gpu_warming_up gpu_busy",
    html: errorsPage,
  },
  {
    slug: "infraestructura",
    title: "Infraestructura",
    group: "Infraestructura",
    top: "infra",
    keywords: "aws lightsail contenedor postgresql rds ses lambda ec2 iam oidc github actions google cloud run gcp gpu nvidia rtx pro 6000 blackwell vllm gemma nvfp4 cloud storage secret manager sentinel",
    html: infraPage,
  },
  {
    slug: "cambios",
    title: "Registro de cambios",
    group: "Más",
    top: "cambios",
    keywords: "changelog historial cambios hitos versiones",
    html: changelogPage,
  },
];

export { notFoundPage };

export function parseHash(rawHash: string): { slug: string; anchor: string | null } {
  const cleaned = rawHash.replace(/^#\/?/, "");
  if (!cleaned) return { slug: "", anchor: null };
  const [slugPart = "", anchorPart] = cleaned.split("#");
  return {
    slug: slugPart.replace(/\/+$/, ""),
    anchor: anchorPart ? decodeURIComponent(anchorPart) : null,
  };
}

export function findPage(slug: string): Page | undefined {
  return pages.find((p) => p.slug === slug);
}
