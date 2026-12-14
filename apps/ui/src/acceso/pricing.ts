/**
 * "¿Cuántos tokens te da tu recarga?" en la portada. Todo sale de GET /v1/public/pricing, que calcula con los
 * mismos precios del catálogo y la misma función de cobro que el saldo: aquí no hay cifras escritas a mano.
 * Si el endpoint falla, la sección se queda oculta.
 */

type Recharge = { amount_mxn: number; tokens: number; input_tokens: number; output_tokens: number; output_only_tokens: number };
type PricedModel = {
  id: string; label: string; served_on: string | null;
  mxn_per_million: { input: string; output: string };
  recharges: Recharge[];
  cost?: { instance: string; region: string; usd_per_hour: string; mxn_per_hour: string; break_even_output_tokens_per_second: number };
};
export type Pricing = {
  usd_to_mxn: string; markup: string; formula: string; rounding: string;
  web_tool: { usd_per_call: string; mxn_per_call: string };
  mix: { input: number; output: number }; recharges_mxn: number[];
  models: PricedModel[]; sources: { label: string; url: string }[];
};

const pesos = (value: string | number, digits = 2) =>
  "$" + Number(value).toLocaleString("es-MX", { minimumFractionDigits: digits, maximumFractionDigits: digits });

/** 1405044 → "1.4 millones", 702523 → "702 mil". Exactly one million is "1 millón". */
export function tokenWords(count: number) {
  if (count >= 1_000_000) {
    const value = Math.floor(count / 100_000) / 10;
    return value.toLocaleString("es-MX", { maximumFractionDigits: 1 }) + (value === 1 ? " millón" : " millones");
  }
  if (count >= 1_000) return Math.floor(count / 1_000).toLocaleString("es-MX") + " mil";
  return count.toLocaleString("es-MX");
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function renderPricing(section: HTMLElement, pricing: Pricing) {
  const models = pricing.models.filter((m) => m.recharges.length);
  if (!models.length) return;
  const amounts = pricing.recharges_mxn;
  let amount = amounts.includes(20) ? 20 : amounts[0]!;
  const buttons = section.querySelector<HTMLElement>("#recarga-montos")!;
  const grid = section.querySelector<HTMLElement>("#recarga-modelos")!;
  const details = section.querySelector<HTMLElement>("#recarga-detalle")!;

  const draw = () => {
    buttons.replaceChildren(...amounts.map((value) => {
      const button = el("button", "rc-amount", pesos(value, 0));
      button.type = "button";
      button.setAttribute("aria-pressed", String(value === amount));
      button.addEventListener("click", () => { amount = value; draw(); });
      return button;
    }));
    grid.replaceChildren(...models.map((model) => {
      const recharge = model.recharges.find((r) => r.amount_mxn === amount)!;
      const card = el("article", "rc-card");
      card.append(
        el("p", "rc-model", model.label + (model.served_on ? " · " + model.served_on : "")),
        el("p", "rc-big font-digits", tokenWords(recharge.tokens) + " de tokens"),
        el("p", "rc-sub", `con ${pesos(amount, 0)}, leyendo ${pricing.mix.input} por cada ${pricing.mix.output} que escribe · o ${tokenWords(recharge.output_only_tokens)} si solo escribe`),
        el("p", "rc-line font-digits", `${pesos(model.mxn_per_million.input)} por millón leídos · ${pesos(model.mxn_per_million.output)} por millón escritos`),
      );
      if (model.cost) {
        card.append(el("p", "rc-cost",
          `La GPU (${model.cost.instance}) nos cuesta ${pesos(model.cost.mxn_per_hour)} por hora en AWS. ` +
          `Se paga sola cuando escribe ${model.cost.break_even_output_tokens_per_second.toLocaleString("es-MX")} tokens por segundo.`));
      }
      return card;
    }));
  };

  const facts = [
    pricing.formula,
    `Hoy: 1 USD = ${pesos(pricing.usd_to_mxn)} MXN y margen ×${Number(pricing.markup).toLocaleString("es-MX")}.`,
    pricing.rounding,
    `Si el modelo busca en internet, cada búsqueda cuesta ${pesos(pricing.web_tool.mxn_per_call, 4)} aparte.`,
    "No hay mensualidad: tu saldo baja solo con lo que usas.",
  ];
  const list = el("ul", "rc-facts");
  list.append(...facts.map((fact) => el("li", "", fact)));
  const verify = el("p", "rc-verify");
  const json = el("a", "", "Ver los números en crudo");
  json.href = "/v1/public/pricing";
  verify.append(json);
  for (const source of pricing.sources) {
    const link = el("a", "", source.label);
    link.href = source.url; link.target = "_blank"; link.rel = "noopener";
    verify.append(document.createTextNode(" · "), link);
  }
  details.append(list, verify);
  draw();
  section.hidden = false;
}

export async function mountPricing(section: HTMLElement | null) {
  if (!section) return;
  try {
    const response = await fetch("/v1/public/pricing", { headers: { Accept: "application/json" } });
    if (!response.ok) return;
    renderPricing(section, await response.json() as Pricing);
  } catch {
    // Sin precios no se muestra la sección.
  }
}
