export const PROTOCOL_VERSION = 1 as const;

export type SessionPhase = "idle" | "running" | "awaiting_response" | "error";

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: string;
}

export interface FollowUp {
  id: string;
  text: string;
}

export interface InteractionRequest {
  id: string;
  kind: string;
  prompt: string;
  payload?: unknown;
}

export interface SessionSnapshot {
  sessionId: string;
  workspace: string;
  phase: SessionPhase;
  messages: readonly ChatMessage[];
  followUps: readonly FollowUp[];
  interaction: InteractionRequest | null;
}

export type ClientCommand =
  | { type: "session.new"; workspace: string }
  | { type: "session.resume"; sessionId: string }
  | { type: "prompt.send"; text: string }
  | { type: "prompt.steer"; text: string }
  | { type: "prompt.follow_up"; text: string }
  | { type: "prompt.stop" }
  | { type: "follow_up.cancel"; followUpId: string }
  | { type: "interaction.respond"; requestId: string; response: unknown };

export type CoreEvent =
  | { type: "session.snapshot"; snapshot: SessionSnapshot }
  | { type: "session.resumed"; sessionId: string }
  | { type: "message.received"; message: ChatMessage }
  | { type: "message.delta"; messageId: string; delta: string }
  | { type: "message.completed"; message: ChatMessage }
  | { type: "follow_up.queued"; followUp: FollowUp }
  | { type: "follow_up.cancelled"; followUpId: string }
  | { type: "interaction.requested"; request: InteractionRequest }
  | { type: "interaction.resolved"; requestId: string }
  | { type: "session.error"; error: OnAirError };

export type OnAirErrorCode =
  | "invalid_command"
  | "session_not_found"
  | "session_busy"
  | "session_closed"
  | "pi_unavailable"
  | "pi_crashed"
  | "provider_error"
  | "interaction_expired"
  | "follow_up_not_found"
  | "internal_error";

export interface OnAirError {
  code: OnAirErrorCode;
  message: string;
  retryable: boolean;
}

export class ContractError extends Error {
  readonly code = "invalid_command" as const;

  constructor(message: string) {
    super(message);
    this.name = "ContractError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireNonEmptyString(value: unknown, field: string): void {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ContractError(`${field} deve essere una stringa non vuota`);
  }
}

export function parseClientCommand(input: unknown): ClientCommand {
  if (!isRecord(input) || typeof input.type !== "string") {
    throw new ContractError("Comando non valido");
  }

  switch (input.type) {
    case "session.new":
      requireNonEmptyString(input.workspace, "workspace");
      break;
    case "session.resume":
      requireNonEmptyString(input.sessionId, "sessionId");
      break;
    case "prompt.send":
    case "prompt.steer":
    case "prompt.follow_up":
      requireNonEmptyString(input.text, "text");
      break;
    case "prompt.stop":
      break;
    case "follow_up.cancel":
      requireNonEmptyString(input.followUpId, "followUpId");
      break;
    case "interaction.respond":
      requireNonEmptyString(input.requestId, "requestId");
      if (!Object.hasOwn(input, "response")) {
        throw new ContractError("response è obbligatoria");
      }
      break;
    default:
      throw new ContractError("Tipo di comando sconosciuto");
  }

  return input as ClientCommand;
}
