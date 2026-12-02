import assert from "node:assert/strict";
import test from "node:test";

import type { CoreEvent, SessionSnapshot } from "@onair/core";

import { reduceSessionSnapshot } from "../src/session-state.ts";

const snapshot: SessionSnapshot = {
  sessionId: "session-1",
  workspace: "/workspace",
  phase: "idle",
  messages: [],
  followUps: [],
  interaction: null,
};

function reduce(events: readonly CoreEvent[]): SessionSnapshot | null {
  return events.reduce<SessionSnapshot | null>(reduceSessionSnapshot, snapshot);
}

test("lo stato web ricostruisce messaggi e streaming senza duplicati", () => {
  const message = { id: "message-1", role: "assistant" as const, content: "", createdAt: "2026-12-02T10:00:00.000Z" };
  const result = reduce([
    { type: "message.received", message },
    { type: "message.received", message },
    { type: "message.delta", messageId: "message-1", delta: "Ciao" },
    { type: "message.delta", messageId: "message-1", delta: " mondo" },
    { type: "message.completed", message: { ...message, content: "Ciao mondo" } },
  ]);

  assert.equal(result?.phase, "idle");
  assert.equal(result?.messages.length, 1);
  assert.equal(result?.messages[0]?.content, "Ciao mondo");
});

test("lo stato web sincronizza coda e richieste interattive", () => {
  const queued = reduce([
    { type: "follow_up.queued", followUp: { id: "follow-up-1", text: "Continua" } },
  ]);
  assert.deepEqual(queued?.followUps, [{ id: "follow-up-1", text: "Continua" }]);

  const waiting = reduceSessionSnapshot(queued, {
    type: "interaction.requested",
    request: { id: "request-1", kind: "confirm", prompt: "Procedere?" },
  });
  assert.equal(waiting?.phase, "awaiting_response");
  assert.equal(waiting?.interaction?.id, "request-1");

  const resolved = reduce([
    { type: "interaction.requested", request: { id: "request-1", kind: "confirm", prompt: "Procedere?" } },
    { type: "interaction.resolved", requestId: "request-1" },
    { type: "follow_up.cancelled", followUpId: "follow-up-1" },
  ]);
  assert.equal(resolved?.interaction, null);
  assert.deepEqual(resolved?.followUps, []);
});

test("uno snapshot ricevuto dopo una riconnessione sostituisce lo stato parziale", () => {
  const restored: SessionSnapshot = {
    ...snapshot,
    messages: [{ id: "saved", role: "user", content: "Salvato", createdAt: "2026-12-02T10:00:00.000Z" }],
  };
  const result = reduceSessionSnapshot(snapshot, { type: "session.snapshot", snapshot: restored });

  assert.deepEqual(result, restored);
});
