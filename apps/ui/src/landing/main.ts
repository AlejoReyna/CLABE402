import "./landing.css";
import { mountInstallSection } from "./apps-view";
import { mountDocsView } from "./docs-view";
import { mountHeroParticles } from "./hero-particles";
import { english, t } from "./language";
import { mountPesosToTokens } from "./pesos-to-tokens";

const KEY = "rfl.k";
const LEGACY_KEY = "refillmx-key";
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

const $ = <T extends HTMLElement = HTMLElement>(selector: string, root: ParentNode = document) =>
  root.querySelector<T>(selector)!;
const $$ = <T extends HTMLElement = HTMLElement>(selector: string, root: ParentNode = document) =>
  Array.from(root.querySelectorAll<T>(selector));

function storedKey(): string | undefined {
  try {
    return localStorage.getItem(KEY) ?? localStorage.getItem(LEGACY_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

/* ---------- Toast y portapapeles ---------- */
let toastTimer = 0;
function showToast(message: string) {
  const el = $("#site-toast");
  el.textContent = message;
  el.classList.add("is-shown");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove("is-shown"), 2400);
}

async function copyText(text: string, message = t("Copiado al portapapeles.", "Copied to the clipboard.")) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      throw new Error("fallback");
    }
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand("copy");
    } catch {
      message = t("No se pudo copiar. Revisa el permiso del portapapeles.", "Couldn't copy. Check the clipboard permission.");
    }
    ta.remove();
  }
  showToast(message);
}

/* ---------- Logo scramble ---------- */
const GLYPHS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/\\-*$#@%&_";
let scrambleRaf = 0;
function runLogoScramble() {
  const el = $("#scramble-logo");
  const finalHtml = 'CLABE<span class="font-digits" style="color:#a1a1aa">402</span>';
  if (reduceMotion) {
    el.innerHTML = finalHtml;
    return;
  }
  cancelAnimationFrame(scrambleRaf);
  const target = "CLABE402";
  const start = performance.now();
  const frame = (now: number) => {
    const p = Math.min(1, (now - start) / 700);
    const locked = Math.floor(p * target.length);
    let html = "";
    for (let i = 0; i < target.length; i++) {
      const isDigit = i >= 5;
      if (i < locked || p >= 1) {
        html += isDigit
          ? `<span class="font-digits" style="color:#a1a1aa">${target[i]}</span>`
          : `<span>${target[i]}</span>`;
      } else {
        const ch = GLYPHS[Math.floor(Math.random() * GLYPHS.length)]!;
        html += `<span class="font-digits" style="color:rgba(228,228,231,0.42)">${ch}</span>`;
      }
    }
    el.innerHTML = p >= 1 ? finalHtml : html;
    if (p < 1) scrambleRaf = requestAnimationFrame(frame);
  };
  scrambleRaf = requestAnimationFrame(frame);
}

$("#brand-logo").addEventListener("mouseenter", runLogoScramble);
runLogoScramble();

/* ---------- Ripple Material 3 ---------- */
document.addEventListener("pointerdown", (event) => {
  const target = (event.target as HTMLElement).closest<HTMLElement>(".md-ripple");
  if (!target || reduceMotion) return;
  const rect = target.getBoundingClientRect();
  const size = Math.max(rect.width, rect.height);
  const wave = document.createElement("span");
  wave.className = "md-ripple-wave";
  Object.assign(wave.style, {
    width: `${size}px`,
    height: `${size}px`,
    left: `${event.clientX - rect.left - size / 2}px`,
    top: `${event.clientY - rect.top - size / 2}px`,
    background: target.classList.contains("md-ripple-dark")
      ? "rgba(0, 0, 0, 0.18)"
      : "rgba(228, 228, 231, 0.22)",
  });
  target.appendChild(wave);
  window.setTimeout(() => wave.remove(), 560);
});

/* ---------- Spotlight Hover & GPU 3D Tilt ---------- */
if (!reduceMotion) {
  $$(".spotlight-card").forEach((card) => {
    card.addEventListener("pointermove", (event) => {
      const r = card.getBoundingClientRect();
      const x = event.clientX - r.left;
      const y = event.clientY - r.top;
      card.style.setProperty("--mx", `${x}px`);
      card.style.setProperty("--my", `${y}px`);
      if (card.hasAttribute("data-tilt")) {
        const rx = (y / r.height - 0.5) * -6;
        const ry = (x / r.width - 0.5) * 7;
        card.style.setProperty("--rx", `${rx.toFixed(2)}deg`);
        card.style.setProperty("--ry", `${ry.toFixed(2)}deg`);
      }
    });
    card.addEventListener("pointerleave", () => {
      if (card.hasAttribute("data-tilt")) {
        card.style.setProperty("--rx", "0deg");
        card.style.setProperty("--ry", "0deg");
      }
    });
  });
}

/* ---------- Scroll Reveal (IntersectionObserver) ---------- */
if (!reduceMotion && "IntersectionObserver" in window) {
  const io = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add("is-visible");
          io.unobserve(entry.target);
        }
      });
    },
    { threshold: 0.12 },
  );
  $$(".reveal-on-scroll:not(.is-visible)").forEach((el) => io.observe(el));
} else {
  $$(".reveal-on-scroll").forEach((el) => el.classList.add("is-visible"));
}

/* ---------- Vista 1: Motor WebGL2 de partículas en Plata Acuñada ---------- */
const heroCanvas = document.getElementById("hero-canvas") as HTMLCanvasElement | null;
if (heroCanvas) {
  mountHeroParticles(heroCanvas, reduceMotion);
}

/* ---------- Vista 2: De pesos a tokens ---------- */
const pesosSection = $("#pesos-a-tokens");
const pesosView = mountPesosToTokens(pesosSection);

/* ---------- Enlaces a Docs (apps/docs: /docs/ en local, docs.clabe402.xyz en producción) ---------- */
const isLocalDev = location.hostname === "127.0.0.1" || location.hostname === "localhost";
const docsHref = isLocalDev ? "/docs/" : "https://docs.clabe402.xyz/";
$$<HTMLAnchorElement>("[data-docs-link]").forEach((link) => {
  link.href = docsHref;
});

/* ---------- Vista Docs integrada (#docs-view, disponible vía hash #docs) ---------- */
const landingView = $("#landing-view");
const docsView = $("#docs-view");
const docsController = mountDocsView(docsView, copyText);

function switchView(next: "landing" | "docs", scrollSelector?: string) {
  landingView.hidden = next !== "landing";
  docsView.hidden = next !== "docs";

  if (next === "docs") {
    docsController.render();
    window.scrollTo({ top: 0, behavior: reduceMotion ? "auto" : "smooth" });
    $("#docs-title").focus();
  } else if (scrollSelector) {
    const target = document.querySelector<HTMLElement>(scrollSelector);
    if (target) target.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth" });
  } else {
    window.scrollTo({ top: 0, behavior: reduceMotion ? "auto" : "smooth" });
  }
}

$("#docs-back-btn").addEventListener("click", () => switchView("landing"));

$("#brand-logo").addEventListener("click", (event) => {
  event.preventDefault();
  switchView("landing");
});

$("#nav-install").addEventListener("click", (event) => {
  event.preventDefault();
  switchView("landing", "#como-instalar");
});

/* ---------- Vista 1B: chat web o terminal ---------- */
const chooseSection = $("#elige-como");
$$<HTMLButtonElement>("[data-choose-copy]", chooseSection).forEach((button) => {
  button.addEventListener("click", () => {
    void copyText(button.dataset.chooseCopy ?? "", t("Comando copiado.", "Command copied."));
  });
});
$<HTMLAnchorElement>("[data-choose-install]", chooseSection).addEventListener("click", (event) => {
  event.preventDefault();
  switchView("landing", "#como-instalar");
});

/** Muestra `npx clabe402` solo cuando el gateway lo habilita (CLI_NPX_ENABLED); si no, los comandos manuales. */
function setChooseNpx(enabled: boolean) {
  $$("[data-choose-npx]", chooseSection).forEach((el) => (el.hidden = !enabled));
  $$("[data-choose-manual]", chooseSection).forEach((el) => (el.hidden = enabled));
}

$("#cta-copy-npx").addEventListener("click", () => {
  void copyText("npx clabe402", t("Comando npx clabe402 copiado.", "npx clabe402 command copied."));
});

/* ---------- Transición fluida hacia /chat/ y /docs/ (efecto misma página) ---------- */
let leavingPage = false;
window.addEventListener("pageshow", () => {
  leavingPage = false;
  document.body.classList.remove("is-leaving-to-chat");
});

function transitionTo(href: string) {
  if (reduceMotion) {
    window.location.assign(href);
    return;
  }
  if (leavingPage) return;
  leavingPage = true;
  try {
    sessionStorage.setItem("clabe402.fromLanding", String(Date.now()));
  } catch {
    /* private mode */
  }
  document.body.classList.add("is-leaving-to-chat");
  window.setTimeout(() => {
    window.location.assign(href);
  }, 350);
}

$$<HTMLAnchorElement>('a[href="/chat/"], a[href="/chat"], a[data-docs-link]').forEach((link) => {
  link.addEventListener("click", (event) => {
    if (
      reduceMotion ||
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      link.target === "_blank"
    ) {
      return;
    }
    event.preventDefault();
    transitionTo(link.href);
  });
});

/* ---------- Registro / inicio de sesión con código por correo (PR #60) ---------- */
const emailTrigger = document.getElementById("nav-email-login") as HTMLButtonElement | null;
const emailModal = document.getElementById("email-login-modal");
const emailBox = document.getElementById("email-login-box") as HTMLFormElement | null;
const emailInput = document.getElementById("email-login-input") as HTMLInputElement | null;
const emailCodeWrap = document.getElementById("email-code-wrap");
const emailCode = document.getElementById("email-login-code") as HTMLInputElement | null;
const emailSubmit = document.getElementById("email-login-submit") as HTMLButtonElement | null;
const emailHint = document.getElementById("email-login-hint");

if (emailTrigger && emailModal && emailBox && emailInput && emailCodeWrap && emailCode && emailSubmit && emailHint) {
  let emailStep: "email" | "code" = "email";
  let localMockMode = false;

  const setHint = (msg: string, tone: "" | "err" | "ok" = "") => {
    emailHint.textContent = msg;
    if (tone) emailHint.dataset.tone = tone;
    else delete emailHint.dataset.tone;
  };

  // The gateway explains its errors in Spanish; in English the reason comes from the error code.
  const errorsInEnglish: Record<string, string> = {
    invalid_email: "Enter a valid email address.",
    invalid_code: "That code is invalid or expired. After five attempts, ask for a new one.",
    rate_limit: "Too many attempts. Check your inbox or try again later.",
    email_unavailable: "We couldn't email you the code. Try again in a moment.",
    email_signup_ip_limit: "Too many accounts were opened from this network today. Try again tomorrow.",
    account_paused: "This account is paused.",
  };
  type ApiError = { code?: string; message?: string };
  const reason = (error: ApiError | undefined, fallback: string) =>
    (english ? errorsInEnglish[error?.code ?? ""] : error?.message) ?? fallback;

  const openEmailModal = () => {
    emailModal.hidden = false;
    (emailStep === "code" ? emailCode : emailInput).focus();
  };

  const closeEmailModal = () => {
    emailModal.hidden = true;
    emailTrigger.focus();
  };

  emailTrigger.addEventListener("click", openEmailModal);
  $$("[data-email-close]", emailModal).forEach((el) => el.addEventListener("click", closeEmailModal));
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !emailModal.hidden) closeEmailModal();
  });

  void fetch("/v1/public/config", { credentials: "same-origin" })
    .then(async (res) => {
      if (!res.ok) throw new Error("unavailable");
      const cfg = (await res.json()) as { email_login?: boolean };
      emailTrigger.hidden = cfg.email_login !== true;
    })
    .catch(() => {
      if (isLocalDev) {
        localMockMode = true;
        emailTrigger.hidden = false;
      }
    });

  emailBox.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (emailSubmit.disabled) return;
    const email = emailInput.value.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      setHint(t("Escribe un correo válido.", "Enter a valid email address."), "err");
      return emailInput.focus();
    }
    if (emailStep === "code" && !/^\d{6}$/.test(emailCode.value.trim())) {
      setHint(t("Escribe el código de 6 dígitos que llegó a tu correo.", "Enter the 6-digit code we emailed you."), "err");
      return emailCode.focus();
    }
    emailSubmit.disabled = true;
    try {
      if (emailStep === "email") {
        let masked = email.replace(/^(.).*@/, "$1***@");
        let expires = 10;
        if (!localMockMode) {
          const res = await fetch("/v1/auth/email/request-code", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email }),
            credentials: "same-origin",
          });
          const data = (await res.json().catch(() => ({}))) as {
            email_masked?: string;
            expires_in_minutes?: number;
            error?: ApiError;
          };
          if (!res.ok) throw new Error(reason(data.error, t("No pudimos enviar el código.", "We couldn't send the code.")));
          masked = data.email_masked ?? masked;
          expires = data.expires_in_minutes ?? expires;
        }
        emailStep = "code";
        emailInput.readOnly = true;
        emailCodeWrap.hidden = false;
        emailCode.hidden = false;
        emailSubmit.textContent = t("Entrar", "Log in");
        setHint(
          localMockMode
            ? t(`Vista previa local: usa el código 123456 enviado a ${masked}.`, `Local preview: use the code 123456 sent to ${masked}.`)
            : t(`Te mandamos un código a ${masked}. Vence en ${expires} minutos.`, `We sent a code to ${masked}. It expires in ${expires} minutes.`),
        );
        emailCode.focus();
        return;
      }

      const code = emailCode.value.trim();
      let apiKey = "";
      if (localMockMode) {
        if (code !== "123456") throw new Error(t("El código no es válido o ya venció (usa 123456 en vista previa).", "That code is invalid or expired (use 123456 in the preview)."));
        apiKey = "sk-refill-" + "e".repeat(43);
      } else {
        const res = await fetch("/v1/auth/email/verify-code", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, code }),
          credentials: "same-origin",
        });
        const data = (await res.json().catch(() => ({}))) as { api_key?: string; error?: ApiError };
        if (!res.ok || !data.api_key) throw new Error(reason(data.error, t("El código no es válido o ya venció.", "That code is invalid or expired.")));
        apiKey = data.api_key;
      }
      try {
        localStorage.setItem(KEY, apiKey);
      } catch {
        /* private mode */
      }
      setHint(t("Listo, entrando al chat…", "Done, opening the chat…"), "ok");
      transitionTo("/chat/");
    } catch (err) {
      setHint(err instanceof Error ? err.message : t("No pudimos completar la entrada.", "We couldn't log you in."), "err");
    } finally {
      emailSubmit.disabled = false;
    }
  });
}

/* ---------- Vista 4: Cómo instalar (CLI interactivo) ---------- */
mountInstallSection({
  section: $("#como-instalar"),
  storedKey,
  copyText,
  onConfig: setChooseNpx,
  onCatalog(models) {
    pesosView.updateCatalog(models);
    if (models[0]?.id) docsController.setModelId(models[0].id);
  },
});
