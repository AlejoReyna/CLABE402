/**
 * What each menu row does, written as the command that does the same thing. The menu shows it at the bottom
 * so people learn the commands while they use it; `?` and `--help` list them all. Pure, for tests.
 */
import { agents } from "./agents/index.js";

/** `--modelo ID` when there is a model to show; ids from the catalog have no spaces, quote anything else. */
function modelFlag(model?: string) {
  if (!model) return "";
  return ` --modelo ${/^[\w.:/-]+$/.test(model) ? model : JSON.stringify(model)}`;
}

/** The command a menu row stands for, or undefined for rows that have none. */
export function commandFor(value: string, model?: string): string | undefined {
  const agent = agents.find((entry) => entry.id === value);
  if (agent) {
    const yolo = agent.id === "codex" && !agent.unsupported ? " --yolo" : "";
    return agent.unsupported ? `clabe402 ${agent.id}` : `clabe402 ${agent.id}${yolo}${modelFlag(model)}`;
  }
  switch (value) {
    case "seguir": return `clabe402 seguir${modelFlag(model)}`;
    case "seguir-claude": return `clabe402 seguir --claude${modelFlag(model)}`;
    case "login": return "clabe402 login";
    case "saldo": return "clabe402 saldo";
    case "recargar": return "clabe402 recargar";
    case "config": return "clabe402 doctor  ·  clabe402 uso  ·  clabe402 modelos";
    case "uso": return "clabe402 uso";
    case "doctor": return "clabe402 doctor";
    case "modelos": return "clabe402 modelos";
    case "cambiar-modelo": return "clabe402 modelos --usar ID";
    case "otra-cuenta": return "clabe402 login --vincular";
    case "logout": return "clabe402 logout";
    case "predeterminado": return "clabe402 modelos --usar-predeterminado";
    default: return undefined;
  }
}

/** Every command, in the order `?` and `--help` show them. */
export const COMMANDS: { section: string; rows: [command: string, what: string][] }[] = [
  {
    section: "AGENTES DE CÓDIGO",
    rows: [
      ["clabe402", "menú: agentes, saldo, recargas y configuración"],
      ["clabe402 codex|claude|opencode|grok", "abre la app con tu saldo (Antigravity: clabe402 antigravity)"],
      ["  --modelo ID", "con otro modelo del catálogo solo esta vez"],
      ["  --sin-esperar", "no espera a que la GPU esté lista"],
      ["  -- ARGS", "lo que va después de -- llega tal cual a la app"],
      ["clabe402 seguir [--claude]", "retoma tu última tarea de Codex (o Claude Code) en esta carpeta"],
      ["  --modelo ID", "con qué modelo retomarla"],
      ["  --resumen | --resume | --nuevo", "pasarla como resumen, forzar el historial o empezar de cero"],
      ["  --mensaje TEXTO", "lo primero que le dice al modelo"],
    ],
  },
  {
    section: "MODELOS",
    rows: [
      ["clabe402 modelos", "catálogo y precios en MXN"],
      ["clabe402 modelos --usar ID", "modelo con el que abren las apps"],
      ["clabe402 modelos --usar-predeterminado", "volver al modelo del servidor"],
      ["clabe402 gpu", "espera a que la GPU esté lista"],
    ],
  },
  {
    section: "CUENTA Y SALDO",
    rows: [
      ["clabe402 saldo", "saldo y último pedido"],
      ["clabe402 uso", "gasto de hoy por modelo"],
      ["clabe402 recargar [10|20|50]", "cobro CoDi que apruebas tú (--push TEL o --qr)"],
      ["clabe402 login", "entrar (--correo, --vincular, --voucher, --llave)"],
      ["clabe402 logout", "cerrar la sesión en esta computadora"],
    ],
  },
  {
    section: "AYUDA",
    rows: [
      ["clabe402 doctor", "revisa servidor, sesión y apps; no cobra ni prende la GPU"],
      ["clabe402 codex-setup", "solo escribe el perfil de Codex"],
      ["clabe402 --help | --version", "esta ayuda y la versión"],
      ["!clabe402 recargar", "dentro de Codex o Claude Code, cuando se acaba el saldo"],
    ],
  },
];
