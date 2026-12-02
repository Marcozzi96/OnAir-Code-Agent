import type { TailscaleConnection } from "@onair/server";

import type { DesktopServer } from "./application.ts";

export interface TailscaleCapableServer {
  readonly baseUrl: string;
  readonly pairingUrl: string;
  enableTailscaleHost(hostname: string): void;
  pairingUrlFor(origin: string): string;
  close(): Promise<void>;
}

export interface TailscaleProxy {
  enable(proxyTarget: string): Promise<TailscaleConnection>;
  disable(): Promise<void>;
}

export interface ExposedDesktopServer extends DesktopServer {
  readonly localPairingUrl: string;
  readonly tailscale: TailscaleConnection;
}

export async function exposeWithTailscale(
  server: TailscaleCapableServer,
  tailscale: TailscaleProxy,
): Promise<ExposedDesktopServer> {
  const connection = await tailscale.enable(server.baseUrl);
  if (connection.status === "ready" && connection.hostname !== undefined && connection.httpsUrl !== undefined) {
    server.enableTailscaleHost(connection.hostname);
  }
  return {
    pairingUrl: connection.httpsUrl === undefined
      ? server.pairingUrl
      : server.pairingUrlFor(connection.httpsUrl),
    localPairingUrl: server.pairingUrl,
    tailscale: connection,
    async close() {
      try {
        await tailscale.disable();
      } finally {
        await server.close();
      }
    },
  };
}
