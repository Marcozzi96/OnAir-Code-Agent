import type { CoreEvent, OnAirErrorCode } from "@onair/core";

export interface PiSessionSummary {
  sessionId: string;
  workspace: string;
  name?: string;
  firstMessage?: string;
  createdAt?: string;
  modifiedAt?: string;
}

export interface PiSessionOptions {
  workspace: string;
  emit: (event: CoreEvent) => void;
}

export interface PiResumeOptions {
  emit: (event: CoreEvent) => void;
}

export interface PiSession {
  readonly sessionId: string;
  readonly workspace: string;
  sendPrompt(text: string): Promise<void>;
  steer(text: string): Promise<void>;
  followUp(text: string): Promise<string>;
  cancelFollowUp(followUpId: string): Promise<void>;
  stop(): Promise<void>;
  respond(requestId: string, response: unknown): Promise<void>;
  close(): Promise<void>;
}

export interface PiAdapter {
  start(options: PiSessionOptions): Promise<PiSession>;
  resume(sessionId: string, options: PiResumeOptions): Promise<PiSession>;
  listSessions(workspace: string): Promise<readonly PiSessionSummary[]>;
}

export class PiAdapterError extends Error {
  readonly code: OnAirErrorCode;

  constructor(code: OnAirErrorCode, message: string) {
    super(message);
    this.name = "PiAdapterError";
    this.code = code;
  }
}

export * from "./rpc-transport.ts";
export * from "./rpc-adapter.ts";
export * from "./provider-manager.ts";
