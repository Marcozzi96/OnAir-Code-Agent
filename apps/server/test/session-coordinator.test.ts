import assert from "node:assert/strict";
import test from "node:test";

import type { CoreEvent } from "@onair/core";
import { PiAdapterError } from "@onair/pi-adapter";
import { FakePiAdapter, type FakePiSession } from "@onair/pi-adapter/testing";

import { SessionCoordinator } from "../src/session-coordinator.ts";

test("il coordinatore condivide una sessione e riduce streaming, coda e richieste native", async () => {
  const adapter = new FakePiAdapter();
  let session: FakePiSession | undefined;
  const start = adapter.start.bind(adapter);
  adapter.start = async (options) => {
    session = await start(options);
    return session;
  };
  const coordinator = new SessionCoordinator(adapter);
  const received: CoreEvent[] = [];
  coordinator.subscribe((event) => received.push(event));

  await coordinator.execute({ type: "session.new", workspace: process.cwd() });
  assert.ok(session);
  assert.equal(coordinator.snapshot?.phase, "idle");

  await coordinator.execute({ type: "prompt.send", text: "Ciao" });
  assert.equal(coordinator.snapshot?.phase, "running");
  assert.ok(session.calls.some((call) => call.type === "sendPrompt"));

  await coordinator.execute({ type: "prompt.follow_up", text: "Poi i test" });
  assert.deepStrictEqual(coordinator.snapshot?.followUps, [
    { id: "follow-up-1", text: "Poi i test" },
  ]);
  await coordinator.execute({ type: "follow_up.cancel", followUpId: "follow-up-1" });
  assert.deepStrictEqual(coordinator.snapshot?.followUps, []);

  session.emit({
    type: "message.received",
    message: { id: "message-1", role: "assistant", content: "", createdAt: "2026-12-02T10:00:00.000Z" },
  });
  session.emit({ type: "message.delta", messageId: "message-1", delta: "Risposta" });
  session.emit({
    type: "message.completed",
    message: {
      id: "message-1",
      role: "assistant",
      content: "Risposta completa",
      createdAt: "2026-12-02T10:00:00.000Z",
    },
  });
  assert.equal(coordinator.snapshot?.messages[0]?.content, "Risposta completa");
  assert.equal(coordinator.snapshot?.phase, "idle");

  session.emit({
    type: "interaction.requested",
    request: { id: "request-1", kind: "confirm", prompt: "Continuare?" },
  });
  assert.equal(coordinator.snapshot?.phase, "awaiting_response");
  await coordinator.execute({
    type: "interaction.respond",
    requestId: "request-1",
    response: { confirmed: true },
  });
  assert.equal(coordinator.snapshot?.interaction, null);
  assert.ok(received.some((event) => event.type === "interaction.resolved"));

  await assert.rejects(
    coordinator.execute({
      type: "interaction.respond",
      requestId: "request-1",
      response: { confirmed: true },
    }),
    (error: unknown) => {
      assert.ok(error instanceof PiAdapterError);
      assert.equal(error.code, "interaction_expired");
      return true;
    },
  );

  session.emit({
    type: "session.error",
    error: { code: "provider_error", message: "Provider non disponibile", retryable: true },
  });
  assert.equal(coordinator.snapshot?.phase, "error");
  await coordinator.close();
});

test("una nuova sessione o ripresa chiude quella precedente e ignora i suoi eventi tardivi", async () => {
  const adapter = new FakePiAdapter();
  const sessions: FakePiSession[] = [];
  const start = adapter.start.bind(adapter);
  adapter.start = async (options) => {
    const session = await start(options);
    sessions.push(session);
    return session;
  };
  const coordinator = new SessionCoordinator(adapter);
  await coordinator.execute({ type: "session.new", workspace: process.cwd() });
  const first = sessions[0]!;
  const firstId = first.sessionId;

  await coordinator.execute({ type: "session.new", workspace: process.cwd() });
  const secondId = coordinator.snapshot!.sessionId;
  assert.notEqual(firstId, secondId);
  assert.ok(first.calls.some((call) => call.type === "close"));

  first.emit({
    type: "message.received",
    message: { id: "late", role: "assistant", content: "Tardivo", createdAt: "2026-12-02T10:00:00.000Z" },
  });
  assert.deepStrictEqual(coordinator.snapshot?.messages, []);

  await coordinator.execute({ type: "session.resume", sessionId: firstId });
  assert.equal(coordinator.snapshot?.sessionId, firstId);
  assert.equal(coordinator.snapshot?.workspace, process.cwd());
  await coordinator.close();
});

test("il coordinatore convalida workspace e comandi che richiedono una sessione", async () => {
  const coordinator = new SessionCoordinator(new FakePiAdapter());

  for (const command of [
    { type: "session.new", workspace: "relative/path" },
    { type: "prompt.send", text: "Ciao" },
    { type: "prompt.stop" },
  ] as const) {
    await assert.rejects(coordinator.execute(command), (error: unknown) => {
      assert.ok(error instanceof PiAdapterError);
      assert.equal(error.code, "invalid_command");
      return true;
    });
  }
  await coordinator.close();
});
