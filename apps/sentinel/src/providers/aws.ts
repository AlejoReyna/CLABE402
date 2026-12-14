import type { Settings } from "../config.js";
import type { Logger } from "../log.js";

/** AWS queda deshabilitado por defecto; diseño para añadir EC2/g6e sin encender instancias desde el monitor. */
export class AwsProvider {
  constructor(private s: Settings, private log: Logger) {}

  enabled(): boolean {
    return Boolean(this.s.AWS_GPU_INSTANCE_ID) && !this.s.SENTINEL_MOCK;
  }

  async describe(): Promise<{ enabled: false } | { enabled: true; state: string | null; note: string }> {
    if (!this.enabled()) return { enabled: false };
    this.log.info("AWS provider no implementado en v1 (solo diseño)");
    return { enabled: true, state: null, note: "Configure EC2 read-only en versión futura; no se modifica producción." };
  }
}