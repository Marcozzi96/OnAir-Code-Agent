import assert from "node:assert/strict";
import test from "node:test";

import {
  ContractError,
  PROTOCOL_VERSION,
  parseClientCommand,
  type ClientCommand,
  type CoreEvent,
  type OnAirError,
} from "../src/index.ts";

const validCommands: readonly ClientCommand[] = [
  { type: "session.new", workspace: "C:/work/project" },
  { type: "session.resume", sessionId: "session-1" },
  { type: "prompt.send", text: "Implementa la feature" },
  { type: "prompt.steer", text: "Usa prima i test" },
  { type: "prompt.follow_up", text: "Aggiungi anche la documentazione" },
  { type: "prompt.stop" },
  { type: "follow_up.cancel", followUpId: "follow-up-1" },
  {
    type: "interaction.respond",
    requestId: "request-1",
    response: { approved: true },
  },
];

test("parseClientCommand accetta tutti i comandi del contratto", () => {
  for (const command of validCommands) {
    assert.deepStrictEqual(parseClientCommand(command), command);
  }
});

test("parseClientCommand richiede esplicitamente la risposta interattiva", () => {
  const command: ClientCommand = {
    type: "interaction.respond",
    requestId: "request-1",
    response: null,
  };

  assert.deepStrictEqual(parseClientCommand(command), command);
});

test("parseClientCommand rifiuta messaggi non validi", () => {
  const invalidCommands: readonly unknown[] = [
    null,
    [],
    {},
    { type: "unknown" },
    { type: "session.new", workspace: "   " },
    { type: "session.resume", sessionId: 42 },
    { type: "prompt.send" },
    { type: "prompt.steer", text: "" },
    { type: "prompt.follow_up", text: null },
    { type: "follow_up.cancel", followUpId: " " },
    { type: "interaction.respond", requestId: "request-1" },
  ];

  for (const command of invalidCommands) {
    assert.throws(
      () => parseClientCommand(command),
      (error: unknown) => {
        assert.ok(error instanceof ContractError);
        assert.equal(error.code, "invalid_command");
        return true;
      },
    );
  }
});

test("gli eventi e gli errori condivisi sono serializzabili in JSON", () => {
  const event: CoreEvent = {
    type: "session.snapshot",
    snapshot: {
      sessionId: "session-1",
      workspace: "C:/work/project",
      phase: "awaiting_response",
      messages: [
        {
          id: "message-1",
          role: "user",
          content: "Ciao",
          createdAt: "2026-12-02T10:00:00.000Z",
        },
      ],
      followUps: [],
      interaction: {
        id: "request-1",
        kind: "confirmation",
        prompt: "Posso continuare?",
        payload: { command: "npm test" },
      },
    },
  };
  const error: OnAirError = {
    code: "provider_error",
    message: "Provider non disponibile",
    retryable: true,
  };

  assert.equal(PROTOCOL_VERSION, 1);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(event)), event);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(error)), error);
});
