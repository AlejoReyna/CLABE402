#!/usr/bin/env python3
"""
RefillMX · Arranque en frío de la GPU (EC2 g6e.xlarge + vLLM + Qwen3.6-35B-A3B-FP8)
como programa lineal entero mixto (MILP). Mismo estilo que lp_modelos_gpu.py.

    pip install numpy scipy        # usa scipy.optimize.milp (HiGHS)
    python3 milp_arranque_frio.py

Dos problemas:
  P1  min T                         (segundos desde "el gateway pide prender" hasta el primer token)
      s.a. calidad, velocidad de generación, presupuesto de almacenamiento.
  P2  min  costo + Σ_b p_b · (minutos que espera la gente en la franja b)
      s.a. costo ≤ B (créditos AWS), y la configuración de P1 como variables.
      El producto (n.º de arranques en frío) × T se linealiza con big-M.

Todos los números con (medido) salen de la prueba del 8 dic 2026 en la g6e; (fuente) están
citados en arranque-frio.md; (estimado) hay que reemplazarlos con medir_arranque.sh.
"""
import math
import numpy as np
from scipy.optimize import milp, LinearConstraint, Bounds

# ----------------------------------------------------------------------------- parámetros
RATE = 1.861           # USD/h g6e.xlarge on-demand us-east-2 (fuente)
TOK_S_BASE = 120       # tok/s con 1 petición, CUDA graphs (medido)
DIAS = 10              # horizonte 10–19 dic (para prorratear costos mensuales)

T_BOOT = 45            # s StartInstances → running → kernel/systemd/docker (estimado; no hay hibernación en G)
T_SALUD = 5            # s Caddy con certificado ya en disco + sondeo del gateway (estimado)
IMG_MB = 4000          # MB que lee el contenedor de vLLM del EBS al arrancar (estimado)

# Nivel de throughput gp3 (MB/s) → USD extra en el horizonte. gp3 base 125 MB/s gratis;
# cada MB/s extra 0.040 USD/mes (fuente, us-east; verificar Ohio). 625 = tope de ráfaga
# EBS de la g6e.xlarge (5 Gbps, fuente); la base de la instancia es 1 Gbps = 125 MB/s.
THR = {125: 0.0, 250: 125*0.040*DIAS/30, 500: 375*0.040*DIAS/30, 625: 500*0.040*DIAS/30}

# Formato de pesos: tamaño (MB) y calidad relativa
PESOS = {"FP8": (35000, 1.00),          # Qwen3.6-35B-A3B-FP8 (medido ~35 GB)
         "INT4": (20000, 0.95)}         # AWQ/GPTQ 4 bits, si existe (estimado)

# Fuente de pesos → función (tamaño_MB, thr_EBS) → segundos, y costo fijo USD en el horizonte
NVME_A_GPU = 1500      # MB/s NVMe local → GPU (estimado)
FUENTES = {
    # actual: bajar de Hugging Face al NVMe local (se borra al apagar) y cargar
    "HF→NVMe (actual)":        (lambda mb, thr: mb/146 + mb/NVME_A_GPU, 0.0),      # 146 MB/s (medido: 35 GB en ~4 min)
    "HF rápido→NVMe":          (lambda mb, thr: mb/400 + mb/NVME_A_GPU, 0.0),      # hf_transfer/xet ~400 MB/s (estimado)
    # pesos guardados en el EBS: cargador safetensors de un hilo rinde ~312 MB/s máx (fuente NVIDIA)
    "EBS + safetensors":       (lambda mb, thr: mb/min(thr, 312), 0.0),
    # mismo EBS con Run:ai Model Streamer (16 hilos, ~1050 MB/s máx en gp3, fuente NVIDIA)
    "EBS + runai streamer":    (lambda mb, thr: mb/min(thr, 1050), 0.0),
    # S3 misma región → NVMe con s5cmd (~1500 MB/s, red 20 Gbps ráfaga) y cargar
    "S3→NVMe (s5cmd)":         (lambda mb, thr: mb/1500 + mb/NVME_A_GPU, 0.0),
    # S3 directo a la GPU con Run:ai Model Streamer (~2000 MB/s + 5 s, escalado de fuente NVIDIA)
    "S3 + runai streamer":     (lambda mb, thr: mb/2000 + 5, 0.0),
}
S3_USD = lambda mb: mb/1000 * 0.023 * DIAS/30     # USD por guardar los pesos en S3 en el horizonte

# Arranque del motor vLLM (torch.compile con caché ya en EBS + captura de CUDA graphs + KV)
MOTOR = {   # nombre: (segundos, factor de velocidad de generación)
    "por defecto (~35 grafos)":       (120, 1.00),   # medido ~3.5 min reiniciando con pesos en NVMe, menos carga/contenedor
    "grafos recortados [1..64]":      (60, 0.97),    # estimado; Foundry/RunPod: la captura domina en MoE
    "--enforce-eager":                (25, 0.55),    # estimado; sin CUDA graphs
}

# Franjas del calendario (hora CDMX): horas, llegadas de sesiones nuevas por hora (λ),
# penalización p = USD por minuto que espera una persona, días (prendidas programadas),
# y si se permite respaldo por API (DeepSeek) mientras prende. Ajusta a tu calendario real.
FRANJAS = [
    # nombre                         H    λ     p     días respaldo_ok
    ("Ensayo + entrega 11–12 dic",   10,  3.00, 0.50, 2,   True),
    ("Vouchers día 10–14 (9–23 h)",  70,  0.30, 0.30, 5,   False),   # vouchers solo GPU propia
    ("Noches 10–14 (23–9 h)",        50,  0.02, 0.10, 5,   False),
    ("Grabación del video",           4,  6.00, 1.00, 1,   True),
    ("Jurado día 15–19 (9–21 h)",    60,  0.50, 5.00, 5,   True),
    ("Jurado noche 15–19 (21–9 h)",  60,  0.05, 2.00, 5,   True),
]
TAUS = [10, 20, 30, 60]        # minutos de inactividad antes de auto-apagar (IDLE_MINUTES)
T_RESPALDO = 3                 # s hasta el primer token por API mientras prende la GPU (estimado)
USD_RESPALDO = 0.02            # USD de tokens API por arranque en frío cubierto (estimado)
RAFAGA_EBS_S = 1800            # s/día de ráfaga EBS de la instancia (30 min cada 24 h, fuente)
RAFAGA_POR_ARRANQUE = 90       # s de ráfaga que gasta un arranque (cota)
M = 3600                       # big-M en segundos (T nunca pasa de 1 h)


# ----------------------------------------------------------------------------- constructor
class Modelo:
    def __init__(s): s.nom, s.lb, s.ub, s.ent, s.A, s.lo, s.hi = [], [], [], [], [], [], []
    def var(s, nombre, lb=0, ub=1, entera=True):
        s.nom.append(nombre); s.lb.append(lb); s.ub.append(ub); s.ent.append(1 if entera else 0)
        return len(s.nom) - 1
    def con(s, coef, lo=-np.inf, hi=np.inf):
        s.A.append(coef); s.lo.append(lo); s.hi.append(hi)
    def resolver(s, obj):
        n = len(s.nom); A = np.zeros((len(s.A), n))
        for i, row in enumerate(s.A):
            for j, a in row.items(): A[i, j] += a
        c = np.zeros(n)
        for j, a in obj.items(): c[j] += a
        r = milp(c, constraints=LinearConstraint(A, s.lo, s.hi), integrality=s.ent,
                 bounds=Bounds(s.lb, s.ub), options={"time_limit": 60})
        return r


def configuracion(m, q_min, tok_min, presupuesto_alm):
    """Variables y restricciones de la configuración. Devuelve índices y la expresión de T."""
    y = {k: m.var(f"thr{k}") for k in THR}                                # un nivel de throughput
    z = {(q, f, k): m.var(f"z[{q},{f},{k}]") for q in PESOS for f in FUENTES for k in THR}
    e = {j: m.var(f"motor[{j}]") for j in MOTOR}
    T = m.var("T", 0, M, entera=False)
    m.con({**{i: 1 for i in z.values()}}, 1, 1)                           # Σ z = 1
    for k in THR:                                                         # Σ_{q,f} z_{q,f,k} = y_k
        m.con({**{z[q, f, k]: 1 for q in PESOS for f in FUENTES}, y[k]: -1}, 0, 0)
    m.con({i: 1 for i in e.values()}, 1, 1)                               # Σ e = 1
    # T = T_boot + T_salud + Σ z·(contenedor(k) + carga(q,f,k)) + Σ e·motor(j)
    row = {T: 1}
    for (q, f, k), i in z.items():
        row[i] = -(IMG_MB / k + FUENTES[f][0](PESOS[q][0], k))
    for j, i in e.items(): row[i] = -MOTOR[j][0]
    m.con(row, T_BOOT + T_SALUD, T_BOOT + T_SALUD)
    # calidad ≥ q_min ; velocidad ≥ tok_min
    m.con({i: PESOS[q][1] for (q, f, k), i in z.items()}, q_min)
    m.con({i: TOK_S_BASE * MOTOR[j][1] for j, i in e.items()}, tok_min)
    # costo de almacenamiento (throughput gp3 extra + S3)
    alm = {y[k]: THR[k] for k in THR}
    for (q, f, k), i in z.items():
        if f.startswith("S3"): alm[i] = alm.get(i, 0) + S3_USD(PESOS[q][0])
    m.con(alm, hi=presupuesto_alm)
    return y, z, e, T, alm


def leer(r, m, y, z, e, T):
    x = r.x
    k = max(y, key=lambda k: x[y[k]]); j = max(e, key=lambda j: x[e[j]])
    q, f, _ = max(z, key=lambda t: x[z[t]])
    return dict(thr=k, pesos=q, fuente=f, motor=j, T=x[T])


def desglose(c):
    mb = PESOS[c["pesos"]][0]
    return {"EC2 prende + SO": T_BOOT, "contenedor vLLM (EBS)": IMG_MB / c["thr"],
            "pesos → GPU": FUENTES[c["fuente"]][0](mb, c["thr"]),
            "motor vLLM": MOTOR[c["motor"]][0], "HTTPS + sondeo": T_SALUD}


# ----------------------------------------------------------------------------- P1
def P1(q_min=1.0, tok_min=100, presupuesto_alm=10.0, titulo=""):
    m = Modelo()
    y, z, e, T, alm = configuracion(m, q_min, tok_min, presupuesto_alm)
    obj = {T: 1.0}
    for i, a in alm.items(): obj[i] = obj.get(i, 0) + 1e-3 * a   # desempate: lo más barato
    r = m.resolver(obj)
    if r.status != 0: print(f"\n{titulo}: infactible"); return None
    c = leer(r, m, y, z, e, T)
    usd = sum(a * r.x[i] for i, a in alm.items())
    print(f"\n{titulo}\n  T* = {c['T']:.0f} s ({c['T']/60:.1f} min) | gp3 {c['thr']} MB/s | {c['pesos']} | "
          f"{c['fuente']} | motor {c['motor']} | almacenamiento USD {usd:.2f}")
    for k, v in desglose(c).items(): print(f"    {k:24} {v:6.0f} s")
    return c


def actual():
    c = dict(thr=125, pesos="FP8", fuente="HF→NVMe (actual)", motor="por defecto (~35 grafos)")
    c["T"] = sum(desglose(c).values())
    print(f"\nConfiguración actual (calibrada con la prueba del 8 dic): T = {c['T']:.0f} s ({c['T']/60:.1f} min)")
    for k, v in desglose(c).items(): print(f"    {k:24} {v:6.0f} s")
    return c


# ----------------------------------------------------------------------------- P2
def P2(B, respaldo_global=True, q_min=1.0, tok_min=100, fijar=None, verbose=True):
    m = Modelo()
    y, z, e, T, alm = configuracion(m, q_min, tok_min, presupuesto_alm=B)
    if fijar:  # fija una configuración (p. ej. la actual) para comparar
        for (q, f, k), i in z.items():
            if (q, f, k) != (fijar["pesos"], fijar["fuente"], fijar["thr"]): m.ub[i] = 0
        for j, i in e.items():
            if j != fijar["motor"]: m.ub[i] = 0
    costo = dict(alm); pen = {}; frio = {}
    rafaga = m.var("usa_rafaga_EBS")
    m.con({**{y[k]: 1 for k in THR if k > 125}, rafaga: -1}, 0, 0)
    X = {}
    for b, (nom, H, lam, p, dias, resp_ok) in enumerate(FRANJAS):
        ops = [("tibia", None, False)] + [("demanda", t, False) for t in TAUS]
        if respaldo_global and resp_ok: ops += [("demanda", t, True) for t in TAUS]
        xs = {}
        for o in ops:
            xi = m.var(f"x[{nom},{o}]"); u = m.var(f"u[{nom},{o}]", 0, M, entera=False)
            m.con({u: 1, T: -1, xi: -M}, lo=-M)             # u ≥ T − M(1−x)  ⇒ u = T·x en el óptimo
            xs[o] = xi
            if o[0] == "tibia":
                arr = dias                                   # una prendida programada por día
                costo[xi] = costo.get(xi, 0) + RATE * H
                costo[u] = costo.get(u, 0) + RATE * arr / 3600
            else:
                tau = o[1] / 60
                arr = H * lam * math.exp(-lam * tau)          # arranques en frío esperados (Poisson)
                on_h = H * (1 - math.exp(-lam * tau))         # horas prendida por cola de inactividad
                costo[xi] = costo.get(xi, 0) + RATE * on_h + (USD_RESPALDO * arr if o[2] else 0)
                costo[u] = costo.get(u, 0) + RATE * arr / 3600
                if o[2]: pen[xi] = pen.get(xi, 0) + p * arr * T_RESPALDO / 60
                else:    pen[u] = pen.get(u, 0) + p * arr / 60
                frio[xi] = arr
        m.con({i: 1 for i in xs.values()}, 1, 1)
        X[nom] = xs
    m.con(costo, hi=B)
    # ráfaga EBS: arranques/día × 90 s ≤ 1800 s si se paga throughput gp3 > 125
    lim = RAFAGA_EBS_S / RAFAGA_POR_ARRANQUE * DIAS
    m.con({**{i: a for i, a in frio.items()}, rafaga: M}, hi=lim + M)
    obj = {}
    for d in (costo, pen):
        for i, a in d.items(): obj[i] = obj.get(i, 0) + a
    r = m.resolver(obj)
    if r.status != 0:
        if verbose: print(f"B={B}: infactible")
        return None
    c = leer(r, m, y, z, e, T)
    usd = sum(a * r.x[i] for i, a in costo.items())
    espera = sum(a * r.x[i] for i, a in pen.items())
    if verbose:
        print(f"\nB = USD {B:>5} | respaldo API {'sí' if respaldo_global else 'no'} | T = {c['T']:.0f} s | "
              f"costo USD {usd:6.2f} | penalización USD {espera:6.2f}")
        print(f"  config: gp3 {c['thr']} MB/s · {c['pesos']} · {c['fuente']} · motor {c['motor']}")
        for nom, xs in X.items():
            o = max(xs, key=lambda o: r.x[xs[o]])
            txt = "TIBIA todo el bloque" if o[0] == "tibia" else \
                f"bajo demanda, apaga tras {o[1]} min" + (" + respaldo API" if o[2] else "")
            print(f"    {nom:30} {txt}")
    return dict(c=c, costo=usd, pen=espera)


if __name__ == "__main__":
    print("=" * 78 + "\nP1 · minimizar el tiempo de arranque en frío T\n" + "=" * 78)
    a = actual()
    P1(titulo="P1 base: FP8, ≥100 tok/s, ≤ USD 10 extra de almacenamiento")
    P1(presupuesto_alm=0.5, titulo="P1 sin gastar en throughput gp3 (≤ USD 0.50)")
    P1(tok_min=0, titulo="P1 si aceptas --enforce-eager (generación ~45% más lenta)")
    P1(q_min=0.9, tok_min=0, titulo="P1 cota inferior: INT4 + eager (pierde calidad)")

    print("\n" + "=" * 78 + "\nP2 · calendario 10–19 dic: horas tibias + auto-apagado + config\n" + "=" * 78)
    for B in (40, 80, 120, 160):
        P2(B, respaldo_global=False)
    for B in (40, 80, 120):
        P2(B, respaldo_global=True)
    print("\nComparación con la config actual fija (T≈7.8 min), sin respaldo:")
    for B in (80, 120):
        P2(B, respaldo_global=False, fijar=a)

    print("\nCurva costo ↔ espera (sin respaldo API, config óptima):")
    print("   B USD | costo | penalización | T s")
    for B in (25, 30, 40, 60, 80, 100, 120, 140, 160, 200):
        s = P2(B, respaldo_global=False, verbose=False)
        print(f"  {B:6} | " + ("infactible" if s is None else f"{s['costo']:5.1f} | {s['pen']:12.1f} | {s['c']['T']:.0f}"))
