import type { modelListSchema } from "@refillmx/shared";
import { t } from "./language";

export type CatalogModel = ReturnType<typeof modelListSchema.parse>["data"][number];

export interface PricingModel {
  id: string;
  label: string;
  inputMxnPerM: number;
  outputMxnPerM: number;
  live: boolean;
}

const FALLBACK_MODELS: PricingModel[] = [
  {
    // Tarifa de referencia si /v1/models no responde: Gemma 4 26B a USD 0.20 / 0.60 por millón,
    // tipo de cambio 19.77 y margen 1.20 (valores de env.example). El catálogo en vivo la reemplaza.
    id: "gemma-4-26b",
    label: "Gemma 4 26B · RTX PRO 6000",
    inputMxnPerM: 4.74,
    outputMxnPerM: 14.23,
    live: false,
  },
];

const nfInt = new Intl.NumberFormat(t("es-MX", "en-US"));

function formatTokens(count: number): string {
  if (count >= 1_000_000) {
    const millions = count / 1_000_000;
    return `${millions >= 10 ? millions.toFixed(1) : millions.toFixed(2)} M`;
  }
  if (count >= 10_000) {
    return `${Math.round(count / 1_000)} ${t("mil", "K")}`;
  }
  return nfInt.format(Math.round(count));
}

function formatMxn(amount: number): string {
  return `$${amount.toFixed(2)} MXN`;
}

export function mountPesosToTokens(root: HTMLElement) {
  let models: PricingModel[] = [...FALLBACK_MODELS];
  let selectedModelIdx = 0;
  let amountMxn = 20;

  const presetButtons = [...root.querySelectorAll<HTMLButtonElement>("[data-mxn-preset]")];
  const slider = root.querySelector<HTMLInputElement>("#pt-slider")!;
  const amountDisplay = root.querySelector<HTMLElement>("#pt-amount-display")!;
  const modelSelector = root.querySelector<HTMLElement>("#pt-model-selector")!;
  const rateSource = root.querySelector<HTMLElement>("#pt-rate-source")!;
  const rateInput = root.querySelector<HTMLElement>("#pt-rate-input")!;
  const rateOutput = root.querySelector<HTMLElement>("#pt-rate-output")!;
  const outMixedTokens = root.querySelector<HTMLElement>("#pt-out-mixed")!;
  const outInputTokens = root.querySelector<HTMLElement>("#pt-out-input")!;
  const outOutputTokens = root.querySelector<HTMLElement>("#pt-out-output")!;
  const outChats = root.querySelector<HTMLElement>("#pt-out-chats")!;
  const outCoding = root.querySelector<HTMLElement>("#pt-out-coding")!;
  const formulaLine = root.querySelector<HTMLElement>("#pt-formula-line")!;

  function renderModelButtons() {
    modelSelector.replaceChildren();
    if (models.length <= 1) {
      const m = models[0]!;
      const pill = document.createElement("span");
      pill.className = "pt-model-badge font-digits";
      pill.textContent = m.label;
      modelSelector.appendChild(pill);
      return;
    }
    models.forEach((m, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `pt-model-btn font-digits${idx === selectedModelIdx ? " is-active" : ""}`;
      btn.textContent = m.label;
      btn.setAttribute("aria-pressed", String(idx === selectedModelIdx));
      btn.addEventListener("click", () => {
        selectedModelIdx = idx;
        renderModelButtons();
        render();
      });
      modelSelector.appendChild(btn);
    });
  }

  function render() {
    const model = models[selectedModelIdx] ?? FALLBACK_MODELS[0]!;
    const inputPerM = Math.max(0.01, model.inputMxnPerM);
    const outputPerM = Math.max(0.01, model.outputMxnPerM);

    // Mezcla realista de conversación y agentes de código: 75% entrada / 25% salida (3:1)
    const blendedPerM = inputPerM * 0.75 + outputPerM * 0.25;
    const mixedTokens = Math.floor((amountMxn / blendedPerM) * 1_000_000);
    const pureInputTokens = Math.floor((amountMxn / inputPerM) * 1_000_000);
    const pureOutputTokens = Math.floor((amountMxn / outputPerM) * 1_000_000);

    // Estimados transparentes: ~2,400 tokens/conversación corta; ~24,000 tokens/sesión de código
    const chats = Math.max(1, Math.floor(mixedTokens / 2_400));
    const codingSessions = Math.max(1, Math.floor(mixedTokens / 24_000));

    amountDisplay.textContent = formatMxn(amountMxn);
    slider.value = String(amountMxn);
    presetButtons.forEach((btn) => {
      const val = Number(btn.dataset.mxnPreset);
      const active = val === amountMxn;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", String(active));
    });

    rateSource.textContent = model.live
      ? t("Tarifas en vivo · GET /v1/models", "Live rates · GET /v1/models")
      : t("Tarifa de referencia · catálogo abierto", "Reference rate · open catalog");
    rateInput.textContent = `$${inputPerM.toFixed(2)} MXN / 1M`;
    rateOutput.textContent = `$${outputPerM.toFixed(2)} MXN / 1M`;

    outMixedTokens.textContent = formatTokens(mixedTokens);
    outInputTokens.textContent = formatTokens(pureInputTokens);
    outOutputTokens.textContent = formatTokens(pureOutputTokens);
    outChats.textContent = `~${nfInt.format(chats)}`;
    outCoding.textContent = `~${nfInt.format(codingSessions)}`;

    const amount = formatMxn(amountMxn);
    const blended = `$${blendedPerM.toFixed(2)} MXN / 1M`;
    formulaLine.textContent = t(
      `Recarga ${amount} (0% comisión CoDi) → costo promedio ${blended} tokens mixtos (3:1) → corte exacto en $0.00 MXN (HTTP 402)`,
      `Top up ${amount} (0% CoDi commission) → average cost ${blended} mixed tokens (3:1) → stops at exactly $0.00 MXN (HTTP 402)`,
    );
  }

  presetButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const val = Number(btn.dataset.mxnPreset);
      if (!Number.isNaN(val) && val > 0) {
        amountMxn = val;
        render();
      }
    });
  });

  slider.addEventListener("input", () => {
    const val = Number(slider.value);
    if (!Number.isNaN(val) && val > 0) {
      amountMxn = val;
      render();
    }
  });

  renderModelButtons();
  render();

  return {
    updateCatalog(catalog: CatalogModel[]) {
      const parsed: PricingModel[] = [];
      for (const item of catalog) {
        const inp = Number(item.pricing_mxn_per_million.input);
        const out = Number(item.pricing_mxn_per_million.output);
        if (Number.isFinite(inp) && Number.isFinite(out) && inp > 0 && out > 0) {
          parsed.push({
            id: item.id,
            label: item.label || item.id,
            inputMxnPerM: inp,
            outputMxnPerM: out,
            live: true,
          });
        }
      }
      if (!parsed.length) return;
      models = parsed;
      selectedModelIdx = 0;
      renderModelButtons();
      render();
    },
  };
}
