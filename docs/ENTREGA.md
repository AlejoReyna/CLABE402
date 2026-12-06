# RefillMX · Material de entrega

## Descripción para el portal

En México, usar modelos de IA desde un editor de código suele exigir tarjeta internacional, cargos en dólares y comisiones que vuelven inviables los micropagos de $10 a $50 MXN. Cuando el saldo se agota a mitad de una tarea, el desarrollador abandona su editor para recargar.

RefillMX es un servicio de créditos de cómputo en pesos mexicanos que opera su propia inferencia sobre un modelo de pesos abiertos con licencia Apache 2.0 (`Qwen3.6-35B-A3B` servido con vLLM en Modal), expuesto mediante una API compatible con OpenAI. El desarrollador configura la URL base y su clave una sola vez y consulta las tarifas exactas en MXN. Kubo, su companion multiplataforma de escritorio y web, avisa en tiempo real cuando falta saldo y despliega una recarga CoDi integrada a través del API de pey (QR, notificación push o enlace, con 0% de comisión). Al llegar el webhook firmado, el saldo de cómputo se acredita en segundos y permite continuar con la misma clave; en la demo web, la solicitud en pausa se reenvía automáticamente.

Cada cobro corresponde a créditos de cómputo prepagados y consumibles únicamente dentro del gateway de RefillMX, no convertibles a efectivo. El pago entra directo a la cuenta de cobro del comercio y el consumo se descuenta en un ledger inmutable al recibir el conteo exacto de tokens.

## Instrucciones para el jurado

1. Abre la URL pública y pulsa **Iniciar demo**. La aplicación crea una sesión privada con $0 MXN y envía un calentamiento silencioso (`POST /v1/warmup`) para que la GPU dedicada esté lista.
2. En **Prueba el gateway**, pulsa **Ejecutar solicitud**. Kubo muestra **Solicitud en pausa** (`HTTP 402`) y el QR sugerido de $20 MXN.
3. Abre CoDi en tu app bancaria, escanea el QR y revisa el monto y el beneficiario. Al autorizar, se realiza un pago real (de $0.01 mientras esté activo el [modo demo](#modo-demo-cobro-real-de-001)). Para probar Push, elige **Push**, ingresa tu celular mexicano y autoriza desde la notificación de tu banco.
4. Observa **Recarga CoDi confirmada** en Actividad. La demo reenvía el mensaje automáticamente a nuestra inferencia abierta (Apache 2.0) con la misma clave, muestra la respuesta en streaming y registra el costo exacto en MXN. Si la GPU dedicada estaba en reposo y devuelve `503` (`gpu_warming_up`), Kubo indica que está encendiendo sin descontar saldo; espera unos segundos y pulsa **Ejecutar solicitud** de nuevo.
5. Para probar un editor o CLI, abre **Conectar editor** y copia la URL base y la clave privada en cualquier cliente compatible con OpenAI. La demo no requiere invitación ni credenciales compartidas.

## Modo demo: cobro real de $0.01

La demo pública corre con `DEMO_CENT_MODE=1`. La CLABE del equipo sigue en validación con pey y soporte de pey nos indicó usar una flag para cobrar solo $0.01 MXN y mostrar el resto del proceso con los montos del producto. Cada QR o Push de CoDi cobra **$0.01 reales**; el saldo se acredita con el paquete nominal ($10, $20 o $50) solo cuando llega el webhook firmado de pey. La interfaz lo indica con «Modo demo: cobro real de $0.01» y el detalle está en el [README](../README.md#modo-demo-cobro-real-de-001). Al apagar la flag los cobros vuelven a ser por el monto completo.

## Créditos compartidos y fin de hilo

Comparte `/fund/@handle` para que otra persona compre $10, $20 o $50 MXN en créditos de cómputo no convertibles a efectivo a favor de tu cuenta. Tras confirmar el pago, Kubo muestra el importe y la nota opcional. El ahorro acumulado aplica el 5.5% estimado al monto confirmado; el cargo fijo de tarjeta queda fuera del cálculo.

Para mostrar el costo de una tarea en Kubo, usa el [hook de una línea para Claude Code, Codex CLI y scripts](../README.md#hilo-terminado-con-costo-exacto). Indica la fecha de inicio o el UUID de sesión para sumar los cargos confirmados.

## Guion del video · 2 min 30 s

| Tiempo | Pantalla y narración |
| --- | --- |
| 0:00–0:20 | Presenta el problema con el saldo en $0 y una solicitud de código lista. |
| 0:20–0:45 | Ejecuta el mensaje. Muestra HTTP 402, la reacción de Kubo, el QR y el monto. |
| 0:45–1:20 | Graba la app bancaria al escanear y autorizar el cobro real (simbólico de $0.01 en modo demo; dilo en la narración). Oculta el número de teléfono, los datos de la cuenta y las claves. |
| 1:20–1:55 | Mantén en cuadro la confirmación en Actividad, el saldo acreditado y la respuesta automática de nuestra inferencia abierta. Muestra el débito de tokens. |
| 1:55–2:30 | Muestra una segunda sesión de Kubo en el companion y cómo se conecta un editor con la misma cuenta. Cierra con la URL pública. |

## Componentes previos y de terceros (Regla 9.2 / 9.4)

El gateway, la integración CoDi, el companion y el arte original de Kubo se construyeron para esta edición del Hackatón México 2026. No se incorporó código de otros proyectos del equipo.

- **Modelo de pesos abiertos:** `Qwen3.6-35B-A3B` (`Qwen/Qwen3.6-35B-A3B-FP8`, Qwen Team / Alibaba Cloud), utilizado bajo **Apache License, Version 2.0** (`https://www.apache.org/licenses/LICENSE-2.0`), conservando su aviso de licencia.
- **Motor e infraestructura de inferencia propia:** **vLLM** (licencia Apache 2.0) desplegado en **Modal** (plataforma de cómputo GPU serverless) con caché persistente y apagado por inactividad.
- **Pagos e infraestructura web:** **pey** (API CoDi y webhooks firmados) y **AWS Lightsail** para el despliegue del gateway.
- **Bibliotecas y herramientas:** Node.js, TypeScript, Hono, PostgreSQL, Drizzle, `pg`, Zod, Vite, Tailwind CSS, Lucide, QRCode, Tauri v2, Standard Webhooks, OpenAI SDK y Playwright. Las versiones exactas constan en los archivos de bloqueo del repositorio.

## Campos pendientes del portal

- Antes del 10 de diciembre de 2026 a las 23:59, hora de CDMX. Confirmar el proyecto y sus integrantes en [pey.build](https://pey.build).
- Antes del 12 de diciembre de 2026 a las 23:59, hora de CDMX. Completar la URL pública, video accesible por enlace, descripción, instrucciones, declaración e integrantes. Grabar y adjuntar el cobro real después de probar el webhook productivo.

[Reglas oficiales de Hackatón México](https://hackatonmexico.com/reglas)
