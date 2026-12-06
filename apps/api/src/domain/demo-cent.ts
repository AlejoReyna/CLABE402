import { decimal } from "./money.js";

/**
 * DEMO_CENT_MODE · cobro simbólico de $0.01 MXN
 *
 * Por qué existe: durante el Hackatón México 2026 la CLABE del equipo no había superado la validación de pey,
 * así que no podíamos cobrar los paquetes reales ($10/$20/$50) en producción. Soporte de pey indicó por chat
 * (6 dic 2026, 3:22 PM):
 *
 *   «Puedes poner una flag en tu código para que solo hagas cobros de 0.01 pesos y todo tu demás proceso
 *    hacerlo con los números que quieres mostrar. Nosotros veremos en el código esa flag para saber que fue
 *    por esta situación.»
 *
 * Qué hace cuando DEMO_CENT_MODE=1:
 * - Cada cobro CoDi que se crea en pey (QR, Push o enlace; recarga propia, 402 automático o regalo) es de $0.01.
 * - El paquete elegido sigue siendo el nominal (10/20/50) y es lo que se muestra y lo que el ledger acredita
 *   cuando llega el webhook firmado de pey, de modo que saldo, 402, consumo y regalos usan cifras de producto.
 * - codi_charges guarda ambos montos (amount_micros = nominal acreditado, charged_micros = cobrado por CoDi)
 *   y demo_cent = true; el asiento TOPUP_CODI guarda ambos en metadata_json para auditoría.
 * - La UI muestra «Modo demo: cobro real de $0.01».
 *
 * Con DEMO_CENT_MODE=0 (predeterminado) el monto cobrado es igual al nominal y nada más cambia.
 */
export const DEMO_CENT_CHARGE = decimal("0.01");
