# RefillMX · Material de entrega

## Descripción para el portal

En México, usar modelos de IA desde un editor de código suele implicar una tarjeta internacional y cargos en dólares. Cuando el saldo se agota a mitad de una tarea, el desarrollador tiene que abandonar su editor para recargar.

RefillMX ofrece una API compatible con OpenAI con créditos prepagados en pesos mexicanos. El desarrollador configura la URL base y su clave una vez y consulta el precio de cada modelo en MXN. Kubo, su companion de escritorio y web, avisa cuando falta saldo y muestra una recarga CoDi. Con el API de pey, RefillMX genera un QR o envía una notificación push a la app bancaria. Al recibir la confirmación firmada, acredita el saldo en segundos y permite continuar con la misma clave. En la demo web, la solicitud en pausa se reenvía automáticamente.

Cada cobro corresponde a créditos utilizables en el propio gateway de RefillMX. El pago entra en la cuenta de cobro vinculada al comercio y el consumo se descuenta al recibir el conteo de tokens del modelo.

## Instrucciones para el jurado

1. Abre la URL pública y pulsa **Iniciar demo**. El proyecto crea una sesión privada con $0 MXN.
2. En **Prueba el gateway**, pulsa **Ejecutar solicitud**. Kubo muestra **Solicitud en pausa** y el QR sugerido de $20 MXN.
3. Abre CoDi en tu app bancaria, escanea el QR y revisa el monto y el beneficiario. Al autorizar, se realiza un pago real. Para probar Push, elige **Push**, ingresa tu celular mexicano y autoriza desde la notificación de tu banco.
4. Observa **Recarga CoDi confirmada** en Actividad. La demo reenvía el mensaje al proveedor con la misma clave, muestra el texto recibido y registra su costo.
5. Si quieres probar un editor, abre **Conectar editor** y usa la URL base y la clave privada de la sesión en un proveedor compatible con OpenAI. La demo no requiere invitación ni credenciales compartidas.

## Créditos compartidos y fin de hilo

Comparte `/fund/@handle` para que otra persona compre $10, $20 o $50 MXN en créditos de cómputo no retirables en efectivo. Tras confirmar el pago, Kubo muestra el importe y la nota opcional. El ahorro acumulado aplica el 5.5% estimado al monto confirmado. El cargo fijo de tarjeta varía y queda fuera del cálculo.

Para mostrar el costo de una tarea en Kubo, usa el [hook de una línea para Claude Code, Codex CLI y scripts](../README.md#hilo-terminado-con-costo-exacto). Indica la fecha de inicio o el UUID de sesión para sumar los cargos confirmados.

## Guion del video · 2 min 30 s

| Tiempo | Pantalla y narración |
| --- | --- |
| 0:00–0:20 | Presenta el problema con el saldo en $0 y una solicitud de código lista. |
| 0:20–0:45 | Ejecuta el mensaje. Muestra HTTP 402, la reacción de Kubo, el QR y el monto. |
| 0:45–1:20 | Graba la app bancaria al escanear y autorizar el cobro real. Oculta el número de teléfono, los datos de la cuenta y las claves. |
| 1:20–1:55 | Mantén en cuadro la confirmación en Actividad, el saldo acreditado y la respuesta automática. Muestra el débito de tokens. |
| 1:55–2:30 | Muestra una segunda sesión de Kubo en el companion y cómo se conecta un editor con la misma cuenta. Cierra con la URL pública. |

## Componentes previos y de terceros

El gateway, la integración CoDi, el companion y el arte de Kubo se construyeron para esta edición. No se incorporó código de otros proyectos del equipo. Se usaron Node.js, TypeScript, Hono, PostgreSQL, Drizzle, pg, Zod, Vite, Tailwind, Lucide, QRCode, Tauri, Standard Webhooks, OpenAI SDK y Playwright. La integración de pagos usa pey, la inferencia usa Moonshot AI y el despliegue está preparado para AWS Lightsail. Las versiones están en los archivos de bloqueo.

## Campos pendientes del portal

- Antes del 10 de diciembre de 2026 a las 23:59, hora de CDMX. Confirmar el proyecto y sus integrantes en [pey.build](https://pey.build).
- Antes del 12 de diciembre de 2026 a las 23:59, hora de CDMX. Completar la URL pública, video accesible por enlace, descripción, instrucciones, declaración e integrantes. Grabar y adjuntar el cobro real después de probar el webhook productivo.

[Reglas oficiales de Hackatón México](https://hackatonmexico.com/reglas)
