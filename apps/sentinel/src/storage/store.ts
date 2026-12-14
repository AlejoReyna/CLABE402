import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { IncidentRecord } from "../domain/types.js";

interface StoreFile {
  incidents: IncidentRecord[];
  openAlerts: Record<string, IncidentRecord>;
  observability: {
    gpuOnSamples: { at: string; instances: number }[];
    spendObservedMxn: number;
    lastProbeAt: string | null;
  };
  profileExpiresAt: string | null;
  silencedUntil: string | null;
}

const empty = (): StoreFile => ({
  incidents: [],
  openAlerts: {},
  observability: { gpuOnSamples: [], spendObservedMxn: 0, lastProbeAt: null },
  profileExpiresAt: null,
  silencedUntil: null,
});

export class SentinelStore {
  private file: StoreFile = empty();
  private path: string;
  private ready: Promise<void>;

  constructor(dataDir: string) {
    this.path = path.join(dataDir, "sentinel-state.json");
    this.ready = this.load();
  }

  private async load() {
    await mkdir(path.dirname(this.path), { recursive: true });
    try {
      const raw = await readFile(this.path, "utf8");
      this.file = { ...empty(), ...JSON.parse(raw) };
    } catch {
      this.file = empty();
      await this.writeFileAtomic();
    }
  }

  private async writeFileAtomic() {
    const tmp = `${this.path}.tmp`;
    await writeFile(tmp, JSON.stringify(this.file, null, 2), "utf8");
    await rename(tmp, this.path);
  }

  async flush() {
    await this.ready;
    await this.writeFileAtomic();
  }

  async whenReady() {
    await this.ready;
  }

  get silencedUntil() {
    return this.file.silencedUntil;
  }

  setSilencedUntil(iso: string | null) {
    this.file.silencedUntil = iso;
  }

  get profileExpiresAt() {
    return this.file.profileExpiresAt;
  }

  setProfileExpiresAt(iso: string | null) {
    this.file.profileExpiresAt = iso;
  }

  recordGpuSample(at: string, instances: number) {
    this.file.observability.gpuOnSamples.push({ at, instances });
    const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
    this.file.observability.gpuOnSamples = this.file.observability.gpuOnSamples.filter(
      (s) => Date.parse(s.at) >= cutoff,
    );
  }

  addSpendMxn(amount: number) {
    this.file.observability.spendObservedMxn += amount;
  }

  get spendObservedMxn() {
    return this.file.observability.spendObservedMxn;
  }

  get gpuSamples() {
    return this.file.observability.gpuOnSamples;
  }

  setLastProbeAt(iso: string) {
    this.file.observability.lastProbeAt = iso;
  }

  get lastProbeAt() {
    return this.file.observability.lastProbeAt;
  }

  openAlert(id: string, record: IncidentRecord) {
    this.file.openAlerts[id] = record;
    this.file.incidents.unshift(record);
    this.file.incidents = this.file.incidents.slice(0, 500);
  }

  closeAlert(id: string, recoveredAt: string) {
    const open = this.file.openAlerts[id];
    if (!open) return;
    open.closedAt = recoveredAt;
    open.recovered = true;
    open.recoveredAt = recoveredAt;
    delete this.file.openAlerts[id];
  }

  getOpenAlerts() {
    return { ...this.file.openAlerts };
  }

  listIncidents(limit = 20) {
    return this.file.incidents.slice(0, limit);
  }
}