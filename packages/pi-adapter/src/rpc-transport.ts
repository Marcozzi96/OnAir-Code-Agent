import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { StringDecoder } from "node:string_decoder";

import { PiAdapterError } from "./index.ts";

export interface PiRpcClientOptions {
  cwd: string;
  args: readonly string[];
  cliPath?: string;
  nodePath?: string;
  env?: Record<string, string>;
}

export interface PiRpcClient {
  start(): Promise<void>;
  request(command: Record<string, unknown>): Promise<Record<string, unknown>>;
  respond(response: Record<string, unknown>): Promise<void>;
  onRecord(listener: (record: unknown) => void): () => void;
  onExit(listener: () => void): () => void;
  close(): Promise<void>;
}

interface PendingRequest {
  resolve: (record: Record<string, unknown>) => void;
  reject: (error: Error) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class ChildProcessPiRpcClient implements PiRpcClient {
  readonly #options: PiRpcClientOptions;
  readonly #recordListeners = new Set<(record: unknown) => void>();
  readonly #exitListeners = new Set<() => void>();
  readonly #pending = new Map<string, PendingRequest>();
  #child: ChildProcessWithoutNullStreams | null = null;
  #closing = false;

  constructor(options: PiRpcClientOptions) {
    this.#options = options;
  }

  async start(): Promise<void> {
    if (this.#child !== null) {
      throw new PiAdapterError("session_busy", "Il processo pi è già avviato");
    }
    if (this.#options.cliPath === undefined) {
      throw new PiAdapterError("pi_unavailable", "Percorso CLI di pi non configurato");
    }

    const child = spawn(this.#options.nodePath ?? process.execPath, [
      this.#options.cliPath,
      ...this.#options.args,
    ], {
      cwd: this.#options.cwd,
      env: { ...process.env, ...this.#options.env },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.#child = child;
    child.stderr.resume();
    child.once("error", (error) => {
      this.#rejectPending(new PiAdapterError("pi_unavailable", `Impossibile avviare pi: ${error.message}`));
    });
    child.once("exit", () => {
      if (this.#child !== child) {
        return;
      }
      this.#child = null;
      const expected = this.#closing;
      this.#rejectPending(expected
        ? new PiAdapterError("session_closed", "La sessione pi è chiusa")
        : new PiAdapterError("pi_crashed", "Il processo pi è terminato in modo imprevisto"));
      if (!expected) {
        for (const listener of [...this.#exitListeners]) {
          listener();
        }
      }
    });
    child.stdin.on("error", () => {
      if (!this.#closing) {
        this.#rejectPending(new PiAdapterError("pi_crashed", "Il canale di controllo di pi non è disponibile"));
      }
    });

    const decoder = new StringDecoder("utf8");
    let buffer = "";
    child.stdout.on("data", (chunk: Buffer) => {
      buffer += decoder.write(chunk);
      this.#consumeLines(buffer, (remaining) => {
        buffer = remaining;
      });
    });
    child.stdout.on("end", () => {
      buffer += decoder.end();
      if (buffer.length > 0) {
        this.#handleLine(buffer.replace(/\r$/, ""));
        buffer = "";
      }
    });
  }

  async request(command: Record<string, unknown>): Promise<Record<string, unknown>> {
    const child = this.#requireChild();
    const id = randomUUID();
    const response = new Promise<Record<string, unknown>>((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
    });
    try {
      await this.#write(child, { ...command, id });
    } catch (error) {
      this.#pending.delete(id);
      throw error;
    }
    return response;
  }

  async respond(response: Record<string, unknown>): Promise<void> {
    await this.#write(this.#requireChild(), response);
  }

  onRecord(listener: (record: unknown) => void): () => void {
    this.#recordListeners.add(listener);
    return () => this.#recordListeners.delete(listener);
  }

  onExit(listener: () => void): () => void {
    this.#exitListeners.add(listener);
    return () => this.#exitListeners.delete(listener);
  }

  async close(): Promise<void> {
    const child = this.#child;
    if (child === null) {
      return;
    }
    this.#closing = true;
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    child.stdin.end();
    const graceful = setTimeout(() => child.kill("SIGTERM"), 5_000);
    await Promise.race([
      exited,
      new Promise<void>((resolve) => setTimeout(resolve, 10_000)),
    ]);
    clearTimeout(graceful);
    if (this.#child === child) {
      child.kill("SIGKILL");
      await exited;
    }
  }

  #requireChild(): ChildProcessWithoutNullStreams {
    if (this.#closing) {
      throw new PiAdapterError("session_closed", "La sessione pi è chiusa");
    }
    if (this.#child === null) {
      throw new PiAdapterError("pi_crashed", "Il processo pi non è disponibile");
    }
    return this.#child;
  }

  async #write(child: ChildProcessWithoutNullStreams, record: Record<string, unknown>): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const canContinue = child.stdin.write(`${JSON.stringify(record)}\n`, "utf8", (error) => {
        if (error !== null && error !== undefined) {
          reject(new PiAdapterError("pi_crashed", "Impossibile comunicare con il processo pi"));
        }
      });
      if (canContinue) {
        resolve();
        return;
      }
      const onDrain = () => {
        child.stdin.off("error", onError);
        resolve();
      };
      const onError = () => {
        child.stdin.off("drain", onDrain);
        reject(new PiAdapterError("pi_crashed", "Impossibile comunicare con il processo pi"));
      };
      child.stdin.once("drain", onDrain);
      child.stdin.once("error", onError);
    });
  }

  #consumeLines(buffer: string, update: (remaining: string) => void): void {
    let remaining = buffer;
    let newline = remaining.indexOf("\n");
    while (newline >= 0) {
      const line = remaining.slice(0, newline).replace(/\r$/, "");
      remaining = remaining.slice(newline + 1);
      if (line.length > 0) {
        this.#handleLine(line);
      }
      newline = remaining.indexOf("\n");
    }
    update(remaining);
  }

  #handleLine(line: string): void {
    try {
      const parsed: unknown = JSON.parse(line);
      if (!isRecord(parsed)) {
        return;
      }
      if (parsed.type === "response" && typeof parsed.id === "string") {
        const pending = this.#pending.get(parsed.id);
        if (pending !== undefined) {
          this.#pending.delete(parsed.id);
          pending.resolve(parsed);
          return;
        }
      }
      for (const listener of [...this.#recordListeners]) {
        listener(parsed);
      }
    } catch {
      return;
    }
  }

  #rejectPending(error: PiAdapterError): void {
    for (const pending of this.#pending.values()) {
      pending.reject(error);
    }
    this.#pending.clear();
  }
}
