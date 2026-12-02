import assert from "node:assert/strict";
import test from "node:test";

import type { TailscaleConnection } from "@onair/server";

import { exposeWithTailscale, type TailscaleCapableServer, type TailscaleProxy } from "../src/tailscale-server.ts";

function connection(status: TailscaleConnection["status"]): TailscaleConnection {
  return status === "ready"
    ? {
        status,
        hostname: "desktop.example.ts.net",
        httpsUrl: "https://desktop.example.ts.net",
        diagnostic: "HTTPS Tailscale attivo; accesso limitato alla tailnet.",
      }
    : { status, diagnostic: "Uso HTTP locale." };
}

function harness(status: TailscaleConnection["status"]) {
  const hosts: string[] = [];
  const calls: string[] = [];
  const server: TailscaleCapableServer = {
    baseUrl: "http://127.0.0.1:4100",
    pairingUrl: "http://127.0.0.1:4100/pair?token=local-token",
    enableTailscaleHost(hostname) {
      hosts.push(hostname);
    },
    pairingUrlFor(origin) {
      return `${origin}/pair?token=https-token`;
    },
    async close() {
      calls.push("server.close");
    },
  };
  const tailscale: TailscaleProxy = {
    async enable(target) {
      calls.push(`enable:${target}`);
      return connection(status);
    },
    async disable() {
      calls.push("tailscale.disable");
    },
  };
  return { server, tailscale, hosts, calls };
}

test("la dashboard preferisce URL HTTPS e conserva il fallback locale", async () => {
  const { server, tailscale, hosts, calls } = harness("ready");

  const exposed = await exposeWithTailscale(server, tailscale);

  assert.equal(exposed.pairingUrl, "https://desktop.example.ts.net/pair?token=https-token");
  assert.equal(exposed.localPairingUrl, server.pairingUrl);
  assert.equal(exposed.tailscale.status, "ready");
  assert.deepEqual(hosts, ["desktop.example.ts.net"]);
  await exposed.close();
  assert.deepEqual(calls, ["enable:http://127.0.0.1:4100", "tailscale.disable", "server.close"]);
});

test("senza HTTPS la dashboard conserva l'URL locale e la diagnostica", async () => {
  const { server, tailscale, hosts, calls } = harness("https_unavailable");

  const exposed = await exposeWithTailscale(server, tailscale);

  assert.equal(exposed.pairingUrl, server.pairingUrl);
  assert.equal(exposed.tailscale.status, "https_unavailable");
  assert.deepEqual(hosts, []);
  await exposed.close();
  assert.deepEqual(calls, ["enable:http://127.0.0.1:4100", "tailscale.disable", "server.close"]);
});

test("la chiusura arresta il server anche se la rimozione del proxy fallisce", async () => {
  const { server, tailscale, calls } = harness("ready");
  tailscale.disable = async () => {
    calls.push("tailscale.disable");
    throw new Error("Tailscale non risponde");
  };
  const exposed = await exposeWithTailscale(server, tailscale);

  await assert.rejects(exposed.close(), /Tailscale non risponde/);
  assert.deepEqual(calls.at(-1), "server.close");
});
