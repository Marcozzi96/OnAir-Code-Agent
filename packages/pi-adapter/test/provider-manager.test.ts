import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { readStoredCredential } from "@earendil-works/pi-coding-agent";

import { PiAdapterError, SdkPiProviderManager } from "../src/index.ts";

test("l'elenco provider espone modelli e metodi di autenticazione senza credenziali", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "onair-pi-providers-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const manager = new SdkPiProviderManager({ agentDir: root, deviceId: "onair-test-device" });

  const providers = await manager.listProviders();

  const openai = providers.find((provider) => provider.id === "openai");
  assert.ok(openai);
  assert.ok(openai.authMethods.includes("api_key"));
  assert.ok(openai.models.length > 0);
  assert.equal("apiKey" in openai, false);
});

test("i provider OpenAI-compatibili configurati in models.json sono disponibili", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "onair-pi-providers-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "models.json"), JSON.stringify({
    providers: {
      "desktop-e2e": {
        baseUrl: "http://127.0.0.1:9999/v1",
        api: "openai-completions",
        apiKey: "placeholder",
        models: [{
          id: "desktop-model",
          name: "Modello desktop E2E",
          reasoning: false,
          input: ["text"],
          contextWindow: 32_000,
          maxTokens: 1_000,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        }],
      },
    },
  }));
  const manager = new SdkPiProviderManager({ agentDir: root, deviceId: "onair-test-device" });

  const providers = await manager.listProviders();

  assert.deepEqual(providers.find((provider) => provider.id === "desktop-e2e"), {
    id: "desktop-e2e",
    name: "desktop-e2e",
    authMethods: ["api_key"],
    models: [{ id: "desktop-model", name: "Modello desktop E2E" }],
  });
});

test("il login API key usa le interazioni pi e salva la credenziale nell'agent dir", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "onair-pi-providers-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const manager = new SdkPiProviderManager({ agentDir: root, deviceId: "onair-test-device" });
  const prompts: string[] = [];

  await manager.authenticate("openai", "api_key", {
    prompt: async (prompt) => {
      prompts.push(prompt.type);
      assert.equal(prompt.type, "secret");
      return "onair-test-api-key";
    },
    notify: () => {},
  });

  assert.deepEqual(prompts, ["secret"]);
  assert.deepEqual(readStoredCredential("openai", join(root, "auth.json")), {
    type: "api_key",
    key: "onair-test-api-key",
  });
});

test("un provider sconosciuto produce un errore condiviso senza registrare segreti", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "onair-pi-providers-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const manager = new SdkPiProviderManager({ agentDir: root, deviceId: "onair-test-device" });

  await assert.rejects(
    manager.authenticate("missing-provider", "api_key", {
      prompt: async () => "never-used",
      notify: () => {},
    }),
    (error: unknown) => error instanceof PiAdapterError && error.code === "provider_error",
  );
});
