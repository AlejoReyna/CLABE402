# Clabe402 · Auditoría independiente de observabilidad v2

12 de diciembre de 2026 · Base `4633dce` · **Solicitar cambios antes de integrar.**

El parche corrige los dos errores 502 de la primera revisión. Quedan tres hallazgos reproducibles. El primero afecta la selección y el importe en un catálogo admitido. El segundo sesga la tasa de éxito y el costo por respuesta útil. El tercero afecta al cierre del escritor.

## 1. Alta · Una etiqueta de telemetría cambia el modelo y el importe

En [app.ts, líneas 659–660](../../CodiTokens-observability/apps/api/src/http/app.ts#L659) se usa la cadena `other` para decidir si el modelo pertenece al catálogo. Ese nombre es también un ID permitido. Configuré un secundario de prueba con ese ID, ruta manual y el mismo uso simulado de 70 tokens de entrada y 10 de salida en ambas versiones.

| POST /v1/messages | Destino real | Débito en micropesos |
| --- | --- | ---: |
| Base 4633dce | secondary-test | 2,847 |
| v2 | Qwen primario | 949 |

La v2 cambió la tarifa aplicada porque eligió otro modelo. No encontré evidencia de que producción use ese ID. Esta prueba muestra por qué comparar telemetría encendida y apagada dentro de la v2 no basta. Ambas variantes ejecutan la misma ruta modificada.

**Corrección propuesta.** Decidir el fallback según la existencia del objeto en el catálogo. Mantener la etiqueta de métricas separada de la decisión de enrutamiento. Probar en HTTP el ID válido `other` y otro desconocido. Comprobar destino, importe y liquidación única con y sin observador.

## 2. Alta · Cinco respuestas sin salida cuentan como éxitos verificados

En [inference-observability.ts, líneas 259, 266 y 322](../../CodiTokens-observability/apps/api/src/application/inference-observability.ts#L259), un contador de uso activa `useful` y en JSON basta que `choices` sea un arreglo. Reproduje las cinco variantes con PostgreSQL local y proveedores simulados.

- JSON de Chat Completions con `choices: []` o `choices: [{}]` y uso válido.
- SSE con un solo evento de uso, sin alternativas, seguido de `[DONE]` en Chat Completions, Responses y Messages.

En los cinco casos la solicitud y el intento produjeron `ok` y la inspección produjo `valid`. Cumplen el predicado de éxito de [la consulta SQL](../../CodiTokens-observability/docs/sql/observabilidad-inferencia.sql#L19). El script reproduce ese predicado en memoria. Cada caso debitó 949 micropesos simulados **tanto en la base como en la v2**. La liquidación vacía ya existía antes de este parche. La telemetría la presenta como éxito, lo cual puede subestimar el costo por respuesta útil.

**Corrección propuesta.** Separar evidencia de salida de contadores de consumo. Conservar usage y el estado HTTP aunque falte salida. Excluir estos casos del éxito verificado sin perder las llamadas de herramientas, rechazos válidos ni texto sin usage en SSE. Revisar por separado la política financiera ante respuestas vacías. Esta auditoría no cambia los cobros.

## 3. Media · El escritor puede cerrarse con una muestra pendiente

En [inference-metrics.ts, líneas 76–80 y 107–113](../../CodiTokens-observability/apps/api/src/adapters/inference-metrics.ts#L76), un segundo registro puede llegar después de que termine el bucle de escritura y antes de que el finalizador libere la promesa. La muestra queda en espera hasta el próximo envío. Si se cierra el proceso en ese momento, `close()` puede devolver una cola pendiente sin clasificar su pérdida.

Forcé esa secuencia mediante una promesa controlada. Las cuatro ejecuciones dieron 2 recibidas, 1 persistida, 1 pendiente, 0 en vuelo y 0 descartadas. Es una intercalación sintética. No mide la frecuencia en producción.

**Corrección propuesta.** Hacer que el escritor vuelva a comprobar pendientes al liberar su promesa y que el cierre agote la cola o clasifique lo que quede dentro de un solo plazo global. Añadir una prueba con esa intercalación concreta.

## Integridad y validación

- Coinciden los dos SHA-256 del [informe de Sol](shared/downloads/clabe402-observability-v2-informe.md). Pasaron ambas aplicaciones de prueba. El parche completo sobre la base y el incremental sobre v1 generan el árbol Git `d93af17832cc6f4c5cdc8e290a0b1c53c5e4dc3d`. Los 15 archivos coinciden byte a byte con el worktree de Sol.
- El JSON inválido de 270,000 caracteres y el JSON recibido en lugar de SSE produjeron 502, un intento inválido por caso y cero débitos. El SSE con solo `[DONE]` quedó fuera de éxito verificado y sin débito.
- El índice del worktree de Sol conserva **v1**. La v2 incluye modificaciones sin preparar y archivos nuevos sin rastrear. Un commit del índice actual publicaría la versión equivocada. La copia principal y el worktree de Sol quedaron intactos.
- Las migraciones 013 de c672488 y 014–015 funcionaron en los dos órdenes. El parche completo aplicado directamente sobre c672488 falla en chat.ts, http/app.ts e index.ts. La combinación a tres vías de esos archivos no dio conflictos textuales con el ancestro común. La simulación de integración de la base 4633dce con c672488 ya presenta un conflicto en apps/api/tests/fixture.ts. No se validó el producto combinado.

| Matriz | Resultado | Evidencia independiente |
| --- | --- | --- |
| V-01 | PASS | pnpm -r typecheck y pnpm -r build |
| V-02 | PASS | git diff --cached --check, revisión del parche y búsqueda de patrones en bundle web |
| V-03 a V-07 | PASS | SDK, 402, concurrencia, firma e idempotencia en PostgreSQL 16 |
| V-08 | BLOCKED | QR y Push simulados. Falta prueba externa con Pey |
| V-09 y V-10 | PASS | SSE, heartbeat y flujo de Chrome local |
| V-11 | PASS | cargo check --locked --offline en macOS |
| V-12 | PASS | Lectura YAML de plataformas y tauri-action |
| V-13 | BLOCKED | Falta validar el recorrido público del jurado |
| V-14 y V-15 | PASS | Reconexión, timeout y regalos con servicios simulados |

Pasaron 271/271 pruebas de API y 4/4 del CLI sin omisiones. El migrador se ejecutó dos veces y el SQL de análisis completó con ON_ERROR_STOP. La matriz formal no cubre los tres hallazgos adicionales. No se utilizó infraestructura de nube, dinero real ni GPU.

## Reproducción

[Script de diagnóstico](repro-v2.mts) · [Resultados por escenario](resultados-sol-v2.jsonl) · [Instrucciones para Sol](continuacion-sol-v2.md)

Usar dos copias limpias, una de 4633dce y otra con el parche completo aplicado. Ejecutar en cada copia con una base PostgreSQL 16 desechable ya creada y una URL local de prueba. El script crea registros ficticios. No usar una base de desarrollo compartida. Sustituir RUTA por el directorio de estos archivos.

```sh
export TEST_DATABASE_URL=postgresql://127.0.0.1:56479/audit
pnpm install --frozen-lockfile
pnpm -r build
DATABASE_URL="$TEST_DATABASE_URL" pnpm --filter api migrate
cp RUTA/repro-v2.mts apps/api/tests/repro-v2.mts
pnpm --filter api exec tsx tests/repro-v2.mts
```

La etiqueta v2 del script indica que el adaptador existe. En una revisión posterior, identificar también el parche o árbol exacto usado para la corrida.
