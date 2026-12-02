import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { ChatMessage, CoreEvent, InteractionRequest, OnAirErrorCode } from "@onair/core";
import { SessionManager } from "@earendil-works/pi-coding-agent";

import {
  PiAdapterError,
  type PiAdapter,
  type PiResumeOptions,
  type PiSession,
  type PiSessionOptions,
  type PiSessionSummary,
} from "./index.ts";
import {
  ChildProcessPiRpcClient,
  type PiRpcClient,
  type PiRpcClientOptions,
} from "./rpc-transport.ts";

export interface PiSessionRecord extends PiSessionSummary {
  sessionFile: string;
}

export interface PiSessionCatalog {
  list(workspace: string): Promise<readonly PiSessionRecord[]>;
  find(sessionId: string): Promise<PiSessionRecord | undefined>;
}

export interface RpcPiAdapterOptions {
  cliPath?: string;
  nodePath?: string;
  agentDir?: string;
  sessionDir?: string;
  provider?: string;
  model?: string;
  args?: readonly string[];
  env?: Record<string, string>;
  clientFactory?: (options: PiRpcClientOptions) => PiRpcClient;
  catalog?: PiSessionCatalog;
}

interface FollowUpEntry {
  id: string;
  text: string;
}

interface ActiveMessage {
  id: string;
  role: "user" | "assistant";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function textContent(message: Record<string, unknown>): string {
  if (typeof message.content === "string") {
    return message.content;
  }
  if (!Array.isArray(message.content)) {
    return "";
  }
  return message.content
    .filter((block): block is Record<string, unknown> => isRecord(block))
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("");
}

function createdAt(message: Record<string, unknown>): string {
  return typeof message.timestamp === "number" && Number.isFinite(message.timestamp)
    ? new Date(message.timestamp).toISOString()
    : new Date(0).toISOString();
}

function responseData(response: Record<string, unknown>): Record<string, unknown> {
  if (response.success === false) {
    const message = typeof response.error === "string" ? response.error : "Comando pi rifiutato";
    const code: OnAirErrorCode = response.command === "prompt" || response.command === "steer"
      ? "session_busy"
      : "pi_unavailable";
    throw new PiAdapterError(code, message);
  }
  return isRecord(response.data) ? response.data : {};
}

function normalizeError(error: unknown): PiAdapterError {
  if (error instanceof PiAdapterError) {
    return error;
  }
  return new PiAdapterError(
    "pi_unavailable",
    error instanceof Error ? error.message : "Integrazione pi non disponibile",
  );
}

class SdkPiSessionCatalog implements PiSessionCatalog {
  readonly #sessionDir: string | undefined;

  constructor(sessionDir: string | undefined) {
    this.#sessionDir = sessionDir;
  }

  async list(workspace: string): Promise<readonly PiSessionRecord[]> {
    try {
      const sessions = await SessionManager.list(workspace, this.#sessionDir);
      return sessions.map((session) => ({
        sessionId: session.id,
        workspace: session.cwd,
        sessionFile: session.path,
        ...(session.name === undefined ? {} : { name: session.name }),
        firstMessage: session.firstMessage,
        createdAt: session.created.toISOString(),
        modifiedAt: session.modified.toISOString(),
      }));
    } catch (error) {
      throw normalizeError(error);
    }
  }

  async find(sessionId: string): Promise<PiSessionRecord | undefined> {
    try {
      const sessions = this.#sessionDir === undefined
        ? await SessionManager.listAll()
        : await SessionManager.listAll(this.#sessionDir);
      const session = sessions.find((candidate) => candidate.id === sessionId);
      if (session === undefined) {
        return undefined;
      }
      return {
        sessionId: session.id,
        workspace: session.cwd,
        sessionFile: session.path,
        ...(session.name === undefined ? {} : { name: session.name }),
        firstMessage: session.firstMessage,
        createdAt: session.created.toISOString(),
        modifiedAt: session.modified.toISOString(),
      };
    } catch (error) {
      throw normalizeError(error);
    }
  }
}

export class RpcPiSession implements PiSession {
  readonly workspace: string;
  sessionId = "";

  readonly #client: PiRpcClient;
  readonly #emit: (event: CoreEvent) => void;
  readonly #interactions = new Map<string, InteractionRequest>();
  readonly #followUps: FollowUpEntry[] = [];
  readonly #pendingFollowUps: FollowUpEntry[] = [];
  readonly #activeMessages = new Map<"user" | "assistant", ActiveMessage>();
  #messageCounter = 0;
  #closed = false;
  #crashed = false;
  #suppressQueueUpdates = false;
  #queueTail: Promise<void> = Promise.resolve();

  private constructor(client: PiRpcClient, workspace: string, emit: (event: CoreEvent) => void) {
    this.#client = client;
    this.workspace = workspace;
    this.#emit = emit;
    this.#client.onRecord((record) => this.#handleRecord(record));
    this.#client.onExit(() => {
      if (this.#closed || this.#crashed) {
        return;
      }
      this.#crashed = true;
      this.#emitError("pi_crashed", "Il processo pi è terminato in modo imprevisto", true);
    });
  }

  static async open(
    client: PiRpcClient,
    workspace: string,
    emit: (event: CoreEvent) => void,
    resumed = false,
  ): Promise<RpcPiSession> {
    const session = new RpcPiSession(client, workspace, emit);
    try {
      await client.start();
      const state = responseData(await client.request({ type: "get_state" }));
      if (typeof state.sessionId !== "string" || state.sessionId.length === 0) {
        throw new PiAdapterError("pi_unavailable", "pi non ha restituito un ID sessione valido");
      }
      session.sessionId = state.sessionId;
      if (resumed) {
        emit({ type: "session.resumed", sessionId: session.sessionId });
      }
      const data = responseData(await client.request({ type: "get_messages" }));
      const messages = Array.isArray(data.messages)
        ? data.messages.flatMap((message, index) => session.#historyMessage(message, index))
        : [];
      emit({
        type: "session.snapshot",
        snapshot: {
          sessionId: session.sessionId,
          workspace,
          phase: state.isStreaming === true ? "running" : "idle",
          messages,
          followUps: [],
          interaction: null,
        },
      });
      return session;
    } catch (error) {
      session.#closed = true;
      await client.close().catch(() => {});
      throw normalizeError(error);
    }
  }

  async sendPrompt(text: string): Promise<void> {
    this.#assertOpen();
    await this.#request({ type: "prompt", message: text });
  }

  async steer(text: string): Promise<void> {
    this.#assertOpen();
    await this.#request({ type: "steer", message: text });
  }

  async followUp(text: string): Promise<string> {
    this.#assertOpen();
    return this.#enqueueQueueOperation(async () => {
      this.#assertOpen();
      const followUp = { id: randomUUID(), text };
      this.#pendingFollowUps.push(followUp);
      try {
        await this.#request({ type: "follow_up", message: text });
        return followUp.id;
      } catch (error) {
        const index = this.#pendingFollowUps.indexOf(followUp);
        if (index >= 0) {
          this.#pendingFollowUps.splice(index, 1);
        }
        throw error;
      }
    });
  }

  async cancelFollowUp(followUpId: string): Promise<void> {
    this.#assertOpen();
    return this.#enqueueQueueOperation(async () => {
      this.#assertOpen();
      const target = this.#followUps.find((followUp) => followUp.id === followUpId);
      if (target === undefined) {
        throw new PiAdapterError("follow_up_not_found", `Follow-up sconosciuto: ${followUpId}`);
      }
      this.#suppressQueueUpdates = true;
      try {
        const data = await this.#request({ type: "clear_queue" });
        const steering = Array.isArray(data.steering) ? data.steering : [];
        const followUp = Array.isArray(data.followUp) ? data.followUp : [];
        if (!steering.every((text) => typeof text === "string") ||
            !followUp.every((text) => typeof text === "string")) {
          throw new PiAdapterError("pi_unavailable", "pi ha restituito una coda non valida");
        }
        for (const text of steering) {
          await this.#request({ type: "steer", message: text });
        }
        let removed = false;
        for (const text of followUp) {
          if (!removed && text === target.text) {
            removed = true;
            continue;
          }
          await this.#request({ type: "follow_up", message: text });
        }
        if (!removed) {
          throw new PiAdapterError("follow_up_not_found", `Follow-up non più presente: ${followUpId}`);
        }
        const index = this.#followUps.indexOf(target);
        this.#followUps.splice(index, 1);
        this.#emit({ type: "follow_up.cancelled", followUpId });
      } finally {
        this.#suppressQueueUpdates = false;
      }
    });
  }

  async stop(): Promise<void> {
    this.#assertOpen();
    await this.#request({ type: "abort" });
  }

  async respond(requestId: string, response: unknown): Promise<void> {
    this.#assertOpen();
    const request = this.#interactions.get(requestId);
    if (request === undefined) {
      throw new PiAdapterError("interaction_expired", `Richiesta interattiva non attiva: ${requestId}`);
    }
    if (!isRecord(response)) {
      throw new PiAdapterError("invalid_command", "Risposta interattiva non valida");
    }
    let rpcResponse: Record<string, unknown>;
    if (response.cancelled === true) {
      rpcResponse = { type: "extension_ui_response", id: requestId, cancelled: true };
    } else if (request.kind === "confirm" && typeof response.confirmed === "boolean") {
      rpcResponse = { type: "extension_ui_response", id: requestId, confirmed: response.confirmed };
    } else if (["select", "input", "editor"].includes(request.kind) && typeof response.value === "string") {
      rpcResponse = { type: "extension_ui_response", id: requestId, value: response.value };
    } else {
      throw new PiAdapterError("invalid_command", `Risposta non valida per ${request.kind}`);
    }
    await this.#client.respond(rpcResponse);
    this.#interactions.delete(requestId);
    this.#emit({ type: "interaction.resolved", requestId });
  }

  async close(): Promise<void> {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.#interactions.clear();
    await this.#client.close();
  }

  async #request(command: Record<string, unknown>): Promise<Record<string, unknown>> {
    try {
      return responseData(await this.#client.request(command));
    } catch (error) {
      throw normalizeError(error);
    }
  }

  #historyMessage(message: unknown, index: number): ChatMessage[] {
    if (!isRecord(message) || (message.role !== "user" && message.role !== "assistant")) {
      return [];
    }
    return [{
      id: `${this.sessionId}:history:${index}`,
      role: message.role,
      content: textContent(message),
      createdAt: createdAt(message),
    }];
  }

  #handleRecord(record: unknown): void {
    if (!isRecord(record) || typeof record.type !== "string" || this.#closed) {
      return;
    }
    if (record.type === "extension_ui_request") {
      this.#handleInteraction(record);
      return;
    }
    if (record.type === "message_start" || record.type === "message_end") {
      this.#handleMessage(record);
      return;
    }
    if (record.type === "message_update" && isRecord(record.assistantMessageEvent)) {
      const update = record.assistantMessageEvent;
      const active = this.#activeMessages.get("assistant");
      if (update.type === "text_delta" && typeof update.delta === "string" && active !== undefined) {
        this.#emit({ type: "message.delta", messageId: active.id, delta: update.delta });
      }
      return;
    }
    if (record.type === "queue_update" && !this.#suppressQueueUpdates) {
      this.#syncFollowUps(record.followUp);
      return;
    }
    if (record.type === "auto_retry_end" && record.success === false) {
      this.#emitError(
        "provider_error",
        typeof record.finalError === "string" ? record.finalError : "Tentativi del provider esauriti",
        true,
      );
      return;
    }
    if (record.type === "extension_error") {
      this.#emitError(
        "internal_error",
        typeof record.error === "string" ? record.error : "Errore in un'estensione di pi",
        false,
      );
    }
  }

  #handleMessage(record: Record<string, unknown>): void {
    if (!isRecord(record.message) || (record.message.role !== "user" && record.message.role !== "assistant")) {
      return;
    }
    const role = record.message.role;
    if (record.type === "message_start") {
      this.#messageCounter += 1;
      const active: ActiveMessage = { id: `${this.sessionId}:message:${this.#messageCounter}`, role };
      this.#activeMessages.set(role, active);
      this.#emit({
        type: "message.received",
        message: {
          id: active.id,
          role,
          content: textContent(record.message),
          createdAt: createdAt(record.message),
        },
      });
      return;
    }

    const active = this.#activeMessages.get(role) ?? {
      id: `${this.sessionId}:message:${++this.#messageCounter}`,
      role,
    };
    this.#activeMessages.delete(role);
    this.#emit({
      type: "message.completed",
      message: {
        id: active.id,
        role,
        content: textContent(record.message),
        createdAt: createdAt(record.message),
      },
    });
    if (role === "assistant" && record.message.stopReason === "error") {
      this.#emitError(
        "provider_error",
        typeof record.message.errorMessage === "string"
          ? record.message.errorMessage
          : "Il provider ha restituito un errore",
        true,
      );
    }
  }

  #handleInteraction(record: Record<string, unknown>): void {
    if (typeof record.id !== "string" || typeof record.method !== "string" ||
        !["select", "confirm", "input", "editor"].includes(record.method)) {
      return;
    }
    const { type: _type, id, ...payload } = record;
    const title = typeof record.title === "string" ? record.title : "Richiesta di pi";
    const message = typeof record.message === "string" ? record.message : undefined;
    const request: InteractionRequest = {
      id,
      kind: record.method,
      prompt: message === undefined ? title : `${title}\n${message}`,
      payload,
    };
    this.#interactions.set(id, request);
    this.#emit({ type: "interaction.requested", request });
  }

  #syncFollowUps(value: unknown): void {
    if (!Array.isArray(value) || !value.every((text) => typeof text === "string")) {
      return;
    }
    const previous = [...this.#followUps];
    const unusedPrevious = [...previous];
    const unusedPending = [...this.#pendingFollowUps];
    const next: FollowUpEntry[] = [];
    for (const text of value) {
      let entry = unusedPrevious.find((candidate) => candidate.text === text);
      if (entry !== undefined) {
        unusedPrevious.splice(unusedPrevious.indexOf(entry), 1);
      } else {
        entry = unusedPending.find((candidate) => candidate.text === text);
        if (entry !== undefined) {
          unusedPending.splice(unusedPending.indexOf(entry), 1);
        } else {
          entry = { id: randomUUID(), text };
        }
      }
      next.push(entry);
    }
    this.#followUps.splice(0, this.#followUps.length, ...next);
    this.#pendingFollowUps.splice(
      0,
      this.#pendingFollowUps.length,
      ...this.#pendingFollowUps.filter((entry) => unusedPending.includes(entry)),
    );
    for (const entry of previous) {
      if (!next.some((candidate) => candidate.id === entry.id)) {
        this.#emit({ type: "follow_up.cancelled", followUpId: entry.id });
      }
    }
    for (const entry of next) {
      if (!previous.some((candidate) => candidate.id === entry.id)) {
        this.#emit({ type: "follow_up.queued", followUp: entry });
      }
    }
  }

  #enqueueQueueOperation<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#queueTail.then(operation, operation);
    this.#queueTail = result.then(() => undefined, () => undefined);
    return result;
  }

  #emitError(code: OnAirErrorCode, message: string, retryable: boolean): void {
    this.#emit({ type: "session.error", error: { code, message, retryable } });
  }

  #assertOpen(): void {
    if (this.#closed) {
      throw new PiAdapterError("session_closed", "La sessione pi è chiusa");
    }
    if (this.#crashed) {
      throw new PiAdapterError("pi_crashed", "Il processo pi è terminato in modo imprevisto");
    }
  }
}

export class RpcPiAdapter implements PiAdapter {
  readonly #options: RpcPiAdapterOptions;
  readonly #catalog: PiSessionCatalog;

  constructor(options: RpcPiAdapterOptions = {}) {
    this.#options = options;
    this.#catalog = options.catalog ?? new SdkPiSessionCatalog(options.sessionDir);
  }

  async start(options: PiSessionOptions): Promise<PiSession> {
    const client = this.#createClient(options.workspace);
    return RpcPiSession.open(client, options.workspace, options.emit);
  }

  async resume(sessionId: string, options: PiResumeOptions): Promise<PiSession> {
    const record = await this.#catalog.find(sessionId);
    if (record === undefined) {
      throw new PiAdapterError("session_not_found", `Sessione pi sconosciuta: ${sessionId}`);
    }
    const client = this.#createClient(record.workspace, record.sessionFile);
    return RpcPiSession.open(client, record.workspace, options.emit, true);
  }

  async listSessions(workspace: string): Promise<readonly PiSessionSummary[]> {
    return this.#catalog.list(workspace);
  }

  #createClient(workspace: string, sessionFile?: string): PiRpcClient {
    const args = ["--mode", "rpc"];
    if (this.#options.agentDir !== undefined) {
      args.push("--agent-dir", this.#options.agentDir);
    }
    if (this.#options.sessionDir !== undefined) {
      args.push("--session-dir", this.#options.sessionDir);
    }
    if (this.#options.provider !== undefined) {
      args.push("--provider", this.#options.provider);
    }
    if (this.#options.model !== undefined) {
      args.push("--model", this.#options.model);
    }
    if (sessionFile !== undefined) {
      args.push("--session", sessionFile);
    }
    args.push(...this.#options.args ?? []);
    const clientOptions: PiRpcClientOptions = {
      cwd: workspace,
      args,
      cliPath: this.#options.cliPath ?? resolveDefaultPiCliPath(),
      ...(this.#options.nodePath === undefined ? {} : { nodePath: this.#options.nodePath }),
      ...(this.#options.env === undefined ? {} : { env: this.#options.env }),
    };
    return this.#options.clientFactory?.(clientOptions) ?? new ChildProcessPiRpcClient(clientOptions);
  }
}

export function resolveDefaultPiCliPath(): string {
  const sdkEntry = fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"));
  return join(dirname(sdkEntry), "bundle", "cli.js");
}
