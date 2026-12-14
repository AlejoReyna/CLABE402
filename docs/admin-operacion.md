# Operación del panel Clabe402

En `/admin/`, el operador escribe el correo autorizado y después el código de seis dígitos. El código vence en diez minutos, al quinto error o al usarlo. Reenviar invalida el anterior. La sesión dura doce horas en esa pestaña. Cerrar sesión la revoca. No pegar llaves del servidor en el navegador.

## Configuración

En el entorno production de GitHub, guardar como secretos `ADMIN_TOKEN` (secreto interno para HMAC), `ADMIN_2FA_EMAIL` (único destinatario) y `ADMIN_2FA_FROM_EMAIL` (remitente). Los nombres históricos de las variables se mantienen por compatibilidad. El acceso es por código de correo, de un solo factor.

El cliente SES usa la identidad del servicio configurada mediante las variables GPU_AWS de Lightsail. En Ohio solo necesita ses:SendEmail para el remitente y el destinatario autorizados. Si se retira EC2 hay que conservar un mecanismo de envío de correo o migrar esa identidad antes de retirar sus credenciales. En el entorno de pruebas de SES verificar las dos direcciones en la misma región. No copiar códigos a tickets o registros.

## Periodo actual

El botón del encabezado alterna entre el periodo desde el corte y todo el historial. Configuración indica cuándo comenzó el periodo. Las cuentas y vouchers anteriores se pausan y conservan saldo, canjes y movimientos. Sus llaves no autentican mientras estén pausadas. Reactivar una cuenta desde el historial vuelve a habilitar sus llaves vigentes. Los pagos acreditados después del corte siguen visibles aunque se hubieran solicitado antes.

El periodo también delimita los cupos globales de la portada. Se conservan los topes promocionales, las restricciones por dispositivo, teléfono y red y la contabilidad. No usar el botón de reinicio individual de voucher para hacer un corte.

## Reversión

Las migraciones ordinarias no ejecutan archivos de `apps/api/db/manual/`. Antes de cualquier operación manual verificar la base, respaldo y fecha de recuperación. Revisar `admin_period` y las reactivaciones o pausas posteriores. El script `undo-cutover.sql` restaura las filas pausadas por el corte que sigan pausadas y elimina el periodo activo. Los registros de prueba ya pausados antes del corte no se reactivan. Revisar las excepciones que deban seguir pausadas antes de ejecutarlo. No modifica cobros ni ledger.

## GPU

Configuración consulta el estado de la instancia y la respuesta del modelo cada 45 segundos mientras está visible. El permiso de consulta en EC2 se limita a Ohio. El botón de calentamiento es una acción independiente que puede generar gasto. La vista no mide VRAM, temperatura ni costos.

## Acceso de jueces (solo lectura)

En Configuración, **Acceso de jueces** crea un enlace personal por juez. El enlace se muestra una sola vez y lleva su secreto después de `#`, que el navegador no envía al servidor. Caduca el 20 de diciembre a las 23:59 de Ciudad de México si no se indica otra fecha, y nunca después de 30 días. **Revocar** cierra al instante el enlace y las sesiones abiertas con él.

El juez abre `/auditoria/` y ve cinco pestañas: Resumen, Cadena de pagos, Registros de pey, Ledger e integridad, y Estado. Todo se lee en una transacción `READ ONLY` de PostgreSQL bajo `/v1/audit`, que solo acepta GET (más el canje del enlace y el cierre de sesión). Ese router no recibe el servicio de cobros ni el calentamiento, así que no puede mover dinero, cambiar ajustes ni prender la GPU. Su token no vale en `/v1/admin`.

Las cuentas y los cobros aparecen como alias (`cuenta-…`, `cobro-…`) calculados con la llave del panel. Cambiar `ADMIN_API_KEY` (o `ADMIN_TOKEN`) invalida todos los enlaces y cambia los alias. No se muestran correos, teléfonos, notas, motivos de ajustes, el QR, los enlaces de pago ni los hashes de vouchers. Sí se muestran completos el id de cobro de pey, el `transactionId` y el `webhook-id`, para que pey pueda confirmar cada pago.

`pey_events` guarda cada cobro pedido a pey y cada webhook recibido, con su resultado, aunque no abone nada (firmas inválidas, duplicados, rechazos). Es de solo inserción. De un webhook con firma inválida solo se guarda su `webhook-id`, su hora y la huella SHA-256 del cuerpo. Los pagos anteriores a la migración 015 aparecen en la cadena con los ids que ya guardaba el ledger. Cada consulta del juez queda en `auditor_access_log`, visible desde el mismo panel.

