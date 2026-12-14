import "./docs.css";
import { esc } from "./components";
import { findPage, notFoundPage, pages, parseHash, type Page } from "./pages";

const content = document.getElementById("content")!;
const sideNav = document.getElementById("side-nav")!;
const filterInput = document.getElementById("docs-filter") as HTMLInputElement;
const filterStatus = document.getElementById("docs-filter-status")!;
const menuBtn = document.querySelector<HTMLButtonElement>(".menu")!;
const backdrop = document.getElementById("backdrop")!;
const liveRegion = document.getElementById("live-region")!;

let activeSlug = "";

function announce(message: string): void {
  liveRegion.textContent = "";
  requestAnimationFrame(() => {
    liveRegion.textContent = message;
  });
}

function normalizeQuery(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function renderSidebar(query = ""): void {
  const q = normalizeQuery(query);
  const filtered = q
    ? pages.filter((p) => {
        const haystack = normalizeQuery(`${p.title} ${p.slug} ${p.group} ${p.keywords}`);
        return q.split(/\s+/).every((part) => haystack.includes(part));
      })
    : pages;

  if (q) {
    filterStatus.textContent =
      filtered.length === 1 ? "1 resultado" : `${filtered.length} resultados`;
  } else {
    filterStatus.textContent = "";
  }

  if (filtered.length === 0) {
    sideNav.innerHTML = `<p class="side-empty">Sin coincidencias para tu filtro. Prueba con <code>402</code>, <code>codex</code>, <code>/v1/models</code> o <code>529</code>.</p>`;
    return;
  }

  const groups = [...new Set(filtered.map((p) => p.group))];
  sideNav.innerHTML = groups
    .map(
      (group) => `
        <p class="group">${esc(group)}</p>
        <ul>${filtered
          .filter((page) => page.group === group)
          .map(
            (page) =>
              `<li><a href="#/${esc(page.slug)}" data-slug="${esc(page.slug)}"${
                page.slug === activeSlug ? ' aria-current="page"' : ""
              }>${esc(page.title)}</a></li>`
          )
          .join("")}</ul>`
    )
    .join("");
}

function pagerHtml(page: Page): string {
  const idx = pages.findIndex((p) => p.slug === page.slug);
  if (idx <= 0) return "";
  const prev = pages[idx - 1];
  const next = pages[idx + 1];
  const prevLink =
    prev && prev.slug !== ""
      ? `<a class="pager-link" href="#/${esc(prev.slug)}"><span class="pager-dir">← Anterior</span><span>${esc(prev.title)}</span></a>`
      : `<a class="pager-link" href="#/"><span class="pager-dir">← Anterior</span><span>Inicio</span></a>`;
  const nextLink = next
    ? `<a class="pager-link next-link" href="#/${esc(next.slug)}"><span class="pager-dir">Siguiente →</span><span>${esc(next.title)}</span></a>`
    : "";
  return `<nav class="pager" aria-label="Navegación entre páginas">${prevLink}${nextLink}</nav>`;
}

function setMenuOpen(open: boolean, restoreFocus = false): void {
  document.body.classList.toggle("open", open);
  menuBtn.setAttribute("aria-expanded", String(open));
  menuBtn.setAttribute("aria-label", open ? "Cerrar menú de navegación" : "Abrir menú de navegación");
  backdrop.hidden = !open;
  if (open) {
    filterInput.focus();
  } else if (restoreFocus) {
    menuBtn.focus();
  }
}

function render(moveFocus = false): void {
  const { slug, anchor } = parseHash(location.hash);
  const page = findPage(slug);
  activeSlug = page ? page.slug : "__not_found__";

  if (page) {
    content.innerHTML = page.html() + pagerHtml(page);
    document.body.classList.toggle("home", page.slug === "");
    document.title = page.slug ? `${page.title} · Documentación Clabe402` : "Documentación · Clabe402";
  } else {
    content.innerHTML = notFoundPage(location.hash.replace(/^#/, ""));
    document.body.classList.remove("home");
    document.title = "Ruta no encontrada · Documentación Clabe402";
  }

  sideNav.querySelectorAll<HTMLAnchorElement>("a").forEach((a) => {
    if (a.dataset.slug === activeSlug) {
      a.setAttribute("aria-current", "page");
    } else {
      a.removeAttribute("aria-current");
    }
  });

  const topTarget = page?.top ?? "";
  document.querySelectorAll<HTMLAnchorElement>(".top a").forEach((a) => {
    if (topTarget && a.dataset.top === topTarget) {
      a.setAttribute("aria-current", "page");
    } else {
      a.removeAttribute("aria-current");
    }
  });

  setMenuOpen(false);

  if (anchor) {
    const targetEl = document.getElementById(anchor);
    if (targetEl) {
      targetEl.scrollIntoView({ behavior: "auto", block: "start" });
      if (moveFocus) {
        targetEl.setAttribute("tabindex", "-1");
        targetEl.focus({ preventScroll: true });
      }
      return;
    }
  }

  window.scrollTo({ top: 0 });
  if (moveFocus) {
    const h1 = content.querySelector<HTMLElement>("h1");
    if (h1) {
      h1.setAttribute("tabindex", "-1");
      h1.focus({ preventScroll: true });
    } else {
      content.focus({ preventScroll: true });
    }
  }
}

function activateTab(tab: HTMLButtonElement, moveFocus = false): void {
  const box = tab.closest<HTMLElement>(".tabs");
  if (!box) return;
  const allTabs = [...box.querySelectorAll<HTMLButtonElement>("[role=tab]")];
  allTabs.forEach((t) => {
    const selected = t === tab;
    t.setAttribute("aria-selected", String(selected));
    t.setAttribute("tabindex", selected ? "0" : "-1");
  });
  box.querySelectorAll<HTMLElement>("[role=tabpanel]").forEach((p) => {
    p.hidden = p.dataset.panel !== tab.dataset.tab;
  });
  if (moveFocus) tab.focus();
}

function selectCodeElement(codeEl: HTMLElement): void {
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(codeEl);
  selection.removeAllRanges();
  selection.addRange(range);
}

async function copyCodeBlock(btn: HTMLButtonElement): Promise<void> {
  const figure = btn.closest("figure");
  const codeEl = figure?.querySelector<HTMLElement>("code");
  const hintEl = figure?.querySelector<HTMLElement>(".copy-hint");
  const text = codeEl?.textContent ?? "";
  if (!text) return;

  btn.classList.remove("is-ok", "is-err");
  if (hintEl) hintEl.textContent = "";

  let copied = false;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text);
      copied = true;
    }
  } catch {
    copied = false;
  }

  if (copied) {
    btn.textContent = "Copiado";
    btn.classList.add("is-ok");
    announce("Código copiado al portapapeles.");
    window.setTimeout(() => {
      btn.textContent = "Copiar";
      btn.classList.remove("is-ok");
    }, 1800);
    return;
  }

  if (codeEl) selectCodeElement(codeEl);
  btn.textContent = "Selecciona y copia";
  btn.classList.add("is-err");
  if (hintEl) {
    hintEl.textContent = "Permiso denegado: presiona Ctrl/Cmd+C";
  }
  announce("No se pudo copiar automáticamente. El bloque quedó seleccionado para copiarlo manualmente con Ctrl+C o Cmd+C.");
  window.setTimeout(() => {
    btn.textContent = "Copiar";
    btn.classList.remove("is-err");
    if (hintEl) hintEl.textContent = "";
  }, 4500);
}

content.addEventListener("click", (event) => {
  const target = event.target as HTMLElement;
  const tab = target.closest<HTMLButtonElement>("[role=tab]");
  if (tab) {
    activateTab(tab);
    return;
  }
  const copy = target.closest<HTMLButtonElement>(".copy");
  if (copy) {
    void copyCodeBlock(copy);
  }
});

content.addEventListener("keydown", (event) => {
  const target = event.target as HTMLElement;
  const tab = target.closest<HTMLButtonElement>("[role=tab]");
  if (!tab) return;
  const tablist = tab.closest<HTMLElement>("[role=tablist]");
  if (!tablist) return;
  const list = [...tablist.querySelectorAll<HTMLButtonElement>("[role=tab]")];
  const idx = list.indexOf(tab);
  if (idx === -1) return;

  let nextIdx = -1;
  if (event.key === "ArrowRight") nextIdx = (idx + 1) % list.length;
  else if (event.key === "ArrowLeft") nextIdx = (idx - 1 + list.length) % list.length;
  else if (event.key === "Home") nextIdx = 0;
  else if (event.key === "End") nextIdx = list.length - 1;

  if (nextIdx !== -1) {
    event.preventDefault();
    const targetTab = list[nextIdx];
    if (targetTab) activateTab(targetTab, true);
  }
});

filterInput.addEventListener("input", () => {
  renderSidebar(filterInput.value);
});

menuBtn.addEventListener("click", () => {
  const isOpen = document.body.classList.contains("open");
  setMenuOpen(!isOpen, isOpen);
});

backdrop.addEventListener("click", () => {
  setMenuOpen(false, true);
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && document.body.classList.contains("open")) {
    event.preventDefault();
    setMenuOpen(false, true);
  }
});

window.addEventListener("hashchange", () => render(true));

renderSidebar();
render(false);
