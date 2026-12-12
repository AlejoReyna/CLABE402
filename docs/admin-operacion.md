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
