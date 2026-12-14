# Clabe402 · Guardia del 15 al 19 de diciembre de 2026

Hora de Monterrey (UTC−6). Revisión de solo lectura del 13 de diciembre. Ningún recurso quedó programado. La ventana del usuario empieza el 15 a las 23:00. Asumo que se cubre todo el día 19. Congelar el código antes de las 23:00 del 15.

## Decisión

Mantener solo Mini disponible para el jurado. El chat público en https://www.clabe402.xyz/chat/ ya anuncia solo gemma-4-26b. Lightsail sirve la aplicación aunque las EC2 estén detenidas. El modelo de Google necesita varios minutos para cargar los pesos. El 12 de diciembre, Cloud Logging registró 17:45:50 → 17:54:01 y 21:26:34 → 21:34:34 UTC del arranque al éxito de /health. Un POST duró 484 s. La latencia de la petición completa no mide el primer token. El límite de Gemma es 600 s, el de Qwen 180 s.

| Política de mínimo de Cloud Run | Horas con mínimo 1 | Estimación USD | Si se cobrase GPU entera con la misma CPU y RAM |
| --- | ---: | ---: | ---: |
| full · 15 22:00 a 20 00:00 | 98 | 156.15 | 220.58 |
| day · 15 22:00 a 16 02:00 y 06:00 a medianoche del 16 al 19 | 76 | 121.10 | 171.06 |

Recomiendo full si el saldo confirmado cubre la reserva. El ahorro estimado de day es USD 35.05 a cambio de cuatro madrugadas con posibles esperas de ocho minutos. Las ventanas son configuraciones de mínimo, no reservas de capacidad. Un reinicio aún puede enfriar Mini. El mínimo cero permite servir peticiones y seguir cobrando durante la inactividad previa al apagado.

[Precios de Google](https://cloud.google.com/run/pricing), us-central1 sin redundancia zonal. Calculo 3600 × (10 × 0.000018 + 40 × 0.000002 + 0.5 × 0.00036522) = USD 1.593396/h. La prorrata del acelerador es una hipótesis hasta ver el SKU real. [GPU fraccionaria](https://cloud.google.com/run/docs/configuring/services/gpu) en preview. No incluyo egreso, almacenamiento, impuestos, solapamientos ni tráfico fuera del mínimo. Validar saldo y vencimiento de créditos en Billing. Reservar USD 190 a la tarifa prevista o 230 si sigue sin confirmarse. No sumar los dos escenarios.

Tope operativo previsto para full de 120 minutos el 15 y 1440 diarios del 16 al 19, una sola réplica. Para day, 120, 1200 y luego 1080 por día. No hay corte duro de minutos implementado. La revisión actual tiene máximo 1 pero el servicio permite 3. No dividir tráfico entre revisiones. Revisar gasto bruto diario a las 08:00 y 20:00, incluyendo otros recursos. Fijar avisos por uso antes de créditos al 60% y 75% del presupuesto inicial (GCP 180/225, AWS 120/150 USD), y comprobar entrega. El presupuesto AWS de USD 60 incluye créditos y no tiene notificaciones. La API de presupuestos GCP está desactivada en el proyecto consultado.

## Antes de entregar

1. El 14, comprobar desde datos móviles y otra red el enlace con www, el canje, el primer mensaje, una segunda pregunta y el flujo CoDi real. El dominio raíz agotó el tiempo desde el equipo de prueba. Revisar también PUBLIC_ORIGIN en Lightsail, que apunta a otro dominio con fallo TLS desde aquí. Verificar enlaces generados, retornos y callbacks por separado antes de cambiar nada.
2. La ronda pública reportó agotados voucher, QR y push. En el panel verificar campaña exacta jurado, códigos activos distintos, saldo, cupos y vencimiento posterior al 19. La consulta scripts/auditar-vouchers.sql separa canjes y uso. Ejecutarla en la base vigente por conexión autorizada. Su conteo de cupos no descuenta restricciones por red ni los límites de promoción. Una misma IP no puede repetir código y el límite por defecto es dos canjes diarios por IP. Ensayar en red compartida con códigos de prueba independientes. Ajustar VOUCHER_MAX_PER_IP_DAY al tamaño del jurado si comparten IP y validar el impacto en las demás campañas. Entregar instrucciones para canjear en el chat aun cuando aparezca el aviso de ronda agotada.
3. La prioridad de jurado evita el cupo público pero también evita la protección de prueba contra el encendido de AWS. El canje en origin/main bf772bc dispara el calentamiento combinado. El parche scripts/jurado-mini.patch se preparó contra esa revisión, sin modificar la rama local. En una rama limpia basada en ella, usar git apply --check y git apply con la ruta al archivo. Con Gemma como único modelo visible, evita ese arranque al canjear, rechaza /warmup y solicitudes de otros modelos con 403 para cuentas prioritarias. Sigue aplicando a esas cuentas aunque recarguen. Los pagos acreditados todavía pueden despertar AWS. No cambia el catálogo de /v1/models. Ensayar el chat y verificar EC2 detenida tras el canje. Si se retira el parche con git apply -R, vuelve el arranque combinado.
4. Antes del cierre ensayar 3 usuarios simultáneos con sesiones separadas y 10 mensajes cortos. Objetivo de aceptación de 10 respuestas completas, primer texto en menos de 8 s con Mini caliente y cobro único. Probar aviso y recuperación. El 15 a las 22:00 activar el mínimo. A las 22:15, 22:30 y 22:50 confirmar texto real y saldo. Si falla antes de entregar, volver a la última revisión comprobada. No hacer despliegues sustanciales durante la evaluación.
5. Al terminar, retirar el mínimo, parar las sondas y comprobar caída del número de instancias. Preservar la demo accesible con escala a cero.

## Operación desde una máquina independiente siempre disponible

Node 22+ y gcloud autenticado. Copiar los scripts juntos. Guardar credenciales fuera del repo con permisos 0600. MONITOR_KEY debe ser una clave Clabe402 dedicada con saldo, vigente hasta el final y sin permisos administrativos. ALERT_WEBHOOK recibe POST JSON por HTTPS y debe responder 2xx. Dar al bot únicamente esos avisos, sin credenciales, prompts ni acceso de escritura. Separar la identidad que actualiza Cloud Run del monitor de solo lectura. GCP_PROJECT debe ser el proyecto de clabe402-mini.

```sh
# Revisión sin consumo de inferencia. GCP_PROJECT añade estado de la revisión.
node scripts/guardia.mjs
node --test scripts/guardia.test.mjs
node scripts/ventana-mini.mjs --plan full
# Con destino y clave configurados. --probe consume saldo y puede encender Mini.
node scripts/guardia.mjs --test
node scripts/guardia.mjs --probe
# Proceso supervisado. Sustituir full por day en ambos programas si se elige ahorro.
node scripts/guardia.mjs --watch --plan full
# En otro proceso, programar cada 5 minutos del 15 22:00 al 20 00:55 Monterrey.
node scripts/ventana-mini.mjs --plan full --apply
# Respaldo independiente a las 00:00 del 20 y verificación posterior.
node scripts/ventana-mini.mjs --reset --apply
node scripts/ventana-mini.mjs --reset
```

Sin --apply el controlador solo inspecciona. Solo toca el mínimo del servicio, sin desplegar una revisión. Si se detiene el programador el mínimo persiste. Preparar un apagado independiente antes de activar. Si falla el controlador, verificar en consola y volver a mínimo cero al terminar. Para detener antes, desactivar primero la tarea periódica y las sondas activas. No compartir MONITOR_KEY ni ALERT_WEBHOOK con el controlador.

El monitor consulta cada minuto el chat, catálogo y gateway con base de datos. Con clave lee /v1/gpu/status sin despertar AWS. Con plan y clave pide una respuesta SSE cada cinco minutos dentro de la ventana (hasta 1176 solicitudes para full sin reinicios). El primer control puede avisar durante el calentamiento. Exige texto y [DONE]. Avisa por cambio, reintenta la entrega si sigue la incidencia y notifica recuperación. Sin webhook solo imprime JSON. Supervisar también el proceso desde fuera y alertar si faltan dos minutos de registros. Un 200 del catálogo o una revisión Ready no prueban inferencia.

| Señal | Primera acción |
| --- | --- |
| aws_gateway_db o chat | Probar desde otra red, revisar TLS, Lightsail y BD. Encender EC2 no restaura el gateway. |
| HTTP_401, 402, 403 o 429 | Revisar la clave de sonda, saldo, campaña, IP y límites. No reiniciar GPU. |
| gcp_cloud_run o minimo_incorrecto | Verificar permisos gcloud, estado de revisión, mínimo y registros de inicio. |
| gemma_via_gateway lento, timeout, sin texto o corte de SSE | Verificar petición en Cloud Logging y tiempos de carga. Si está arrancando, evitar reinicios repetidos. Si pasan 12 minutos sin texto, escalar al operador y verificar la revisión conocida. No reenviar automáticamente el mensaje del usuario. |
| aws_ec2 encendida | Verificar si hay pago o trabajo activo antes de detener. El estado detenido es normal. |

## AWS

EC2 en us-east-2b. El gateway apunta a g6e.xlarge. También hay una g6e.2xlarge detenida. Ambas usan L40S de 48 GB y cada una conserva 200 GiB gp3 facturables. No borrar volúmenes sin identificar su uso. Cost Explorer registró USD 43.23 de uso estimado en diciembre con crédito compensatorio. No equivale a saldo disponible.

| Tipo Linux bajo demanda | USD/h de Pricing API | USD por 97 h |
| --- | ---: | ---: |
| g6e.xlarge | 1.861 | 180.52 |
| g6e.2xlarge | 2.24208 | 217.48 |
| g6.xlarge | 0.8048 | 78.07 |
| g6.2xlarge | 0.9776 | 94.83 |

Una [G6 L4](https://aws.amazon.com/ec2/instance-types/g6/) tiene 24 GB. Qwen3.6-35B-A3B-FP8 requiere aproximadamente 35 GB solo en pesos. Los 3B activos por token no representan los pesos residentes. Para reducir, ensayar un modelo de 7–8B compatible con L4 en g6.xlarge, con identificador y tarifa propios. Verificar controladores, memoria de host, caché KV, contexto, arranque, concurrencia, streaming, facturación y apagado automático antes de migrar. La oferta en la zona no garantiza capacidad. No cambiar el tipo bajo Qwen sin cambiar los pesos. Una L4 con otro modelo tampoco sustituye automáticamente a Gemma.
