import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";

import type { PiProviderSelection } from "@onair/pi-adapter";

export interface DesktopConfiguration {
  version: 1;
  deviceId: string;
  workspace?: string;
  provider?: string;
  model?: string;
}

export type CompleteDesktopConfiguration = DesktopConfiguration & PiProviderSelection;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${field} deve essere una stringa non vuota`);
  }
  return value;
}

function normalizeConfiguration(input: unknown): DesktopConfiguration {
  if (!isRecord(input) || input.version !== 1) {
    throw new Error("Versione della configurazione OnAir non valida");
  }
  if (typeof input.deviceId !== "string" || input.deviceId.trim().length === 0) {
    throw new Error("Device ID OnAir non valido");
  }
  const workspace = optionalString(input.workspace, "workspace");
  if (workspace !== undefined && !isAbsolute(workspace)) {
    throw new Error("Il workspace deve essere un percorso assoluto");
  }
  const provider = optionalString(input.provider, "provider");
  const model = optionalString(input.model, "model");
  return {
    version: 1,
    deviceId: input.deviceId,
    ...(workspace === undefined ? {} : { workspace }),
    ...(provider === undefined ? {} : { provider }),
    ...(model === undefined ? {} : { model }),
  };
}

export function isCompleteConfiguration(
  configuration: DesktopConfiguration,
): configuration is CompleteDesktopConfiguration {
  return configuration.workspace !== undefined
    && configuration.provider !== undefined
    && configuration.model !== undefined;
}

export class DesktopConfigurationStore {
  readonly #filePath: string;

  constructor(filePath: string) {
    this.#filePath = filePath;
  }

  async load(): Promise<DesktopConfiguration> {
    let serialized: string;
    try {
      serialized = await readFile(this.#filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { version: 1, deviceId: randomUUID() };
      }
      throw error;
    }
    try {
      return normalizeConfiguration(JSON.parse(serialized));
    } catch (error) {
      throw new Error("Configurazione OnAir non leggibile", { cause: error });
    }
  }

  async save(configuration: DesktopConfiguration): Promise<void> {
    const normalized = normalizeConfiguration(configuration);
    await mkdir(dirname(this.#filePath), { recursive: true });
    const temporaryPath = `${this.#filePath}.${process.pid}.tmp`;
    await writeFile(temporaryPath, `${JSON.stringify(normalized, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    await rename(temporaryPath, this.#filePath);
  }
}
