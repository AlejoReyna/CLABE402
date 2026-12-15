# Tope de personas activas en la GPU

La GPU de Clabe402 (Cloud Run `clabe402-mini`, media RTX PRO 6000, Gemma 4 26B en vLLM) responde a un número
limitado de personas a la vez. El gateway puede poner un tope: cuando todos los lugares están ocupados, quien llega
nuevo recibe un aviso claro y no se le cobra nada. Hay lugares apartados para el jurado y para el dueño.

## Cómo funciona

- **Activa** es una cuenta que tiene una respuesta en curso, o cuya última respuesta terminó hace menos de
  `GPU_ACTIVE_USERS_IDLE_SECONDS` (300 s por omisión). Mientras está activa conserva su lugar entre mensajes:
  a nadie se le corta una conversación a la mitad.
- Del total (`GPU_ACTIVE_USERS_MAX`), `GPU_ACTIVE_USERS_JUDGE_SEATS` lugares son solo para el jurado (cuentas de
  vouchers de `PRIORITY_CAMPAIGNS`, p. ej. `jurado`) y `GPU_ACTIVE_USERS_OWNER_SEATS` solo para las cuentas de
  `GPU_OWNER_ACCOUNT_IDS`. Los demás son del público. Si el lugar del jurado (o el del dueño) ya está ocupado,
  esa persona toma uno público si hay libre.
- Quien no alcanza lugar recibe `429 gpu_full` con `Retry-After` y este texto: «Clabe402 está lleno: la GPU ya
  atiende a N personas a la vez, el máximo para que todos reciban respuestas rápidas. Se abre un lugar en cuanto
  alguien termina; intenta de nuevo en unos M minutos. Este intento no se cobró.» Aplica al chat, a
  `/v1/chat/completions`, `/v1/responses` y `/v1/messages` (Claude Code lo recibe como error de límite con
  `retry-after`).
- Una solicitud rechazada más adelante (sin saldo, GPU arrancando) devuelve en el acto el lugar que acababa de tomar.
- `/v1/gpu/status` agrega `seats: { active, total, public_free }` cuando el tope está prendido.
- Los conteos viven en el proceso del gateway (una sola instancia en Lightsail): un reinicio libera todos los lugares.

## Variables

| Variable | Por omisión | Qué hace |
|---|---|---|
| `GPU_ACTIVE_USERS_MAX` | `5` | Personas activas a la vez, lugares apartados incluidos (`0` = apagado). Debe dejar al menos uno público. |
| `GPU_ACTIVE_USERS_JUDGE_SEATS` | `1` | Lugares solo para el jurado. |
| `GPU_ACTIVE_USERS_OWNER_SEATS` | `1` | Lugares solo para `GPU_OWNER_ACCOUNT_IDS`. |
| `GPU_ACTIVE_USERS_IDLE_SECONDS` | `300` | Segundos sin actividad tras los que una cuenta deja de contar como activa. |
| `GPU_OWNER_ACCOUNT_IDS` | vacío | IDs (UUID) de tus cuentas, separados por coma. |
| `GPU_ACTIVE_USERS_MODELS` | vacío (todos) | IDs públicos de los modelos a los que aplica, p. ej. `gemma-4-26b`. |

Tu ID de cuenta: en la base, `SELECT id, handle FROM accounts WHERE email = '<tu correo>';`, o en
`GET /v1/admin/accounts?q=<tu handle>` con sesión de admin (campo `id`). En GitHub van como variables del
repositorio (Settings → Secrets and variables → Actions → Variables); `deploy-api.yml` y `deploy-lightsail.mjs`
ya las pasan al contenedor.

## Capacidad estimada (sin prueba de carga todavía)

- **Techo duro:** vLLM corre con `--max-num-seqs=16` y Cloud Run con `--concurrency 16 --max-instances 1`
  (`infra/gcp-gpu/gpu-gcp.sh`). A lo más **16 respuestas se generan a la vez**; la 17.ª espera turno.
- **Memoria:** vLLM usa el 92 % de ~48 GiB. En la prueba dual, Gemma cupo con 32,4 GiB, contexto de 65 536 y
  8 secuencias; sola tiene ~12 GiB más para la caché KV. Con chats cortos caben las 16; con agentes que cargan
  30 000–60 000 tokens de contexto, la caché KV puede llenarse antes de 16 y vLLM pausa respuestas. El número exacto
  lo imprime vLLM al arrancar: busca «Maximum concurrency for 65,536 tokens per request» en los registros:

  ```bash
  gcloud logging read 'resource.type="cloud_run_revision" AND resource.labels.service_name="clabe402-mini" AND textPayload:"Maximum concurrency"' --limit 3 --format 'value(textPayload)'
  ```

- **Personas:** quien usa el chat genera respuesta más o menos una cuarta parte del tiempo (el resto lee y escribe),
  así que 16 respuestas a la vez dan para ~40 personas en el chat. Un agente (Claude Code, Codex, OpenCode) genera
  casi todo el tiempo y a veces pide 2 o 3 cosas en paralelo: ~8 a 12 agentes.

**Valor elegido:** `GPU_ACTIVE_USERS_MAX=5` (3 público + 1 jurado + 1 dueño), el valor por omisión. Aun si las cinco
cuentas son agentes con 2 o 3 respuestas en paralelo, quedan dentro de las 16: margen amplio para contextos largos.
Si la prueba de carga muestra que aguanta más, súbelo con la variable.

Nota: `PUBLIC_GPU_MAX_INFLIGHT_PER_ACCOUNT` (respuestas en paralelo por cuenta) solo aplica hoy al modelo principal
(`UPSTREAM_LLM_BASE_URL`), no a Gemma en Cloud Run.

## Prueba de carga

`scripts/prueba-carga-gpu.mjs` habla directo con el vLLM (no cobra saldo), sube por escalones de respuestas
simultáneas (1, 2, 4, 8, 12, 16) y para en el primero que falla: TTFT p95 > 10 s, velocidad p50 < 15 tok/s o más
de 5 % de errores. Lee también `/metrics` de vLLM (caché KV, en espera, preempciones). Sin `CONFIRMAR=1` solo
imprime el plan.

**Opción A, sin tocar a nadie (recomendada si hay cuota de GPU):** una revisión etiquetada sin tráfico público.

```bash
./infra/gcp-gpu/gpu-gcp.sh contexto mini 65536 carga      # revisión "carga" sin tráfico público
URL="https://carga---$(gcloud run services describe clabe402-mini --region us-central1 --format 'value(status.url)' | sed 's#https://##')/v1"
BASE_URL="$URL" API_KEY="$(gcloud secrets versions access latest --secret clabe402-vllm-api-key)" \
  PERFIL=chat CONFIRMAR=1 SALIDA=carga-chat.json node scripts/prueba-carga-gpu.mjs
BASE_URL="$URL" API_KEY="..." PERFIL=agente CONFIRMAR=1 SALIDA=carga-agente.json node scripts/prueba-carga-gpu.mjs
```

Al terminar, borra la etiqueta para que la revisión se apague
(`gcloud run services update-traffic clabe402-mini --region us-central1 --remove-tags carga`).

**Opción B, contra producción:** la misma orden con la URL de producción, en una hora tranquila y corta
(`SEGUNDOS=30`, ~3 min por perfil). Mientras corre, quien use el chat verá respuestas más lentas.

Con el resultado: si el perfil `agente` aguanta S respuestas a la vez, usa `GPU_ACTIVE_USERS_MAX` ≈ S − 4 (deja
margen para ráfagas, el jurado y tú), y nunca más de 16 + 2 mientras `max-num-seqs` sea 16.
