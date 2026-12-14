# Estimar la rentabilidad de la inferencia de Clabe402

Usa una ventana por despliegue, con la misma región, moneda y periodo para el costo y el tráfico. Obtén las horas de la facturación o del estado real de la instancia. Los intervalos de intentos del gateway incluyen espera, transporte y solapamientos. No equivalen a horas facturadas ni a ocupación física. Compara modelos y GPU con una mezcla comparable de protocolos, tamaños de contexto, herramientas y carga concurrente. Muestra cuántos intentos y liquidaciones faltan antes de usar los resultados para decidir capacidad.

## Entradas del cálculo

| Parámetro | Unidad y origen |
| --- | --- |
| `g` | USD por hora facturada de GPU. Introduce la tarifa aplicable al despliegue. |
| `H` | Horas facturadas encendidas en el periodo, incluidos arranque, espera e inactividad. |
| `I` | Horas facturadas de ocio o arranque sin inferencia productiva. |
| `FX` | MXN por USD del periodo. Convierte cada costo en su moneda de origen. |
| `F` | Otros costos asignados al periodo en MXN, por ejemplo almacenamiento, red fija y gateway. |
| `V` | Costos variables en MXN, como red por uso y llamadas a herramientas. Usa el costo real del volumen observado. |
| `Ti, To` | Tokens de entrada y salida reportados por los intentos en la infraestructura correspondiente. |
| `Bi, Bo` | Unidades de entrada y salida registradas en liquidaciones, con su fuente de medición. |
| `Wi, Wo` | Subconjunto reportado de entrada y salida en intentos fallidos o descartados. |
| `Pi, Po` | Precio de venta supuesto para un millón de entrada y de salida, respectivamente, en MXN. |
| `S` | Solicitudes exitosas verificadas servidas en la cohorte. |
| `R` | Ingreso reconocido del periodo en MXN. En operación, suma los débitos netos del ledger según el criterio contable aplicado. |

Separa consumo faltante de consumo cero. Para el análisis de una GPU, `Ti + To` incluye todos los tokens que esa GPU reportó, incluidos reintentos, fallos y rondas de herramientas. `Wi + Wo` ya está incluido en ese total. Para la perspectiva de producto, usa cada liquidación una vez. Si hubo fallback entre GPU, usa un fondo de costos común para la cohorte o define un reparto explícito de costos. Atribuir todo el consumo o el débito a la última GPU sesga la comparación. Los tokens en caché son parte de la entrada. Se pueden separar si su costo de cómputo difiere y la cobertura permite medirlos.

## Fórmulas por periodo

- Costo total en MXN `C = g × H × FX + F + V`. La GPU incorpora `g × I × FX` por ocio o arranque. No lo cobres otra vez como costo adicional. Para servicios con varios dispositivos suma sus costos horarios o usa horas-GPU coherentes.
- Utilización efectiva `U = (H − I) / H`. Para comparar lotes con distinto éxito, reporta también `S / H` y `(Wi + Wo) / (Ti + To)`. El desperdicio observado omite intentos sin uso reportado y puede quedar sesgado.
- Costo real por millón procesado `C × 1.000.000 / (Ti + To)`. Con conteos incompletos, etiqueta el valor como costo sobre tokens reportados. Cuantifica la cobertura o presenta escenarios con rangos explícitos antes de generalizarlo.
- Costo efectivo por millón facturado `C × 1.000.000 / (Bi + Bo)`. Este indicador incorpora ocio, fallos y demás trabajo que generó costos pero no facturación. Señala la fracción de unidades estimadas o parcialmente agregadas.
- Costo medio por solicitud exitosa `C / S`. El numerador incluye todos los costos de la cohorte, incluidos fallos. Para tareas con múltiples llamadas HTTP, el costo total requiere medir el grupo de solicitudes de una tarea con instrumentación futura del cliente.
- Ingreso por hora encendida `R / H`. Para proyección por tokens, `R_tokens = (Pi × Bi + Po × Bo) / 1.000.000`. Si se agregan ingresos por herramientas, mídeles también su costo. Usa ingresos efectivamente debitados para medir la operación, porque una liquidación puede estar limitada por el saldo disponible. Una recarga aún sin consumir representa crédito prepago.
- Margen bruto estimado en MXN `R − C`. Como porcentaje del ingreso, `(R − C) / R × 100`.

Con denominador cero el indicador correspondiente queda indefinido. Define por adelantado si la cohorte incluye tráfico promocional y mide su proporción. Separa el costo de atenderlo y el ingreso de consumo pagado.

## Punto de equilibrio y utilización mínima

Para una proyección de una mezcla fija, sea `x` la fracción de tokens facturados de salida y `P = (1 − x) × Pi + x × Po` el precio ponderado por millón. Define `v` como los costos variables en MXN por millón facturado proyectados con esa misma mezcla. Si existen costos variables ligados a tokens procesados, conviértelos usando la relación facturados/procesados de la cohorte, incluidos fallos. Mantén `F` como costo del periodo que no depende del volumen.

- Contribución por millón facturado `m = P − v`.
- Punto de equilibrio en millones facturados `B_eq = (g × H × FX + F) / m`. Su ingreso equivalente bajo la hipótesis por tokens es `B_eq × P`.
- Si `q` es la cantidad de **millones facturados por hora productiva** a la mezcla y concurrencia medidas, la utilización mínima es `U_min = (g × FX + F/H) / (q × m)`. Para estimar `q` desde producción física, multiplica millones procesados por hora productiva por la fracción efectivamente facturada. No multipliques otra vez por el porcentaje de éxito si `q` ya usa liquidaciones.

Si `m ≤ 0` o `q = 0`, aumentar la utilización por sí sola no alcanza el equilibrio bajo el escenario. Si `U_min > 1`, la capacidad estimada es insuficiente incluso a plena utilización. Calcula por separado los escenarios de mayor contexto, herramientas, reintentos o cambios en mezcla. Para decidir si conviene mantener una GPU encendida, compara la contribución marginal esperada durante esa ventana con el costo marginal de sostenerla y el efecto medido de su próximo arranque. La métrica de concurrencia del gateway ayuda a seleccionar escenarios de prueba; no determina por sí sola la capacidad máxima.

## Consumo de recargas a una tarifa ilustrativa

A **$125 MXN por millón** de tokens de entrada o salida, como hipótesis uniforme, `tokens = recarga × 1.000.000 / 125`. Este cálculo supone que todo el crédito se destina a tokens y omite cargos adicionales.

| Recarga | Tokens a la tarifa hipotética |
| --- | ---: |
| $10 MXN | 80.000 |
| $20 MXN | 160.000 |
| $50 MXN | 400.000 |

Con tarifas diferentes, una combinación de `entrada` y `salida` cabe si `(entrada × Pi + salida × Po) / 1.000.000 ≤ recarga`. A una proporción esperada de salida `x`, divide la recarga por `(1 − x) × Pi + x × Po` y multiplica por un millón. Reporta el rango bajo varias mezclas de uso. Las herramientas y rondas pueden volver a enviar el contexto y consumir entrada adicional. Mide el saldo efectivo con liquidaciones de tareas reales cuando exista correlación por tarea.

Los aproximadamente USD 160 en AWS y USD 295 en Google Cloud son créditos promocionales indicados para el proyecto. Registra su consumo y saldo por proveedor para estimar el horizonte de pruebas. Modela el margen sostenible con el costo económico de la capacidad, usando las tarifas y condiciones aplicables una vez agotados los créditos. Ninguna cifra anterior fija precios ni implica un benchmark de T4, L4 o L40S.
