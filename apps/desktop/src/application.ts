import { stat } from "node:fs/promises";

import type { TailscaleConnection } from "@onair/server";
import type {
  PiAuthMethod,
  PiProviderAuthInteraction,
  PiProviderDescriptor,
  PiProviderManager,
  PiProviderSelection,
} from "@onair/pi-adapter";

import {
  isCompleteConfiguration,
  type CompleteDesktopConfiguration,
  type DesktopConfiguration,
  type DesktopConfigurationStore,
} from "./configuration.ts";

export interface DesktopServer {
  readonly pairingUrl: string;
  readonly localPairingUrl?: string;
  readonly tailscale?: TailscaleConnection;
  close(): Promise<void>;
}

export type DesktopPhase = "setup" | "testing" | "starting" | "ready";

export interface DesktopState {
  phase: DesktopPhase;
  configuration: DesktopConfiguration;
  providers: readonly PiProviderDescriptor[];
  error?: string;
  pairingUrl?: string;
  localPairingUrl?: string;
  tailscale?: TailscaleConnection;
  qrCode?: string;
}

export interface DesktopApplicationOptions {
  configurationStore: DesktopConfigurationStore;
  providerManager: PiProviderManager;
  createServer: (
    selection: CompleteDesktopConfiguration,
  ) => DesktopServer | Promise<DesktopServer>;
  generateQrCode(text: string): Promise<string>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class DesktopApplication {
  readonly #options: DesktopApplicationOptions;
  readonly #listeners = new Set<(state: DesktopState) => void>();
  #state: DesktopState = {
    phase: "setup",
    configuration: { version: 1, deviceId: "" },
    providers: [],
  };
  #server: DesktopServer | undefined;
  #generation = 0;

  constructor(options: DesktopApplicationOptions) {
    this.#options = options;
  }

  get state(): DesktopState {
    return this.#state;
  }

  onChange(listener: (state: DesktopState) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  async initialize(initialConfiguration?: DesktopConfiguration): Promise<void> {
    const configuration = initialConfiguration ?? await this.#options.configurationStore.load();
    const providers = await this.#options.providerManager.listProviders();
    this.#setState({ phase: "setup", configuration, providers });
    if (isCompleteConfiguration(configuration)) {
      await this.start(configuration).catch(() => {});
    }
  }

  authenticate(
    providerId: string,
    method: PiAuthMethod,
    interaction: PiProviderAuthInteraction,
  ): Promise<void> {
    return this.#options.providerManager.authenticate(providerId, method, interaction);
  }

  async start(selection: PiProviderSelection): Promise<void> {
    const generation = ++this.#generation;
    const configuration: CompleteDesktopConfiguration = {
      ...this.#state.configuration,
      ...selection,
      version: 1,
    };
    this.#setState({
      phase: "testing",
      configuration,
      providers: this.#state.providers,
    });
    try {
      const workspaceStats = await stat(selection.workspace);
      if (!workspaceStats.isDirectory()) {
        throw new Error("Il workspace selezionato non è una cartella");
      }
      await this.#options.providerManager.testProvider(selection);
      this.#assertCurrent(generation);
      await this.#options.configurationStore.save(configuration);
      this.#setState({
        phase: "starting",
        configuration,
        providers: this.#state.providers,
      });
      const server = await this.#options.createServer(configuration);
      if (generation !== this.#generation) {
        await server.close();
        return;
      }
      this.#server = server;
      const qrCode = await this.#options.generateQrCode(server.pairingUrl);
      this.#assertCurrent(generation);
      this.#setState({
        phase: "ready",
        configuration,
        providers: this.#state.providers,
        pairingUrl: server.pairingUrl,
        ...(server.localPairingUrl === undefined ? {} : { localPairingUrl: server.localPairingUrl }),
        ...(server.tailscale === undefined ? {} : { tailscale: server.tailscale }),
        qrCode,
      });
    } catch (error) {
      if (generation === this.#generation) {
        this.#setState({
          phase: "setup",
          configuration,
          providers: this.#state.providers,
          error: errorMessage(error),
        });
      }
      throw error;
    }
  }

  async restart(): Promise<void> {
    const configuration = this.#state.configuration;
    if (!isCompleteConfiguration(configuration)) {
      throw new Error("Configurazione OnAir incompleta");
    }
    await this.stop();
    await this.start(configuration);
  }

  async stop(): Promise<void> {
    this.#generation += 1;
    const server = this.#server;
    this.#server = undefined;
    if (server !== undefined) {
      await server.close();
    }
    this.#setState({
      phase: "setup",
      configuration: this.#state.configuration,
      providers: this.#state.providers,
    });
  }

  #assertCurrent(generation: number): void {
    if (generation !== this.#generation) {
      throw new Error("Avvio OnAir annullato");
    }
  }

  #setState(state: DesktopState): void {
    this.#state = state;
    for (const listener of this.#listeners) {
      listener(state);
    }
  }
}
