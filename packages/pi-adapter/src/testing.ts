import type { CoreEvent } from "@onair/core";

import {
  PiAdapterError,
  type PiAdapter,
  type PiResumeOptions,
  type PiSession,
  type PiSessionOptions,
  type PiSessionSummary,
} from "./index.ts";

export type PiSessionCall =
  | { type: "sendPrompt"; text: string }
  | { type: "steer"; text: string }
  | { type: "followUp"; text: string }
  | { type: "cancelFollowUp"; followUpId: string }
  | { type: "stop" }
  | { type: "respond"; requestId: string; response: unknown }
  | { type: "close" };

export class FakePiSession implements PiSession {
  readonly calls: PiSessionCall[] = [];
  #closed = false;
  #followUpCounter = 0;
  readonly #emit: (event: CoreEvent) => void;
  readonly sessionId: string;
  readonly workspace: string;

  constructor(sessionId: string, workspace: string, emit: (event: CoreEvent) => void) {
    this.sessionId = sessionId;
    this.workspace = workspace;
    this.#emit = emit;
  }

  async sendPrompt(text: string): Promise<void> {
    this.#assertOpen();
    this.calls.push({ type: "sendPrompt", text });
  }

  async steer(text: string): Promise<void> {
    this.#assertOpen();
    this.calls.push({ type: "steer", text });
  }

  async followUp(text: string): Promise<string> {
    this.#assertOpen();
    this.calls.push({ type: "followUp", text });
    this.#followUpCounter += 1;
    return `follow-up-${this.#followUpCounter}`;
  }

  async cancelFollowUp(followUpId: string): Promise<void> {
    this.#assertOpen();
    this.calls.push({ type: "cancelFollowUp", followUpId });
  }

  async stop(): Promise<void> {
    this.#assertOpen();
    this.calls.push({ type: "stop" });
  }

  async respond(requestId: string, response: unknown): Promise<void> {
    this.#assertOpen();
    this.calls.push({ type: "respond", requestId, response });
  }

  async close(): Promise<void> {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.calls.push({ type: "close" });
  }

  emit(event: CoreEvent): void {
    this.#emit(event);
  }

  #assertOpen(): void {
    if (this.#closed) {
      throw new PiAdapterError("session_closed", "La sessione fake è chiusa");
    }
  }
}

export class FakePiAdapter implements PiAdapter {
  readonly #sessions = new Map<string, PiSessionSummary>();
  #sessionCounter = 0;

  async start(options: PiSessionOptions): Promise<FakePiSession> {
    this.#sessionCounter += 1;
    const sessionId = `session-${this.#sessionCounter}`;
    this.#sessions.set(sessionId, { sessionId, workspace: options.workspace });
    return new FakePiSession(sessionId, options.workspace, options.emit);
  }

  async resume(sessionId: string, options: PiResumeOptions): Promise<FakePiSession> {
    const summary = this.#sessions.get(sessionId);
    if (summary === undefined) {
      throw new PiAdapterError("session_not_found", `Sessione fake sconosciuta: ${sessionId}`);
    }
    return new FakePiSession(summary.sessionId, summary.workspace, options.emit);
  }

  async listSessions(workspace: string): Promise<readonly PiSessionSummary[]> {
    return [...this.#sessions.values()].filter((session) => session.workspace === workspace);
  }
}
