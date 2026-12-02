import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface TailscaleCommand {
  executable: string;
  args: readonly string[];
}

export interface TailscaleCommandRunner {
  run(command: TailscaleCommand): Promise<{ stdout: string; stderr: string }>;
}

export interface TailscaleServiceOptions {
  executable?: string;
  runner?: TailscaleCommandRunner;
}

export type TailscaleStatus = "unavailable" | "stopped" | "https_unavailable" | "ready";

export interface TailscaleConnection {
  status: TailscaleStatus;
  diagnostic: string;
  hostname?: string;
  httpsUrl?: string;
}

class ProcessTailscaleRunner implements TailscaleCommandRunner {
  async run(command: TailscaleCommand): Promise<{ stdout: string; stderr: string }> {
    const result = await execFileAsync(command.executable, [...command.args], {
      encoding: "utf8",
      timeout: 10_000,
      windowsHide: true,
    });
    return { stdout: result.stdout, stderr: result.stderr };
  }
}

export class TailscaleService {
  readonly #executable: string;
  readonly #runner: TailscaleCommandRunner;
  #enabled = false;

  constructor(options: TailscaleServiceOptions = {}) {
    this.#executable = options.executable ?? process.env.ONAIR_TAILSCALE_PATH ?? "tailscale";
    this.#runner = options.runner ?? new ProcessTailscaleRunner();
  }

  async enable(proxyTarget: string): Promise<TailscaleConnection> {
    assertLoopbackTarget(proxyTarget);
    let detected: TailscaleConnection;
    try {
      detected = await this.#detect();
    } catch (error) {
      return {
        status: errorCode(error) === "ENOENT" ? "unavailable" : "stopped",
        diagnostic: errorCode(error) === "ENOENT"
          ? "Tailscale non disponibile; uso HTTP locale."
          : `Tailscale non raggiungibile; uso HTTP locale. ${errorMessage(error)}`,
      };
    }
    if (detected.status !== "ready") {
      return detected;
    }
    try {
      await this.#runner.run({
        executable: this.#executable,
        args: ["serve", "--bg", "--https=443", proxyTarget],
      });
      this.#enabled = true;
      return {
        ...detected,
        diagnostic: "HTTPS Tailscale attivo; accesso limitato alla tailnet.",
      };
    } catch (error) {
      return {
        status: "https_unavailable",
        ...(detected.hostname === undefined ? {} : { hostname: detected.hostname }),
        diagnostic: `HTTPS Tailscale non configurato; uso HTTP locale. ${errorMessage(error)}`,
      };
    }
  }

  async disable(): Promise<void> {
    if (!this.#enabled) {
      return;
    }
    await this.#runner.run({
      executable: this.#executable,
      args: ["serve", "--https=443", "off"],
    });
    this.#enabled = false;
  }

  async #detect(): Promise<TailscaleConnection> {
    const { stdout } = await this.#runner.run({
      executable: this.#executable,
      args: ["status", "--json"],
    });
    const status = JSON.parse(stdout) as {
      BackendState?: unknown;
      Self?: { DNSName?: unknown };
    };
    const hostname = typeof status.Self?.DNSName === "string"
      ? status.Self.DNSName.replace(/\.$/, "")
      : "";
    if (status.BackendState !== "Running" || hostname.length === 0) {
      return {
        status: "stopped",
        diagnostic: "Tailscale non è connesso; accedi a Tailscale oppure usa HTTP locale.",
      };
    }
    return {
      status: "ready",
      hostname,
      httpsUrl: `https://${hostname}`,
      diagnostic: "Tailscale connesso.",
    };
  }
}

function assertLoopbackTarget(value: string): void {
  const url = new URL(value);
  const hostname = url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname;
  if (url.protocol !== "http:" || !["127.0.0.1", "::1", "localhost"].includes(hostname)) {
    throw new Error("Il proxy Tailscale richiede un target HTTP loopback");
  }
}

function errorCode(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error
    ? (error as { code: unknown }).code
    : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
