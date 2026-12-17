# Clabe402 · GPU de respaldo en OVHcloud (Public Cloud + vLLM)

Segundo proveedor para el mismo modelo que `infra/aws-gpu/` (Qwen3.6-35B-A3B FP8, vLLM v0.34, `qwen3_coder`, contexto 16k), por si AWS no tiene capacidad de g6e. **Todavía no está conectado al gateway**: cómo intercalar AWS y OVH se decide después.

```
Gateway ──HTTPS + Bearer──▶ Caddy :443 ──▶ vLLM :8000 (solo localhost) ──▶ L40S
                     https://<ip-con-guiones>.sslip.io/v1
```

| Pieza | Qué es |
|---|---|
| `gpu.sh` | Crea, prende (unshelve), apaga (shelve), cambia de modelo y da las variables del gateway. Usa el CLI `openstack`. |
| `user-data.sh` | Lo ejecuta la instancia al nacer: driver NVIDIA, Docker, vLLM, Caddy y el auto-shelve. Reinicia una vez. |
| `~/.config/refillmx/ovh-gpu/` (tu máquina, `chmod 700`) | `api-key` de vLLM, `vllm.conf` y la credencial de shelve. **No va a git.** |

## Costo (cuenta OVH "WS", en USD)

| Concepto | Precio | Cuándo cobra |
|---|---|---|
| `l40s-90` (1× L40S 48 GB, 15 vCPU, 90 GB RAM, 400 GB NVMe) | USD 1.80/h | prendida **o detenida** |
| Snapshot del shelve (~70 GB: sistema, imagen vLLM, pesos) | centavos al mes | mientras esté guardada |
| IPv4 pública de Ext-Net | incluida | — |

**En OVH una instancia detenida (`SHUTOFF`) se cobra igual que prendida.** Por eso `apagar` y el auto-apagado hacen *shelve*, no `shutdown`.

Crédito de prueba: USD 200 al crear el **primer** proyecto de Public Cloud, con método de pago registrado; dura **un mes** desde que se crea el proyecto (~110 h de `l40s-90`).

## Requisitos (una vez, en el panel)

1. Proyecto de Public Cloud creado (console.ca.ovhcloud.com → Public Cloud).
2. Cuota de GPU en la región elegida (Public Cloud → Quota and Regions). `./gpu.sh regiones` dice dónde existe `l40s-90`.
3. Un usuario de OpenStack (Public Cloud → Users & Roles) con roles **Compute Operator** y **Network Operator**, y su archivo **OpenStack RC** descargado para la región. La contraseña la guardas tú en tu gestor; no va a git ni al chat.
4. `pip install python-openstackclient` (o `brew install openstackclient`), `jq`, `curl`, `openssl`.

## Paso a paso

```bash
source ~/Downloads/openrc.sh           # pide la contraseña del usuario de OpenStack
./infra/ovh-gpu/gpu.sh regiones        # gratis: lista regiones con l40s-90
./infra/ovh-gpu/gpu.sh crear           # EMPIEZA A COBRAR ~USD 1.80/h
#   …esperar ~10-15 min a que termine el bootstrap y reinicie…
./infra/ovh-gpu/gpu.sh config-subir    # sube config y llave; vLLM baja los pesos (~35 GB)
./infra/ovh-gpu/gpu.sh estado          # salud 200 = listo
./infra/ovh-gpu/gpu.sh gateway         # variables para probar o para .env.production
./infra/ovh-gpu/gpu.sh apagar          # shelve: deja de cobrar la GPU
```

Prueba directa, igual que en AWS:

```bash
eval "$(./infra/ovh-gpu/gpu.sh gateway | sed 's/^/export /')"
curl -s "$UPSTREAM_LLM_BASE_URL/models" -H "Authorization: Bearer $UPSTREAM_LLM_API_KEY"
```

## Auto-shelve

Cada 5 min la instancia revisa el contador de vLLM; si no hubo peticiones en `IDLE_MINUTES` (30) hace shelve de sí misma con una **credencial de aplicación** de OpenStack que `config-subir` crea con reglas de acceso limitadas a `GET`/`POST` sobre esa sola instancia. Si OVH no acepta las reglas, el script crea la credencial sin ellas (avísalo y bórrala al terminar con `destruir`). Sin credencial, la instancia solo escribe en el log que sigue cobrando.

## Pendientes / diferencias con AWS

- La IP puede cambiar al sacar la instancia del shelve; Caddy saca el dominio de la IP actual, pero el gateway tendría que leer la URL nueva (`gpu.sh gateway`). Si molesta, la alternativa es una Floating IP (requiere red privada + gateway de OVH, cobra poco).
- Arranque en frío: sin S3/Run:ai todavía. Los pesos quedan en el disco y vuelven con el snapshot; medir cuánto tarda `unshelve` con ~70 GB. Si es lento, subir los pesos a Object Storage (compatible con S3) y usar `MODEL_S3_URI` + `AWS_ENDPOINT_URL` como en AWS.
- El driver se instala en el primer arranque (`nvidia:570-server`); si OVH ofrece una imagen con driver NVIDIA ya puesto, se puede pasar con `GPU_IMAGE`.
