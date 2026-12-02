import { isAbsolute } from "node:path";

import type { ClientCommand, CoreEvent, SessionPhase, SessionSnapshot } from "@onair/core";
import {
  PiAdapterError,
  type PiAdapter,
  type PiSession,
  type PiSessionSummary,
} from "@onair/pi-adapter";

export class SessionCoordinator {
  readonly #adapter: PiAdapter;
  readonly #listeners = new Set<(event: CoreEvent) => void>();
  #active: PiSession | null = null;
  #snapshot: SessionSnapshot | null = null;
  #generation = 0;
  #closed = false;
  #tail: Promise<void> = Promise.resolve();

  constructor(adapter: PiAdapter) {
    this.#adapter = adapter;
  }

  get snapshot(): SessionSnapshot | null {
    return this.#snapshot;
  }

  subscribe(listener: (event: CoreEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  execute(command: ClientCommand): Promise<void> {
    return this.#enqueue(async () => {
      this.#assertOpen();
      switch (command.type) {
        case "session.new":
          await this.#start(command.workspace);
          return;
        case "session.resume":
          await this.#resume(command.sessionId);
          return;
        case "prompt.send":
          this.#setPhase("running");
          await this.#requireActive().sendPrompt(command.text);
          return;
        case "prompt.steer":
          this.#setPhase("running");
          await this.#requireActive().steer(command.text);
          return;
        case "prompt.follow_up": {
          const followUpId = await this.#requireActive().followUp(command.text);
          if (!this.#snapshot?.followUps.some((followUp) => followUp.id === followUpId)) {
            this.#emit({
              type: "follow_up.queued",
              followUp: { id: followUpId, text: command.text },
            });
          }
          return;
        }
        case "follow_up.cancel":
          await this.#requireActive().cancelFollowUp(command.followUpId);
          if (this.#snapshot?.followUps.some((followUp) => followUp.id === command.followUpId)) {
            this.#emit({ type: "follow_up.cancelled", followUpId: command.followUpId });
          }
          return;
        case "prompt.stop":
          await this.#requireActive().stop();
          this.#setPhase("idle");
          return;
        case "interaction.respond": {
          if (this.#snapshot?.interaction?.id !== command.requestId) {
            throw new PiAdapterError(
              "interaction_expired",
              `Richiesta interattiva non attiva: ${command.requestId}`,
            );
          }
          await this.#requireActive().respond(command.requestId, command.response);
          if (this.#snapshot.interaction?.id === command.requestId) {
            this.#emit({ type: "interaction.resolved", requestId: command.requestId });
          }
          return;
        }
      }
    });
  }

  listSessions(workspace: string): Promise<readonly PiSessionSummary[]> {
    this.#validateWorkspace(workspace);
    return this.#adapter.listSessions(workspace);
  }

  close(): Promise<void> {
    return this.#enqueue(async () => {
      if (this.#closed) {
        return;
      }
      this.#closed = true;
      this.#generation += 1;
      const active = this.#active;
      this.#active = null;
      this.#snapshot = null;
      await active?.close();
      this.#listeners.clear();
    });
  }

  async #start(workspace: string): Promise<void> {
    this.#validateWorkspace(workspace);
    const generation = await this.#replaceActive();
    const session = await this.#adapter.start({
      workspace,
      emit: (event) => {
        if (generation === this.#generation) {
          this.#emit(event);
        }
      },
    });
    this.#active = session;
    this.#ensureSnapshot(session);
  }

  async #resume(sessionId: string): Promise<void> {
    const generation = await this.#replaceActive();
    const session = await this.#adapter.resume(sessionId, {
      emit: (event) => {
        if (generation === this.#generation) {
          this.#emit(event);
        }
      },
    });
    this.#active = session;
    this.#ensureSnapshot(session);
  }

  async #replaceActive(): Promise<number> {
    const previous = this.#active;
    this.#active = null;
    this.#snapshot = null;
    this.#generation += 1;
    await previous?.close();
    return this.#generation;
  }

  #ensureSnapshot(session: PiSession): void {
    if (this.#snapshot?.sessionId === session.sessionId) {
      return;
    }
    this.#emit({
      type: "session.snapshot",
      snapshot: {
        sessionId: session.sessionId,
        workspace: session.workspace,
        phase: "idle",
        messages: [],
        followUps: [],
        interaction: null,
      },
    });
  }

  #requireActive(): PiSession {
    if (this.#active === null || this.#snapshot === null) {
      throw new PiAdapterError("invalid_command", "Nessuna sessione attiva");
    }
    return this.#active;
  }

  #setPhase(phase: SessionPhase): void {
    this.#requireActive();
    if (this.#snapshot?.phase !== phase) {
      this.#emit({
        type: "session.snapshot",
        snapshot: { ...this.#snapshot!, phase },
      });
    }
  }

  #emit(event: CoreEvent): void {
    this.#snapshot = reduceSnapshot(this.#snapshot, event);
    for (const listener of this.#listeners) {
      listener(event);
    }
  }

  #validateWorkspace(workspace: string): void {
    if (!isAbsolute(workspace) || workspace.includes("\0")) {
      throw new PiAdapterError("invalid_command", "Il workspace deve essere un percorso assoluto valido");
    }
  }

  #assertOpen(): void {
    if (this.#closed) {
      throw new PiAdapterError("session_closed", "Il coordinatore è chiuso");
    }
  }

  #enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#tail.then(operation, operation);
    this.#tail = result.then(() => undefined, () => undefined);
    return result;
  }
}

function reduceSnapshot(snapshot: SessionSnapshot | null, event: CoreEvent): SessionSnapshot | null {
  switch (event.type) {
    case "session.snapshot":
      return event.snapshot;
    case "session.resumed":
      return snapshot;
    case "message.received":
      if (snapshot === null || snapshot.messages.some((message) => message.id === event.message.id)) {
        return snapshot;
      }
      return {
        ...snapshot,
        phase: "running",
        messages: [...snapshot.messages, event.message],
      };
    case "message.delta":
      if (snapshot === null) {
        return snapshot;
      }
      return {
        ...snapshot,
        phase: "running",
        messages: snapshot.messages.map((message) => message.id === event.messageId
          ? { ...message, content: message.content + event.delta }
          : message),
      };
    case "message.completed":
      if (snapshot === null) {
        return snapshot;
      }
      return {
        ...snapshot,
        phase: event.message.role === "assistant"
          ? snapshot.interaction === null ? "idle" : "awaiting_response"
          : snapshot.phase,
        messages: snapshot.messages.some((message) => message.id === event.message.id)
          ? snapshot.messages.map((message) => message.id === event.message.id ? event.message : message)
          : [...snapshot.messages, event.message],
      };
    case "follow_up.queued":
      if (snapshot === null || snapshot.followUps.some((followUp) => followUp.id === event.followUp.id)) {
        return snapshot;
      }
      return { ...snapshot, followUps: [...snapshot.followUps, event.followUp] };
    case "follow_up.cancelled":
      return snapshot === null ? null : {
        ...snapshot,
        followUps: snapshot.followUps.filter((followUp) => followUp.id !== event.followUpId),
      };
    case "interaction.requested":
      return snapshot === null ? null : {
        ...snapshot,
        phase: "awaiting_response",
        interaction: event.request,
      };
    case "interaction.resolved":
      return snapshot === null || snapshot.interaction?.id !== event.requestId ? snapshot : {
        ...snapshot,
        phase: "running",
        interaction: null,
      };
    case "session.error":
      return snapshot === null ? null : { ...snapshot, phase: "error" };
  }
}
