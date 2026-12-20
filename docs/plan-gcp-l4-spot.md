# Clabe402 Mini en L4 Spot durante 30 días

## Estado al 19 de diciembre de 2026

El simulador y la [preparación del despliegue](../infra/gcp-spot/README.md) son independientes. El flujo remoto requiere autorización explícita, configura recursos reales y mantiene bloqueada el alta de VM. No se ha ejecutado. La descripción de la simulación se refiere a `infra/gcp-gpu/spot`.

**Solo simulación local. La prueba local no requiere credenciales.** No iniciar el piloto real. El simulador no puede encender recursos de Google, leer credenciales ni cambiar la facturación. La política y sus pruebas están en [infra/gcp-gpu/spot](../infra/gcp-gpu/spot/). No hay tareas programadas.

Desde la raíz del repositorio, con pnpm y Node 22.13 o superior, ejecutar `pnpm spot:simular` para recorrer 30 días en memoria o `pnpm spot:test` para las pruebas de seguridad. Cada ejecución del simulador empieza con una campaña ficticia. No hay opción de activación real. El ejemplo usa un saldo ficticio y una tarifa histórica, sin consultas a internet. La simulación del proveedor comprueba el vencimiento aun cuando el controlador está desconectado. Esto no demuestra que Google haya eliminado una VM real.

El piloto de 30 minutos consume el cupo del primer día. Sumando 29 días de cuatro horas resultan **116.5 horas y USD 45.33 estimados** con la tarifa de referencia, sin tráfico de red adicional, impuestos u otros recursos. Los USD 46.69 de la tabla corresponden a 120 horas completas. Si una ventana cruzaría la medianoche de Monterrey, se rechaza completa.

El módulo `postgres.mjs` guarda la campaña como una única fila y serializa las decisiones con `SELECT … FOR UPDATE`. Se probó aparte con un PostgreSQL temporal, sin migraciones de producción. Para repetir esa prueba con un clúster desechable de PostgreSQL que solo escuche en un socket Unix de laboratorio `/private/tmp/mini-spot.XXXXXX` en el puerto 56791, establecer `SPOT_TEST_SOCKET` al directorio de ese socket y ejecutar `node --test infra/gcp-gpu/spot/postgres.test.mjs`. Esta prueba usa un esquema temporal propio. No usa la base de datos de Clabe402.

Las secciones siguientes describen los requisitos de una eventual operación en la nube. La cobertura de créditos, las cuotas, la cotización en vivo, las notificaciones de Billing, la eliminación de recursos físicos y el rendimiento de Gemma en la L4 quedan sin validar. La cuenta de pago puede seguir teniendo costos ajenos a este ensayo.

## Decisión de gasto

El máximo solicitado es **USD 66.17 de gasto bruto total atribuible al ensayo**, antes de descontar créditos. La autorización interna sería menor, de **hasta USD 55**. Quedarían USD 11.17 de margen frente al máximo. No gastar el margen deliberadamente. El saldo promocional se comparte con otros recursos de la cuenta y no está reservado para este proyecto.

Google no ofrece un corte exacto de facturación para Compute Engine. **Si se requiere garantizar cero cargos al medio de pago, mantener la GPU apagada y no iniciar el ensayo en esta cuenta.** No desvincular la facturación ni modificar proyectos de la titular.

## Antes de autorizar el primer arranque

1. Confirmar con la titular el uso permitido, moneda, saldo promocional elegible para cómputo, discos y red, vencimiento, impuestos, cargos pendientes y consumo previsto de los demás proyectos. Esperar a que se refleje el cierre de Cloud Run. Si hay cargos no cubiertos, incertidumbre sobre el saldo o gasto compartido sin acotar, bloquear el ensayo.
2. Mantener Cloud Run Mini en escala manual cero. Usar un proyecto separado para la prueba, con acceso mínimo y un presupuesto de fechas fijas que abarque los 30 días. Vigilar también el saldo global. Separar proyectos no separa créditos. No conceder al gateway permisos de facturación.
3. Antes de habilitar Compute Engine o solicitar cuota, validar el diseño sin nube. Para desplegar, confirmar cuota para una sola L4 Spot, CPU y disco en Virginia. Permitir solo `g2-standard-4`, Linux sin licencia de pago y `SPOT` en `us-east4`. Bloquear cualquier alternativa automática, incluidas otras regiones, On-Demand, Cloud Run y AWS.
4. Fijar una sola fecha de inicio y un cierre definitivo a los 30 días o 72 horas antes del vencimiento del crédito, lo que ocurra primero. No reiniciar el contador el día 1 del mes. No renovar la campaña automáticamente.

## Presupuesto por sesión

Se propone una sesión por día en horario de Monterrey, iniciada solo por el operador si hay demanda. Duración máxima de cuatro horas, incluidos aprovisionamiento, carga de pesos, pruebas y tiempo ocioso. Máximo de 30 sesiones y 120 horas solicitadas en total. Una sesión interrumpida consume su cupo del día.

| Concepto | Supuesto en USD |
|---|---:|
| L4 Spot, CPU y RAM incluidas, referencia al 19 de diciembre | 0.37288/h |
| Precio máximo de cómputo admitido por el controlador | 0.40000/h |
| Disco de arranque pd-balanced de 100 GiB, solo durante la sesión | 0.0136986/h |
| IPv4 efímera en uso | 0.00250/h |
| 120 horas a la tarifa observada, sin otros servicios | 46.69 |
| Reserva de 30 sesiones de 245 minutos a la tarifa máxima, redondeada a USD 1.70 por sesión | 51.00 |
| Límite interno adicional para red, operaciones, registros y otros cargos | 4.00 |
| Límite operativo total | 55.00 |

El disco se crea y elimina con cada VM. No guardar datos de usuario en él. Verificar que el sistema, la imagen y el modelo quepan en 100 GiB. Cada sesión requiere volver a cargar los pesos. No copiar el modelo desde Iowa a Virginia en cada inicio sin presupuestar la transferencia. Preferir descarga de una versión fija de los pesos desde el origen autorizado y restringir la salida de red. Evitar IP reservada, instantáneas, discos adicionales, balanceadores y NAT de pago. Si los gastos extra no se pueden acotar a USD 4, reducir sesiones o bloquear el inicio.

Los cinco minutos adicionales son un margen contable para el cierre. No alargan la sesión. El umbral de USD 0.40 es una regla propia de admisión. La tarifa Spot puede cambiar durante la ejecución.

## Control de gasto y apagado automático propuesto

- **Antes de crear.** Un controlador separado de Sentinel en el gateway toma un bloqueo transaccional en Postgres. Verifica fecha, cupos, ausencia de recursos pendientes y tarifa regional vigente. Si el precio no se puede verificar, supera USD 0.40/h o la información de saldo no es fiable, deniega el arranque. Ni abrir el chat ni una llamada pública pueden crear una VM.
- **Reserva previa.** Guardar en unidades monetarias enteras el identificador único del día, la fecha límite y el costo reservado antes de llamar a Google. Reservar USD 1.70 incluso para sesiones cortas. Usar el mayor entre gasto conciliado y reservas acumuladas por sesión, sin liberar reservas por un retraso en Billing. Incluir los gastos auxiliares. Rechazar si la proyección excede USD 55 o si el saldo elegible, descontando gastos ajenos y pendientes, no cubre lo que resta por ejecutar más USD 15 de colchón. Convertir a la moneda de la cuenta con tarifas vigentes y margen conservador. No usar el tipo de cambio del ejemplo como control.
- **Plazo nativo obligatorio.** Crear cada VM con un instante UTC absoluto de terminación (`--termination-time`), acción `--instance-termination-action=DELETE`, disco de arranque con borrado automático e IP efímera. Sin grupo administrado, recreación o reinicio automático. La fecha límite es la menor entre inicio más cuatro horas y cierre de campaña. Verificar la configuración devuelta por Compute Engine antes de admitir tráfico. Si falta alguna protección, eliminar inmediatamente y bloquear.
- **Apagado anticipado.** Desde el gateway comprobar cada minuto. Eliminar la VM tras diez minutos sin inferencias activas, si el modelo no está listo en quince minutos, si sube el precio sobre el umbral o si se pierde visibilidad del gasto. Ignorar pings de salud para medir actividad. Dejar de aceptar solicitudes antes del vencimiento, limitar el tiempo de las que estén en curso y nunca prolongar la sesión. El plazo de Google sigue vigente si el gateway falla.
- **Verificación independiente.** Un proceso periódico de limpieza comprueba por etiquetas las VM, discos e IP del ensayo. Reintentar la eliminación solo de esos recursos y alertar si queda alguno. Si hay respuesta ambigua al crear, buscar primero por nombre determinista y no crear otra VM. Bloquear sesiones hasta verificar que no queda ningún recurso facturable.
- **Alertas secundarias.** Presupuesto bruto sin descontar promociones, con alertas equivalentes a USD 30, 45 y 50. Al recibir la de USD 50, bloquear arranques y terminar la sesión. Si la titular pide detenerlo, activar el mismo bloqueo inmediatamente. El control previo y el plazo nativo funcionan sin esperar alertas. Sentinel permanece en modo de lectura.

## Pruebas y aprobación

1. En local, con reloj y proveedor simulados, probar doble clic, reinicio, pérdida de red, tarifa desconocida o cara, saldo bajo, aviso retrasado, cruce de mes, crédito vencido, día 31 y fallo de borrado. Debe denegarse todo arranque ambiguo.
2. Solo tras autorización para gastar, realizar un piloto aislado de 30 minutos con caducidad nativa. Cuenta como primera sesión. Desconectar el controlador en la prueba y verificar eliminación de VM, disco e IP. No publicar el modelo. Conciliar el costo cuando los datos de facturación estén completos antes de continuar.
3. Validar la variante INT4 de Gemma en 24 GB, memoria de la VM, contexto, latencia, streaming y herramientas. No asumir equivalencia con Mini NVFP4. Si falla, detener el ensayo sin cambiar de GPU automáticamente.
4. Al cierre, conservar el bloqueo, retirar permisos de creación del controlador, verificar inventario vacío y revisar cargos tardíos y saldo de la cuenta. No afectar el gateway ni otros proyectos.

## Referencias de Google

- [Tarifas Spot por región](https://cloud.google.com/spot-vms/pricing), [discos](https://cloud.google.com/compute/disks-image-pricing) e [IPv4](https://cloud.google.com/vpc/network-pricing).
- [Plazos nativos y eliminación de VM](https://docs.cloud.google.com/compute/docs/instances/limit-vm-runtime) y [comportamiento de Spot](https://docs.cloud.google.com/compute/docs/instances/spot).
- [Servicios con límite de gasto](https://docs.cloud.google.com/billing/docs/how-to/budgets-spend-caps), [retrasos de facturación](https://docs.cloud.google.com/billing/docs/how-to/reports) y [créditos al actualizar a una cuenta de pago](https://docs.cloud.google.com/free/docs/free-cloud-features).
