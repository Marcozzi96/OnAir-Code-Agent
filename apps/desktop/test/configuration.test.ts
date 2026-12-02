import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { DesktopConfigurationStore, isCompleteConfiguration } from "../src/configuration.ts";

test("la configurazione iniziale genera un device ID senza creare credenziali", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "onair-desktop-config-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new DesktopConfigurationStore(join(root, "settings.json"));

  const configuration = await store.load();

  assert.equal(configuration.version, 1);
  assert.ok(configuration.deviceId.length > 20);
  assert.equal(isCompleteConfiguration(configuration), false);
});

test("la configurazione conserva solo device ID, workspace, provider e modello", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "onair-desktop-config-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const filePath = join(root, "settings.json");
  const store = new DesktopConfigurationStore(filePath);
  const initial = await store.load();
  const configuration = {
    ...initial,
    workspace: root,
    provider: "openai",
    model: "gpt-test",
  };

  await store.save(configuration);

  assert.deepEqual(await store.load(), configuration);
  assert.equal(isCompleteConfiguration(configuration), true);
  const serialized = await readFile(filePath, "utf8");
  assert.equal(Object.hasOwn(JSON.parse(serialized), "apiKey"), false);
  assert.equal(serialized.includes("secret"), false);
});

test("una configurazione malformata viene rifiutata senza avviare i servizi", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "onair-desktop-config-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new DesktopConfigurationStore(join(root, "settings.json"));
  const configuration = await store.load();

  await assert.rejects(
    store.save({ ...configuration, workspace: "relative/path", provider: "openai", model: "gpt-test" }),
    /workspace.*assoluto/i,
  );
});
