import "./docs.css";
import { pages } from "./pages";

const content = document.getElementById("content")!;
const side = document.querySelector<HTMLElement>(".side")!;
const menu = document.querySelector<HTMLButtonElement>(".menu")!;

const groups = [...new Set(pages.map((page) => page.group))];
side.innerHTML = groups.map((group) => `
  <p class="group">${group}</p>
  <ul>${pages.filter((page) => page.group === group)
    .map((page) => `<li><a href="#/${page.slug}" data-slug="${page.slug}">${page.title}</a></li>`).join("")}</ul>`).join("");

const topFor: Record<string, string> = { "inicio-rapido": "primeros", conectar: "primeros", errores: "errores", cambios: "cambios" };

function render() {
  const slug = location.hash.replace(/^#\/?/, "");
  const page = pages.find((p) => p.slug === slug) ?? pages[0]!;
  content.innerHTML = page.html();
  content.classList.toggle("wide", page.slug === "");
  document.title = page.slug ? `${page.title} · Docs RefillMX` : "Docs · RefillMX";
  side.querySelectorAll("a").forEach((a) => a.toggleAttribute("aria-current", a.dataset.slug === page.slug));
  const top = topFor[page.slug] ?? (page.group === "Referencia" ? "referencia" : "");
  document.querySelectorAll<HTMLAnchorElement>(".top a").forEach((a) => a.toggleAttribute("aria-current", a.dataset.top === top));
  document.body.classList.remove("open");
  menu.setAttribute("aria-expanded", "false");
  window.scrollTo({ top: 0 });
}

content.addEventListener("click", async (event) => {
  const target = event.target as HTMLElement;
  const tab = target.closest<HTMLButtonElement>("[role=tab]");
  if (tab) {
    const box = tab.closest<HTMLElement>(".tabs")!;
    box.querySelectorAll("[role=tab]").forEach((t) => t.setAttribute("aria-selected", String(t === tab)));
    box.querySelectorAll<HTMLElement>("[role=tabpanel]").forEach((p) => (p.hidden = p.dataset.panel !== tab.dataset.tab));
    return;
  }
  const copy = target.closest<HTMLButtonElement>(".copy");
  if (copy) {
    const text = copy.closest("figure")?.querySelector("code")?.textContent ?? "";
    await navigator.clipboard.writeText(text).catch(() => undefined);
    copy.textContent = "copiado";
    setTimeout(() => (copy.textContent = "copiar"), 1400);
  }
});

menu.addEventListener("click", () => {
  const open = document.body.classList.toggle("open");
  menu.setAttribute("aria-expanded", String(open));
});

addEventListener("hashchange", render);
render();
