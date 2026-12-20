# Preparar Mini Spot desde GitHub Actions

El flujo de [preparación](../../.github/workflows/deploy-gcp-spot.yml) se inicia de forma explícita en `main`. Ningún comando de este módulo crea o inicia una VM. El despliegue **sí vincula una cuenta de pago, escribe estado en Cloud Storage y vuelve a desplegar el gateway en Lightsail**. Puede haber costos por almacenamiento, operaciones, Actions u otros servicios. Si la condición es riesgo cero, usar solo la comprobación local.

## Comprobación local

Con Node 22.13 o superior, pnpm, Bash y Terraform 1.17.1, ejecutar `pnpm spot:plan`. Descarga el proveedor de Terraform, valida formato y configuración, ejecuta pruebas con un proveedor simulado y genera un plan de referencia sin credenciales ni estado remoto. El inventario de la cuenta real no se consulta. `pnpm spot:simular` sigue siendo independiente y local.

## Verificación aislada de la identidad

Con el workflow ya revisado y publicado en main, usar `pnpm spot:verify` y aprobar el entorno protegido. Solo solicita un token temporal de lectura por cinco minutos. No descarga el repositorio, no guarda un archivo de credenciales y no llama a Terraform, Compute Engine ni Lightsail. En este modo se necesitan únicamente `GCP_BOOTSTRAP_PROJECT`, `GCP_WIF_PROVIDER` y `SPOT_DEPLOY_SA`. Se puede usar una cuenta de servicio sin roles de proyecto. Dejar `SPOT_CLOUD_ENABLED=false` hasta autorizar por separado una operación en la nube.

## Preparación inicial de identidades

Una persona autorizada debe configurar la confianza entre GitHub y Google fuera del código que la consume. No se crean llaves permanentes ni se cambian permisos en el proyecto de Mini.

1. Publicar el cambio revisado en la rama protegida `main`. El workflow habitual Deploy API sigue ejecutándose con los cambios de aplicación en main. El workflow de GCP solo acepta ejecución manual. Preparar el entorno protegido de GitHub `gcp-spot` con revisión de despliegues y acceso limitado a main. El job posterior de Lightsail usa la configuración existente de `production`.
2. En un proyecto de administración dedicado usar [Workload Identity Federation para GitHub](https://docs.cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines) con un pool exclusivo, `google.subject=assertion.sub` y `attribute.repository_id=assertion.repository_id`. Restringir el proveedor por ID numérico del propietario y del repo, rama `refs/heads/main`, entorno `gcp-spot` y ruta de este workflow. Dar a ese principal `roles/iam.workloadIdentityUser` solo en la cuenta de despliegue. La identidad de inventario y apagado se crea en el despliegue.
3. Solo para un despliegue real, la identidad de despliegue requiere crear proyectos en la carpeta de destino, vincular la cuenta de facturación, consultar la cuenta y administrar sus presupuestos, gestionar las API, IAM, red y plantillas del proyecto nuevo y acceder a objetos del backend de Terraform. Preparar un bucket GCS privado con bloqueo de acceso público y versionado. Limitar las credenciales a este alcance. Verificar que el proyecto de administración tenga activadas las API de Resource Manager, IAM, IAM Credentials, Service Usage, Compute, Cloud Billing y Billing Budgets. No usar el proyecto principal de Mini como destino ni dar acceso de facturación al gateway.
4. En `gcp-spot` guardar el ID de facturación en el secreto `SPOT_BILLING_ACCOUNT` con el formato de tres grupos de seis caracteres. Configurar estas variables del entorno.

| Variable | Valor |
| --- | --- |
| `GCP_BOOTSTRAP_PROJECT` | Proyecto de administración con federación |
| `GCP_WIF_PROVIDER` | Ruta completa `projects/NUMERO/locations/global/workloadIdentityPools/clabe402-actions/providers/github-spot` |
| `SPOT_DEPLOY_SA` | Correo de la identidad spot-prepare del proyecto de administración |
| `SPOT_CLOUD_ENABLED` | Dejar en `false`. El aprovisionamiento exige el valor explícito `true` y aprobación del entorno. |
| `SPOT_PROJECT_ID` | ID global nuevo `clabe402-spot-` más 5 a 16 letras minúsculas o dígitos |
| `SPOT_FOLDER_ID` | Número de carpeta cuando corresponda |
| `SPOT_STATE_BUCKET` | Nombre del bucket de estado sin gs:// |
| `SPOT_START_DATE` | Inicio fijo en AAAA-MM-DD, dentro de los últimos 30 días. No se renueva |
| `SPOT_MXN_PER_USD` | Conversión conservadora verificada, únicamente para alertas |
| `SPOT_BOOT_IMAGE` | Ruta concreta `projects/deeplearning-platform-release/global/images/IMAGEN`. Elegir una DLVM Linux x86 sin licencia adicional, con Docker y controladores NVIDIA compatibles con L4 y el contenedor de vLLM, que admita disco de 100 GiB |

## Operaciones

Los comandos remotos envían solicitudes con GitHub CLI autenticada al repositorio actual. Usan la versión publicada de main, nunca archivos locales. El envío exitoso no significa que haya finalizado el trabajo. Revisar GitHub Actions o `gh run list --workflow deploy-gcp-spot.yml`.

| Comando | Efecto |
| --- | --- |
| `pnpm spot:deploy --prepare-only` | Comprueba facturación MXN y la imagen, genera y verifica el plan remoto, aplica el archivo validado, verifica inventario y cuota y llama al workflow existente de la API. |
| `pnpm spot:status` | Consulta de solo lectura del inventario y cuotas del proyecto independiente. |
| `pnpm spot:stop --confirm-stop` | Elimina las VM y discos identificados del piloto en Virginia. Nunca se ejecuta como parte del deploy. |

El estado remoto queda en `clabe402/spot/ID_DEL_PROYECTO`. Ante un fallo tras aplicar recursos, corregir el motivo y repetir con el mismo proyecto, backend y período. El despliegue rechaza recursos adicionales, eliminación del proyecto y renovación del período. Los cambios de plantilla pueden reemplazar solo la plantilla. No ejecutar `terraform destroy`. El apagado no elimina el proyecto, la red, los presupuestos ni el estado. Si hay recursos que no se identifican con certeza, el proceso falla y los conserva. La identidad de limpieza no puede arrancar VM.

## Qué queda bloqueado

- La cuenta de facturación recibe alertas brutas, sin descontar créditos, a importes aproximados de 30, 45 y 50 USD convertidos a MXN. **Los correos no apagan una VM**. [Billing](https://docs.cloud.google.com/billing/docs/how-to/budgets-spend-caps) no proporciona un límite monetario exacto en Compute Engine.
- Terraform configura una plantilla regional sin puertos entrantes, sin cuenta de servicio de VM, con L4 Spot, borrado del disco de arranque y [eliminación a los 30 minutos](https://docs.cloud.google.com/compute/docs/instances/limit-vm-runtime). La receta de arranque comprueba el bloqueo antes de descargar nada. vLLM se limita a loopback. La plantilla no es una VM y la cuota regional no garantiza disponibilidad. La solicitud de aumento de cuota requiere revisión de Google si la cuota disponible es insuficiente.
- La imagen de Lightsail incluye el módulo de política y la persistencia de PostgreSQL. Al arrancar comprueba el modo bloqueado. No abre una conexión a GCP, no instala un proceso de cobro ni inicia una campaña. El despliegue de preparación omite el sondeo a /models. No se modifica el catálogo ni se habilita Nano.
- Para operar una GPU en el futuro se necesitaría otra implementación y autorización expresa. Quedan fuera el alta de VM, el acceso a precios y crédito en vivo, el corte por inactividad en la nube, la conciliación y la conexión de la inferencia al gateway. Los límites de USD 55 y 66.17 y el apagado por inactividad se prueban en el [simulador](../../docs/plan-gcp-l4-spot.md).
