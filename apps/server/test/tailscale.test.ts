import assert from "node:assert/strict";
import test from "node:test";

import { TailscaleService, type TailscaleCommand } from "../src/tailscale.ts";

class FakeTailscaleRunner {
  readonly commands: TailscaleCommand[] = [];
  status = JSON.stringify({
    BackendState: "Running",
    Self: { DNSName: "desktop.example.ts.net." },
  });
  serveError: Error | undefined;
  statusError: Error | undefined;

  async run(command: TailscaleCommand): Promise<{ stdout: string; stderr: string }> {
    this.commands.push(command);
    if (command.args[0] === "status") {
      if (this.statusError !== undefined) {
        throw this.statusError;
      }
      return { stdout: this.status, stderr: "" };
    }
    if (this.serveError !== undefined) {
      throw this.serveError;
    }
    return { stdout: "", stderr: "" };
  }
}

test("Tailscale assente non blocca il fallback HTTP", async () => {
  const runner = new FakeTailscaleRunner();
  runner.statusError = Object.assign(new Error("not found"), { code: "ENOENT" });
  const service = new TailscaleService({ runner });

  const connection = await service.enable("http://127.0.0.1:4100");

  assert.equal(connection.status, "unavailable");
  assert.equal(connection.httpsUrl, undefined);
  assert.match(connection.diagnostic, /Tailscale non disponibile/);
  assert.deepEqual(runner.commands.map((command) => command.args), [["status", "--json"]]);
});

test("Tailscale fermo o non autenticato restituisce una diagnostica senza configurare il proxy", async () => {
  const runner = new FakeTailscaleRunner();
  runner.status = JSON.stringify({ BackendState: "NeedsLogin", Self: {} });
  const service = new TailscaleService({ runner });

  const connection = await service.enable("http://127.0.0.1:4100");

  assert.equal(connection.status, "stopped");
  assert.match(connection.diagnostic, /non è connesso/);
  assert.equal(runner.commands.length, 1);
});

test("Tailscale connesso configura soltanto HTTPS serve e restituisce l'URL della tailnet", async () => {
  const runner = new FakeTailscaleRunner();
  const service = new TailscaleService({ runner, executable: "tailscale-test" });

  const connection = await service.enable("http://127.0.0.1:4100");

  assert.deepEqual(connection, {
    status: "ready",
    hostname: "desktop.example.ts.net",
    httpsUrl: "https://desktop.example.ts.net",
    diagnostic: "HTTPS Tailscale attivo; accesso limitato alla tailnet.",
  });
  assert.deepEqual(runner.commands, [
    { executable: "tailscale-test", args: ["status", "--json"] },
    {
      executable: "tailscale-test",
      args: ["serve", "--bg", "--https=443", "http://127.0.0.1:4100"],
    },
  ]);
  assert.ok(runner.commands.every((command) => !command.args.includes("funnel")));

  await service.disable();
  await service.disable();
  assert.deepEqual(runner.commands.at(-1)?.args, ["serve", "--https=443", "off"]);
});

test("un errore di configurazione HTTPS produce diagnostica e mantiene disponibile il fallback", async () => {
  const runner = new FakeTailscaleRunner();
  runner.serveError = new Error("HTTPS non abilitato nella tailnet");
  const service = new TailscaleService({ runner });

  const connection = await service.enable("http://127.0.0.1:4100");

  assert.equal(connection.status, "https_unavailable");
  assert.equal(connection.hostname, "desktop.example.ts.net");
  assert.equal(connection.httpsUrl, undefined);
  assert.match(connection.diagnostic, /HTTPS Tailscale non configurato/);
  await service.disable();
  assert.equal(runner.commands.some((command) => command.args.includes("off")), false);
});

test("il target del proxy deve essere un URL HTTP loopback", async () => {
  const service = new TailscaleService({ runner: new FakeTailscaleRunner() });

  await assert.rejects(service.enable("https://example.com"), /loopback/);
});
