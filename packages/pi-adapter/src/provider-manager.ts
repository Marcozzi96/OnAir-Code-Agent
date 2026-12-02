import { join } from "node:path";

import { ModelRuntime } from "@earendil-works/pi-coding-agent";

import {
  PiAdapterError,
  type PiAdapter,
  type PiSession,
} from "./index.ts";
import { RpcPiAdapter, type RpcPiAdapterOptions } from "./rpc-adapter.ts";

export type PiAuthMethod = "api_key" | "oauth";

export interface PiProviderModel {
  id: string;
  name: string;
}

export interface PiProviderDescriptor {
  id: string;
  name: string;
  authMethods: readonly PiAuthMethod[];
  models: readonly PiProviderModel[];
}

export type PiAuthPrompt = {
  signal?: AbortSignal;
} & (
  | { type: "text" | "secret" | "manual_code"; message: string; placeholder?: string }
  | {
    type: "select";
    message: string;
    options: readonly { id: string; label: string; description?: string }[];
  }
);

export type PiAuthEvent =
  | {
    type: "info";
    message: string;
    links?: readonly { url: string; label?: string }[];
  }
  | { type: "auth_url"; url: string; instructions?: string }
  | {
    type: "device_code";
    userCode: string;
    verificationUri: string;
    openBrowserOnConfirm?: boolean;
    copyCodeOnConfirm?: boolean;
    intervalSeconds?: number;
    expiresInSeconds?: number;
  }
  | { type: "progress"; message: string };

export interface PiProviderAuthInteraction {
  signal?: AbortSignal;
  prompt(prompt: PiAuthPrompt): Promise<string>;
  notify(event: PiAuthEvent): void;
}

export interface PiProviderSelection {
  workspace: string;
  provider: string;
  model: string;
}

export type PiProviderTestOptions = PiProviderSelection;

export interface PiProviderManager {
  listProviders(): Promise<readonly PiProviderDescriptor[]>;
  authenticate(
    providerId: string,
    method: PiAuthMethod,
    interaction: PiProviderAuthInteraction,
  ): Promise<void>;
  testProvider(options: PiProviderTestOptions): Promise<void>;
  createAdapter(selection: PiProviderSelection): PiAdapter;
}

export interface SdkPiProviderManagerOptions {
  agentDir: string;
  deviceId: string;
  nodePath?: string;
  runtime?: ModelRuntime;
  adapterFactory?: (options: RpcPiAdapterOptions) => PiAdapter;
  testTimeoutMs?: number;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function providerError(error: unknown): PiAdapterError {
  if (error instanceof PiAdapterError) {
    return error;
  }
  return new PiAdapterError("provider_error", errorMessage(error));
}

export class SdkPiProviderManager implements PiProviderManager {
  readonly #agentDir: string;
  readonly #deviceId: string;
  readonly #nodePath: string | undefined;
  readonly #runtime: Promise<ModelRuntime>;
  readonly #adapterFactory: (options: RpcPiAdapterOptions) => PiAdapter;
  readonly #testTimeoutMs: number;

  constructor(options: SdkPiProviderManagerOptions) {
    this.#agentDir = options.agentDir;
    this.#deviceId = options.deviceId;
    this.#nodePath = options.nodePath;
    this.#runtime = options.runtime === undefined
      ? ModelRuntime.create({
        authPath: join(options.agentDir, "auth.json"),
        modelsPath: join(options.agentDir, "models.json"),
        refreshOnCreate: false,
      })
      : Promise.resolve(options.runtime);
    this.#adapterFactory = options.adapterFactory ?? ((adapterOptions) => new RpcPiAdapter(adapterOptions));
    this.#testTimeoutMs = options.testTimeoutMs ?? 60_000;
  }

  async listProviders(): Promise<readonly PiProviderDescriptor[]> {
    try {
      const runtime = await this.#runtime;
      return runtime.getProviders()
        .filter((provider) => provider.auth.oauth !== undefined || provider.auth.apiKey?.login !== undefined)
        .map((provider) => ({
          id: provider.id,
          name: provider.name,
          authMethods: [
            ...(provider.auth.apiKey?.login === undefined ? [] : ["api_key" as const]),
            ...(provider.auth.oauth === undefined ? [] : ["oauth" as const]),
          ],
          models: runtime.getModels(provider.id).map((model) => ({ id: model.id, name: model.name })),
        }))
        .sort((left, right) => left.name.localeCompare(right.name));
    } catch (error) {
      throw providerError(error);
    }
  }

  async authenticate(
    providerId: string,
    method: PiAuthMethod,
    interaction: PiProviderAuthInteraction,
  ): Promise<void> {
    try {
      const runtime = await this.#runtime;
      const provider = runtime.getProvider(providerId);
      const available = method === "oauth" ? provider?.auth.oauth : provider?.auth.apiKey?.login;
      if (provider === undefined || available === undefined) {
        throw new Error(`Metodo di autenticazione non disponibile per ${providerId}`);
      }
      await runtime.login(providerId, method, {
        ...(interaction.signal === undefined ? {} : { signal: interaction.signal }),
        prompt: (prompt) => interaction.prompt(prompt),
        notify: (event) => interaction.notify(event),
      }, {
        agentName: "OnAir",
        getDeviceId: () => this.#deviceId,
      });
      await runtime.settleCredentialWrites();
    } catch (error) {
      throw providerError(error);
    }
  }

  async testProvider(options: PiProviderTestOptions): Promise<void> {
    let session: PiSession | undefined;
    let sessionError: PiAdapterError | undefined;
    try {
      const adapter = this.createAdapter(options);
      session = await adapter.start({
        workspace: options.workspace,
        emit: (event) => {
          if (event.type === "session.error") {
            sessionError = new PiAdapterError(event.error.code, event.error.message);
          }
        },
      });
      let timeout: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          session.sendPrompt("Rispondi soltanto OK, senza usare strumenti."),
          new Promise<never>((_, reject) => {
            timeout = setTimeout(
              () => reject(new PiAdapterError("provider_error", "Il test del provider ha superato il tempo limite")),
              this.#testTimeoutMs,
            );
          }),
        ]);
      } finally {
        clearTimeout(timeout);
      }
      if (sessionError !== undefined) {
        throw sessionError;
      }
    } catch (error) {
      throw providerError(error);
    } finally {
      await session?.close().catch(() => {});
    }
  }

  createAdapter(selection: PiProviderSelection): PiAdapter {
    return this.#adapterFactory({
      agentDir: this.#agentDir,
      ...(this.#nodePath === undefined ? {} : { nodePath: this.#nodePath }),
      provider: selection.provider,
      model: selection.model,
    });
  }
}
