import assert from "node:assert/strict";
import test from "node:test";

import type { CoreEvent } from "@onair/core";
import { PiAdapterError } from "../src/index.ts";
import { FakePiAdapter } from "../src/testing.ts";

test("il fake crea sessioni distinte e le elenca per workspace", async () => {
  const adapter = new FakePiAdapter();
  const first = await adapter.start({ workspace: "C:/work/one", emit: () => {} });
  const second = await adapter.start({ workspace: "C:/work/one", emit: () => {} });
  await adapter.start({ workspace: "C:/work/two", emit: () => {} });

  assert.notEqual(first.sessionId, second.sessionId);
  assert.deepStrictEqual(await adapter.listSessions("C:/work/one"), [
    { sessionId: first.sessionId, workspace: "C:/work/one" },
    { sessionId: second.sessionId, workspace: "C:/work/one" },
  ]);
});

test("il fake registra i comandi e restituisce ID follow-up deterministici", async () => {
  const adapter = new FakePiAdapter();
  const session = await adapter.start({ workspace: "C:/work/one", emit: () => {} });

  await session.sendPrompt("Primo prompt");
  await session.steer("Correggi la direzione");
  const followUpId = await session.followUp("Prossimo passaggio");
  await session.cancelFollowUp(followUpId);
  await session.stop();
  await session.respond("request-1", { approved: true });

  assert.equal(followUpId, "follow-up-1");
  assert.deepStrictEqual(session.calls, [
    { type: "sendPrompt", text: "Primo prompt" },
    { type: "steer", text: "Correggi la direzione" },
    { type: "followUp", text: "Prossimo passaggio" },
    { type: "cancelFollowUp", followUpId: "follow-up-1" },
    { type: "stop" },
    { type: "respond", requestId: "request-1", response: { approved: true } },
  ]);
});

test("il fake inoltra soltanto gli eventi scelti dal test", async () => {
  const received: CoreEvent[] = [];
  const adapter = new FakePiAdapter();
  const session = await adapter.start({
    workspace: "C:/work/one",
    emit: (event) => received.push(event),
  });
  const event: CoreEvent = {
    type: "message.delta",
    messageId: "message-1",
    delta: "Risposta parziale",
  };

  await session.sendPrompt("Ciao");
  assert.deepStrictEqual(received, []);

  session.emit(event);
  assert.deepStrictEqual(received, [event]);
});

test("il fake riprende una sessione esistente con un nuovo listener", async () => {
  const adapter = new FakePiAdapter();
  const original = await adapter.start({ workspace: "C:/work/one", emit: () => {} });
  const received: CoreEvent[] = [];

  const resumed = await adapter.resume(original.sessionId, {
    emit: (event) => received.push(event),
  });
  const event: CoreEvent = { type: "session.resumed", sessionId: original.sessionId };
  resumed.emit(event);

  assert.equal(resumed.sessionId, original.sessionId);
  assert.equal(resumed.workspace, original.workspace);
  assert.deepStrictEqual(received, [event]);
  await assert.rejects(adapter.resume("missing", { emit: () => {} }), (error: unknown) => {
    assert.ok(error instanceof PiAdapterError);
    assert.equal(error.code, "session_not_found");
    return true;
  });
});

test("il fake rifiuta operazioni su una sessione chiusa", async () => {
  const adapter = new FakePiAdapter();
  const session = await adapter.start({ workspace: "C:/work/one", emit: () => {} });

  await session.close();
  await session.close();

  await assert.rejects(session.sendPrompt("Ciao"), (error: unknown) => {
    assert.ok(error instanceof PiAdapterError);
    assert.equal(error.code, "session_closed");
    return true;
  });
  assert.deepStrictEqual(session.calls, [{ type: "close" }]);
});
