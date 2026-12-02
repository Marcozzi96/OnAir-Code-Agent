import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  FakePiAdapter,
} from "@onair/pi-adapter/testing";
import type {
  PiAdapter,
  PiProviderDescriptor,
  PiProviderManager,
  PiProviderTestOptions,
} from "@onair/pi-adapter";

import { DesktopApplication, type DesktopServer } from "../src/application.ts";
import { DesktopConfigurationStore } from "../src/configuration.ts";

const providers: readonly PiProviderDescriptor[] = [{
  id: "test-provider",
  name: "Provider di test",
  authMethods: ["api_key"],
  models: [{ id: "test-model", name: "Modello di test" }],
}];

class FakeProviderManager implements PiProviderManager {
  readonly adapter = new FakePiAdapter();
  readonly tests: PiProviderTestOptions[] = [];
  failTest = false;

  async listProviders(): Promise<readonly PiProviderDescriptor[]> {
    return providers;
  }

  async authenticate(): Promise<void> {}

  async testProvider(options: PiProviderTestOptions): Promise<void> {
    this.tests.push(options);
    if (this.failTest) {
      throw new Error("Provider non raggiungibile");
    }
  }

  createAdapter(): PiAdapter {
    return this.adapter;
  }
}

async function createHarness(t: test.TestContext) {
  const root = await mkdtemp(join(tmpdir(), "onair-desktop-app-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const providerManager = new FakeProviderManager();
  const store = new DesktopConfigurationStore(join(root, "settings.json"));
  const servers: Array<DesktopServer & { closeCalls: number }> = [];
  const application = new DesktopApplication({
    configurationStore: store,
    providerManager,
    createServer: () => {
      const id = servers.length + 1;
      const server = {
        pairingUrl: `http://127.0.0.1:${4100 + id}/pair?token=token-${id}`,
        localPairingUrl: `http://127.0.0.1:${4100 + id}/pair?token=token-${id}`,
        tailscale: { status: "unavailable" as const, diagnostic: "Tailscale non disponibile; uso HTTP locale." },
        closeCalls: 0,
        async close() {
          this.closeCalls += 1;
        },
      };
      servers.push(server);
      return server;
    },
    generateQrCode: async (text) => `data:image/png;base64,${Buffer.from(text).toString("base64")}`,
  });
  t.after(() => application.stop());
  return { application, providerManager, root, servers, store };
}

test("il primo avvio mostra i provider senza avviare il server", async (t) => {
  const { application, servers } = await createHarness(t);

  await application.initialize();

  const state = application.state;
  assert.equal(state.phase, "setup");
  assert.deepEqual(state.providers, providers);
  assert.equal(servers.length, 0);
});

test("il server parte soltanto dopo il test funzionale e la configurazione viene salvata", async (t) => {
  const { application, providerManager, root, servers, store } = await createHarness(t);
  await application.initialize();

  await application.start({ workspace: root, provider: "test-provider", model: "test-model" });

  const state = application.state;
  assert.equal(state.phase, "ready");
  assert.equal(providerManager.tests.length, 1);
  assert.deepEqual(providerManager.tests[0], { workspace: root, provider: "test-provider", model: "test-model" });
  assert.equal(servers.length, 1);
  assert.equal(state.pairingUrl, servers[0]?.pairingUrl);
  assert.equal(state.localPairingUrl, servers[0]?.localPairingUrl);
  assert.equal(state.tailscale?.status, "unavailable");
  assert.match(state.tailscale?.diagnostic ?? "", /HTTP locale/);
  assert.match(state.qrCode ?? "", /^data:image\/png;base64,/);
  assert.equal((await store.load()).workspace, root);
});

test("un test provider fallito lascia la procedura guidata aperta e recuperabile", async (t) => {
  const { application, providerManager, root, servers } = await createHarness(t);
  await application.initialize();
  providerManager.failTest = true;

  await assert.rejects(
    application.start({ workspace: root, provider: "test-provider", model: "test-model" }),
    /Provider non raggiungibile/,
  );

  assert.equal(application.state.phase, "setup");
  assert.match(application.state.error ?? "", /Provider non raggiungibile/);
  assert.equal(servers.length, 0);
  providerManager.failTest = false;
  await application.start({ workspace: root, provider: "test-provider", model: "test-model" });
  assert.equal(application.state.phase, "ready");
});

test("il riavvio chiude il server precedente e genera un nuovo pairing URL", async (t) => {
  const { application, root, servers } = await createHarness(t);
  await application.initialize();
  const selection = { workspace: root, provider: "test-provider", model: "test-model" };
  await application.start(selection);
  const firstUrl = application.state.pairingUrl;

  await application.restart();

  assert.equal(servers[0]?.closeCalls, 1);
  assert.equal(servers.length, 2);
  assert.notEqual(application.state.pairingUrl, firstUrl);
  await application.stop();
  await application.stop();
  assert.equal(servers[1]?.closeCalls, 1);
});

test("una configurazione completa viene verificata e avviata automaticamente al riavvio", async (t) => {
  const { application, root, store } = await createHarness(t);
  await application.initialize();
  await application.start({ workspace: root, provider: "test-provider", model: "test-model" });
  await application.stop();

  const providerManager = new FakeProviderManager();
  const restarted = new DesktopApplication({
    configurationStore: store,
    providerManager,
    createServer: () => ({ pairingUrl: "http://127.0.0.1:4200/pair?token=new", close: async () => {} }),
    generateQrCode: async () => "data:image/png;base64,AA==",
  });
  t.after(() => restarted.stop());

  await restarted.initialize();

  assert.equal(restarted.state.phase, "ready");
  assert.equal(providerManager.tests.length, 1);
  assert.equal(restarted.state.pairingUrl, "http://127.0.0.1:4200/pair?token=new");
});
