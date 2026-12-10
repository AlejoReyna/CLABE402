"""
Terminal en puntos de la sección 2 de la portada (apps/ui/public/home.html) y su versión real.

Dibuja cada terminal en un mapa de bits sin antialias (1 píxel = 1 punto) y empaqueta cada punto
en Uint32: 12 bits X | 12 bits Y | 8 bits código (zCode*255), base64.
  zCode 0.65..1.00 = texto (brillo según estilo) · 0.30..0.55 = bordes/marco · 0.05..0.25 = relleno tenue
Además guarda el "layout" (spans, rectángulos, barra de título) en las mismas coordenadas de rejilla,
para que la terminal real en HTML quede encima de los puntos, letra por letra.

Terminales: codex (por defecto en la portada) y claude (?term=claude). Variantes desk (76 col) y small (42 col).
Uso:
  python3 terminal.py salida.json carpeta_previews            # solo genera
  python3 terminal.py salida.json carpeta_previews home.html  # y reemplaza `const TERMINALS = …` en home.html
"""
import base64, json, sys, os, re
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter

FD = "/usr/share/fonts/truetype/dejavu/"
REG = FD + "DejaVuSansMono.ttf"
BOLD = FD + "DejaVuSansMono-Bold.ttf"
ITAL = FD + "DejaVuSansMono-Oblique.ttf"

# estilo: (brillo del punto, fuente). El color real de cada estilo vive en el CSS de home.html (.tt-<estilo>).
ST = {
    "b": (1.00, BOLD), "n": (0.86, REG), "d": (0.42, REG), "h": (1.00, BOLD), "c": (0.55, REG),
    # mismos brillos que arriba (los puntos no cambian), distinto color en la terminal real
    "bl": (1.00, BOLD),   # ">_" azul de Codex
    "mb": (1.00, BOLD),   # modelo (beige)
    "tl": (0.42, REG),    # "~" verde azulado
    "r": (1.00, REG),     # error rojo (Claude Code)
    "y": (1.00, REG),     # "auto mode on" amarillo
    "yb": (1.00, BOLD),
    "i": (0.42, ITAL),    # gris en cursiva
    "w": (1.00, REG),     # texto normal claro
}

CODEX_DESK = {
    "cols": 76, "size": 12,
    "title": "alexis — alexis — codex --yolo — 163×40",
    "input": {"kind": "band", "placeholder": "Ask Codex to do anything"},
    "rows": [
        [("  ", "n"), (">_ ", "bl"), ("OpenAI Codex", "b"), (" (v0.175.0)", "d")],
        [("     ~", "d")],
        [("  permissions: ", "d"), ("YOLO mode", "b")],
        [],
        [("  To get started, describe a task or try one of these commands:", "d")],
        [],
        [("  /init", "n"), (" - create an AGENTS.md file with instructions for Codex", "d")],
        [("  /status", "n"), (" - show current session configuration", "d")],
        [("  /permissions", "n"), (" - choose what Codex is allowed to do", "d")],
        [("  /model", "n"), (" - choose what model and reasoning effort to use", "d")],
        [("  /review", "n"), (" - review any changes and find issues", "d")],
        [], [], [],
        {"right": [("⚠ weekly limit: only <1% left · resets at 8:39 PM on 11 Dec · /status ", "h")]},
        "INPUT",
        [("  GPT-6.2-Sol high", "mb"), (" · ", "d"), ("~", "tl")],
        {"left": [("  ← for agents · ", "d"), ("?", "b"), (" for shortcuts", "d")],
         "right": [("⚠ 3 warnings · ", "d"), ("f2", "b"), (" to view ", "d")]},
    ],
}
CODEX_SMALL = {
    "cols": 42, "size": 12,
    "title": "alexis — codex --yolo — 163×40",
    "input": {"kind": "band", "placeholder": "Ask Codex to do anything"},
    "rows": [
        [(" ", "n"), (">_ ", "bl"), ("OpenAI Codex", "b"), (" (v0.175.0)", "d")],
        [("    ~", "d")],
        [(" permissions: ", "d"), ("YOLO mode", "b")],
        [],
        [(" To get started, describe a task or try", "d")],
        [(" one of these commands:", "d")],
        [],
        [(" /init", "n"), (" - create an AGENTS.md file", "d")],
        [("   with instructions for Codex", "d")],
        [(" /status", "n"), (" - show current session", "d")],
        [("   configuration", "d")],
        [(" /permissions", "n"), (" - choose what Codex is", "d")],
        [("   allowed to do", "d")],
        [(" /model", "n"), (" - choose what model and", "d")],
        [("   reasoning effort to use", "d")],
        [(" /review", "n"), (" - review any changes and", "d")],
        [("   find issues", "d")],
        [], [],
        {"right": [("⚠ weekly limit: only <1% left ", "h")]},
        {"right": [("resets at 8:39 PM on 11 Dec · /status ", "h")]},
        "INPUT",
        [(" GPT-6.2-Sol high", "mb"), (" · ", "d"), ("~", "tl")],
        [(" ← for agents · ", "d"), ("?", "b"), (" for shortcuts", "d")],
        {"right": [("⚠ 3 warnings · ", "d"), ("f2", "b"), (" to view ", "d")]},
    ],
}

# Claude Code: la mascota ocupa 3 renglones a la izquierda (columna 1) y el texto empieza en la columna 12.
CLAUDE_DESK = {
    "cols": 76, "size": 12,
    "title": "alexis — ◐ Claude Code — claude — 76×24",
    "input": {"kind": "lines", "placeholder": ""},
    "rows": [
        {"mascot": 1, "spans": [(" " * 12, "n"), ("Claude Code", "b"), (" v2.1.341", "d")]},
        [(" " * 12, "n"), ("Opus 5.5 with medium effort · Claude Pro", "d")],
        [(" " * 12, "n"), ("/Users/alexis", "d")],
        [],
        {"bar": 1, "spans": [("  Using Opus 5.5 (from .claude/settings.json) · /model", "d")]},
        [],
        {"band": 1, "spans": [(" ❯ ", "d"), ("Resuelve P=/NP", "w")]},
        [("    └  ", "d"), ("You've hit your weekly limit · resets 3pm", "r")],
        [],
        [(" :: ", "d"), ("Usage limit reached · set to continue automatically at 3pm", "i")],
        [], [], [],
        "INPUT",
        [("   ⚠ ", "d"), ("Usage limit reached · limit resets 3pm", "w")],
        [("   Continuing automatically at 3pm · esc to cancel", "w"), (" · /usage-credits", "d")],
        [(" ▶▶ ", "yb"), ("auto mode on", "y"), (" (shift+tab to cycle) · esc to interrupt", "d")],
    ],
}
CLAUDE_SMALL = {
    "cols": 42, "size": 12,
    "title": "alexis — ◐ Claude Code — 42×30",
    "input": {"kind": "lines", "placeholder": ""},
    "rows": [
        {"mascot": 1, "spans": [(" " * 12, "n"), ("Claude Code", "b"), (" v2.1.341", "d")]},
        [(" " * 12, "n"), ("Opus 5.5 · Claude Pro", "d")],
        [(" " * 12, "n"), ("/Users/alexis", "d")],
        [],
        {"bar": 1, "spans": [("  Using Opus 5.5 · /model", "d")]},
        [],
        {"band": 1, "spans": [(" ❯ ", "d"), ("Resuelve P=/NP", "w")]},
        [("    └  ", "d"), ("You've hit your weekly limit", "r")],
        [("       ", "d"), ("· resets 3pm", "r")],
        [],
        [(" :: ", "d"), ("Usage limit reached · set to", "i")],
        [("    ", "d"), ("continue automatically at 3pm", "i")],
        [], [], [],
        "INPUT",
        [("   ⚠ ", "d"), ("Usage limit reached", "w")],
        [("   limit resets 3pm · esc to cancel", "w")],
        [(" ▶▶ ", "yb"), ("auto mode on", "y"), (" (shift+tab)", "d")],
    ],
}

# Mascota de Claude Code en unidades de celda (col, renglón), medida de la captura de referencia.
MASCOT = {
    "body": [(0.58, 0.00, 7.55, 1.96)],
    "nub": [(0.08, 0.50, 0.58, 0.94), (7.55, 0.50, 8.10, 0.94)],
    "eye": [(2.07, 0.56, 2.57, 0.94), (5.48, 0.56, 6.02, 0.94)],
    "leg": [(0.58, 2.16, 1.08, 2.56), (1.58, 2.16, 2.07, 2.56), (6.06, 2.16, 6.56, 2.56), (7.05, 2.16, 7.55, 2.56)],
}


def build(spec):
    size = spec["size"]
    fr = ImageFont.truetype(REG, size)
    fb = ImageFont.truetype(BOLD, size)
    fi = ImageFont.truetype(ITAL, size)
    FONTS = {REG: fr, BOLD: fb, ITAL: fi}
    cw = fr.getlength("M")              # avance monoespaciado
    lh = size + 6                        # alto de línea
    pad = 3                              # margen dentro del marco
    cols = spec["cols"]
    W = int(round(cols * cw)) + pad * 2 + 8
    title_h = lh + 8
    nrows = len(spec["rows"])
    input_h = lh + 14
    H = title_h + 10 + (nrows - 1) * lh + input_h + 10
    text = Image.new("L", (W, H), 0)     # brillo de texto
    edge = Image.new("L", (W, H), 0)     # marcos
    fill = Image.new("L", (W, H), 0)     # superficies (relleno tenue)
    masc = Image.new("L", (W, H), 0)     # mascota (rejilla en damero para que se lea como bloque)
    dt, de, df = ImageDraw.Draw(text), ImageDraw.Draw(edge), ImageDraw.Draw(fill)
    dm = ImageDraw.Draw(masc)
    for d in (dt, de, df):
        d.fontmode = "1"

    lay = {"W": W, "H": H, "cw": round(cw, 4), "size": size, "lh": lh, "titleH": title_h, "r": 9,
           "spans": [], "rects": [], "lights": []}

    def put(x, y, spans):
        for s, st in spans:
            w, font = ST[st]
            if s.strip():
                dt.text((x, y), s, font=FONTS[font], fill=int(w * 255))
                lay["spans"].append([round(x, 2), round(y, 2), s, st])
            x += cw * len(s)
        return x

    # Ventana: marco redondeado + barra de título
    r = 9
    de.rounded_rectangle((0, 0, W - 1, H - 1), radius=r, outline=255, width=1)
    de.line((1, title_h, W - 2, title_h), fill=150, width=1)
    for i in range(3):
        cx, cy = 12 + i * 13, title_h // 2
        de.ellipse((cx - 4, cy - 4, cx + 4, cy + 4), fill=235)
        lay["lights"].append([cx, cy, 4])
    tw = fr.getlength(spec["title"])
    tx = max(52, (W - tw) / 2)
    ty = (title_h - size) / 2 - 1
    dt.text((tx, ty), spec["title"], font=fb, fill=int(.62 * 255))
    lay["title"] = [round(tx, 2), round(ty, 2), spec["title"]]

    y = title_h + 8
    x0 = pad + 4
    inp = spec.get("input", {"kind": "band", "placeholder": ""})
    for row in spec["rows"]:
        if row == "INPUT":
            by0, by1 = y + 2, y + input_h - 4
            ty = by0 + (by1 - by0 - size) / 2 - 1
            cx = x0 + cw * 2
            if inp["kind"] == "band":
                df.rectangle((2, by0, W - 3, by1), fill=255)
                de.line((2, by0, W - 3, by0), fill=120)
                de.line((2, by1, W - 3, by1), fill=120)
                lay["rects"].append([1, by0, W - 2, by1 - by0 + 1, "band"])
                dt.text((x0, ty), "›", font=fb, fill=255)
                lay["spans"].append([x0, round(ty, 2), "›", "b"])
            else:
                de.line((2, by0, W - 3, by0), fill=150)
                de.line((2, by1, W - 3, by1), fill=150)
                lay["rects"].append([2, by0, W - 4, 1, "sep"])
                lay["rects"].append([2, by1, W - 4, 1, "sep"])
                dt.text((x0, ty), "❯", font=fr, fill=int(.86 * 255))
                lay["spans"].append([x0, round(ty, 2), "❯", "n"])
            # cursor de bloque
            dt.rectangle((int(cx), int(ty) + 2, int(cx + cw) - 1, int(ty) + size + 1), fill=200)
            lay["cursor"] = [int(cx), int(ty) + 2, int(cw), size]
            if inp["placeholder"]:
                put(cx + cw, ty, [(inp["placeholder"][1:], "c")])
                dt.text((cx, ty), inp["placeholder"][0], font=fr, fill=0)
                lay["spans"].append([round(cx, 2), round(ty, 2), inp["placeholder"][0], "cur"])
            lay["input"] = [round(cx, 2), round(ty, 2), inp["placeholder"]]
            y += input_h
            continue
        if isinstance(row, dict):
            if row.get("mascot"):
                # proporción de la captura: un renglón de la mascota mide 2.08 columnas; centrada en 3 renglones
                mv = cw * 2.08
                my = y + (3 * lh - 2.56 * mv) / 2 - 2
                for kind, boxes in MASCOT.items():
                    for (u0, v0, u1, v1) in boxes:
                        rx0, ry0 = x0 + u0 * cw, my + v0 * mv
                        rx1, ry1 = x0 + u1 * cw, my + v1 * mv
                        if kind != "eye":
                            dm.rectangle((int(rx0), int(ry0), int(rx1) - 1, int(ry1) - 1), fill=255)
                        lay["rects"].append([round(rx0, 2), round(ry0, 2), round(rx1 - rx0, 2), round(ry1 - ry0, 2), "m-" + kind])
                for (u0, v0, u1, v1) in MASCOT["eye"]:
                    dm.rectangle((int(x0 + u0 * cw), int(my + v0 * mv), int(x0 + u1 * cw) - 1, int(my + v1 * mv) - 1), fill=0)
            if row.get("bar"):
                de.line((x0 + 1, y + 1, x0 + 1, y + size + 1), fill=200)
                lay["rects"].append([x0, y + 1, 2, size + 1, "bar"])
            if row.get("band"):
                df.rectangle((2, y - 3, W - 3, y + lh - 3), fill=255)
                lay["rects"].append([1, y - 3, W - 2, lh, "band"])
            if "spans" in row:
                put(x0, y, row["spans"])
            if "left" in row:
                put(x0, y, row["left"])
            if "right" in row:
                n = sum(len(s) for s, _ in row["right"])
                put(W - pad - 4 - n * cw, y, row["right"])
        else:
            put(x0, y, row)
        y += lh

    T = np.asarray(text, dtype=np.float32) / 255
    E = np.asarray(edge, dtype=np.float32) / 255
    F = np.asarray(fill, dtype=np.float32) / 255
    yy, xx = np.mgrid[0:H, 0:W]
    T = np.maximum(T, ((np.asarray(masc) > 0) & ((xx + yy) % 2 == 0)) * np.float32(.85))
    halo = np.asarray(text.point(lambda v: 255 if v else 0).filter(ImageFilter.MaxFilter(5))) > 0
    win_fill = np.zeros((H, W), bool)
    box_fill = (F > 0) & (xx % 3 == 1) & (yy % 3 == 1)
    pts = []
    for (cond, kind) in ((T > 0, "t"), ((E > 0) & (T == 0), "e"), ((win_fill | box_fill) & ~halo & (E == 0) & (T == 0), "f")):
        ys, xs = np.nonzero(cond)
        for x, y_ in zip(xs, ys):
            if kind == "t":
                z = .65 + .35 * T[y_, x]
            elif kind == "e":
                z = .30 + .25 * E[y_, x]
            else:
                z = .05 + .20 * (.95 if box_fill[y_, x] else .45)
            pts.append((x, y_, z))
    pts = np.array(pts, dtype=np.float32)
    px = (pts[:, 0] + .5) / W
    py = 1 - (pts[:, 1] + .5) / H
    xi = np.round(px * 4095).astype(np.uint32)
    yi = np.round(py * 4095).astype(np.uint32)
    zi = np.round(pts[:, 2] * 255).astype(np.uint32)
    packed = xi | (yi << 12) | (zi << 24)
    return {"aspect": round(W / H, 6), "gridW": W, "gridH": H, "count": int(len(pts)),
            "data": base64.b64encode(packed.tobytes()).decode("ascii"), "layout": lay}, pts, (W, H)


def preview(pts, WH, path, s=3):
    W, H = WH
    im = Image.new("RGB", (W * s, H * s), (0, 0, 0))
    d = ImageDraw.Draw(im)
    for x, y, z in pts:
        if z >= .6: a = .44 + .56 * (z - .65) / .35
        elif z >= .28: a = .45 + .4 * (z - .30) / .25
        else: a = .2 + .5 * (z - .05) / .2
        c = tuple(int(v * a) for v in (226, 181, 74))
        cx, cy, rr = x * s + s / 2, y * s + s / 2, s * .42
        d.ellipse((cx - rr, cy - rr, cx + rr, cy + rr), fill=c)
    im.save(path)


if __name__ == "__main__":
    out, prev = sys.argv[1], sys.argv[2]
    os.makedirs(prev, exist_ok=True)
    res = {}
    for term, specs in (("codex", (CODEX_DESK, CODEX_SMALL)), ("claude", (CLAUDE_DESK, CLAUDE_SMALL))):
        res[term] = {}
        for name, spec in zip(("desk", "small"), specs):
            d, pts, WH = build(spec)
            res[term][name] = d
            preview(pts, WH, os.path.join(prev, f"{term}-{name}.png"))
            print(term, name, WH, d["count"], file=sys.stderr)
    blob = json.dumps(res, separators=(",", ":"), ensure_ascii=False)
    open(out, "w").write(blob)
    if len(sys.argv) > 3:
        html = sys.argv[3]
        src = open(html, encoding="utf-8").read()
        line = "const TERMINALS = " + blob + ";"
        src, n = re.subn(r"^const TERMINALS? = .*;$", lambda m: line, src, count=1, flags=re.M)
        assert n == 1, "no encontré `const TERMINAL(S) = …;` en " + html
        open(html, "w", encoding="utf-8").write(src)
        print("actualizado", html, file=sys.stderr)
