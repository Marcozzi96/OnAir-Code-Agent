import assert from "node:assert/strict";
import test from "node:test";

import type { CoreEvent } from "@onair/core";
import {
  PiAdapterError,
  RpcPiAdapter,
  type PiRpcClient,
  type PiRpcClientOptions,
  type PiSessionCatalog,
  type PiSessionRecord,
} from "../src/index.ts";

class FakeRpcClient implements PiRpcClient {
  readonly commands: Array<Record<string, unknown>> = [];
  readonly responses: Array<Record<string, unknown>> = [];
  readonly options: PiRpcClientOptions;
  closed = false;

  #recordListener: ((record: unknown) => void) | undefined;
  #exitListener: (() => void) | undefined;

  constructor(options: PiRpcClientOptions) {
    this.options = options;
  }

  async start(): Promise<void> {}

  async request(command: Record<string, unknown>): Promise<Record<string, unknown>> {
    this.commands.push(command);
    switch (command.type) {
      case "get_state":
        return {
          type: "response",
          command: "get_state",
          success: true,
          data: { sessionId: "pi-session", isStreaming: false },
        };
      case "get_messages":
        return {
          type: "response",
          command: "get_messages",
          success: true,
          data: {
            messages: [
              { role: "user", content: "Messaggio salvato", timestamp: 1_700_000_000_000 },
            ],
          },
        };
      case "clear_queue":
        return {
          type: "response",
          command: "clear_queue",
          success: true,
          data: { steering: ["Mantieni steer"], followUp: ["Primo follow-up", "Secondo follow-up"] },
        };
      case "prompt":
      case "steer":
      case "follow_up":
        return {
          type: "response",
          command: command.type,
          success: true,
          data: { disposition: command.type === "prompt" ? "started" : "queued" },
        };
      case "abort":
        return { type: "response", command: "abort", success: true };
      default:
        throw new Error(`Comando fake inatteso: ${String(command.type)}`);
    }
  }

  async respond(response: Record<string, unknown>): Promise<void> {
    this.responses.push(response);
  }

  onRecord(listener: (record: unknown) => void): () => void {
    this.#recordListener = listener;
    return () => {
      this.#recordListener = undefined;
    };
  }

  onExit(listener: () => void): () => void {
    this.#exitListener = listener;
    return () => {
      this.#exitListener = undefined;
    };
  }

  async close(): Promise<void> {
    this.closed = true;
  }

  emit(record: unknown): void {
    this.#recordListener?.(record);
  }

  crash(): void {
    this.#exitListener?.();
  }
}

function createHarness(catalog?: PiSessionCatalog) {
  const clients: FakeRpcClient[] = [];
  const events: CoreEvent[] = [];
  const adapter = new RpcPiAdapter({
    ...(catalog === undefined ? {} : { catalog }),
    clientFactory: (options) => {
      const client = new FakeRpcClient(options);
      clients.push(client);
      return client;
    },
  });
  return { adapter, clients, events };
}

function assistantMessage(content: string, stopReason = "stop") {
  return {
    role: "assistant",
    content: [{ type: "text", text: content }],
    timestamp: 1_700_000_000_100,
    stopReason,
    ...(stopReason === "error" ? { errorMessage: "Provider non raggiungibile" } : {}),
  };
}

test("l'adapter RPC crea lo snapshot e normalizza lo streaming testuale", async () => {
  const { adapter, clients, events } = createHarness();
  const session = await adapter.start({
    workspace: "C:/work/project",
    emit: (event) => events.push(event),
  });
  const client = clients[0];
  assert.ok(client);

  assert.equal(session.sessionId, "pi-session");
  assert.equal(session.workspace, "C:/work/project");
  assert.deepEqual(events[0], {
    type: "session.snapshot",
    snapshot: {
      sessionId: "pi-session",
      workspace: "C:/work/project",
      phase: "idle",
      messages: [
        {
          id: "pi-session:history:0",
          role: "user",
          content: "Messaggio salvato",
          createdAt: "2023-11-14T22:13:20.000Z",
        },
      ],
      followUps: [],
      interaction: null,
    },
  });

  await session.sendPrompt("Rispondi");
  client.emit({ type: "message_start", message: assistantMessage("", "pending") });
  client.emit({
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Ciao" },
  });
  client.emit({
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: " mondo" },
  });
  client.emit({ type: "message_end", message: assistantMessage("Ciao mondo") });

  assert.deepEqual(client.commands[2], { type: "prompt", message: "Rispondi" });
  const deltas = events.filter((event) => event.type === "message.delta");
  assert.deepEqual(deltas.map((event) => event.delta), ["Ciao", " mondo"]);
  assert.equal(new Set(deltas.map((event) => event.messageId)).size, 1);
  const completed = events.find((event) => event.type === "message.completed");
  assert.deepEqual(completed, {
    type: "message.completed",
    message: {
      id: deltas[0]?.messageId,
      role: "assistant",
      content: "Ciao mondo",
      createdAt: "2023-11-14T22:13:20.100Z",
    },
  });
});

test("steer, stop e follow-up usano i comandi RPC e sincronizzano la coda", async () => {
  const { adapter, clients, events } = createHarness();
  const session = await adapter.start({ workspace: "C:/work/project", emit: (event) => events.push(event) });
  const client = clients[0];
  assert.ok(client);

  await session.steer("Cambia direzione");
  const firstId = await session.followUp("Primo follow-up");
  const secondId = await session.followUp("Secondo follow-up");
  client.emit({
    type: "queue_update",
    steering: [],
    followUp: ["Primo follow-up", "Secondo follow-up"],
  });
  await session.stop();

  assert.ok(client.commands.some((command) => command.type === "steer" && command.message === "Cambia direzione"));
  assert.ok(client.commands.some((command) => command.type === "abort"));
  assert.deepEqual(
    events.filter((event) => event.type === "follow_up.queued"),
    [
      { type: "follow_up.queued", followUp: { id: firstId, text: "Primo follow-up" } },
      { type: "follow_up.queued", followUp: { id: secondId, text: "Secondo follow-up" } },
    ],
  );
});

test("la cancellazione di un follow-up preserva gli altri elementi e gli steer", async () => {
  const { adapter, clients, events } = createHarness();
  const session = await adapter.start({ workspace: "C:/work/project", emit: (event) => events.push(event) });
  const client = clients[0];
  assert.ok(client);

  const firstId = await session.followUp("Primo follow-up");
  const secondId = await session.followUp("Secondo follow-up");
  client.emit({
    type: "queue_update",
    steering: ["Mantieni steer"],
    followUp: ["Primo follow-up", "Secondo follow-up"],
  });
  await session.cancelFollowUp(firstId);

  const clearIndex = client.commands.findIndex((command) => command.type === "clear_queue");
  assert.ok(clearIndex >= 0);
  assert.deepEqual(client.commands.slice(clearIndex + 1), [
    { type: "steer", message: "Mantieni steer" },
    { type: "follow_up", message: "Secondo follow-up" },
  ]);
  assert.deepEqual(events.filter((event) => event.type === "follow_up.cancelled"), [
    { type: "follow_up.cancelled", followUpId: firstId },
  ]);
  assert.equal(secondId === firstId, false);
  await assert.rejects(session.cancelFollowUp("missing"), (error: unknown) => {
    assert.ok(error instanceof PiAdapterError);
    assert.equal(error.code, "follow_up_not_found");
    return true;
  });
});

test("le richieste interattive native vengono inoltrate e risolte una sola volta", async () => {
  const { adapter, clients, events } = createHarness();
  const session = await adapter.start({ workspace: "C:/work/project", emit: (event) => events.push(event) });
  const client = clients[0];
  assert.ok(client);

  client.emit({
    type: "extension_ui_request",
    id: "request-1",
    method: "confirm",
    title: "Autorizzazione",
    message: "Posso continuare?",
  });
  await session.respond("request-1", { confirmed: true });

  assert.deepEqual(events.find((event) => event.type === "interaction.requested"), {
    type: "interaction.requested",
    request: {
      id: "request-1",
      kind: "confirm",
      prompt: "Autorizzazione\nPosso continuare?",
      payload: { method: "confirm", title: "Autorizzazione", message: "Posso continuare?" },
    },
  });
  assert.deepEqual(client.responses, [
    { type: "extension_ui_response", id: "request-1", confirmed: true },
  ]);
  assert.deepEqual(events.at(-1), { type: "interaction.resolved", requestId: "request-1" });
  await assert.rejects(session.respond("request-1", { confirmed: true }), (error: unknown) => {
    assert.ok(error instanceof PiAdapterError);
    assert.equal(error.code, "interaction_expired");
    return true;
  });
  await assert.rejects(session.respond("request-1", { value: "non valido" }), (error: unknown) => {
    assert.ok(error instanceof PiAdapterError);
    assert.equal(error.code, "interaction_expired");
    return true;
  });
});

test("errori provider, crash e chiusura diventano errori di dominio", async () => {
  const { adapter, clients, events } = createHarness();
  const session = await adapter.start({ workspace: "C:/work/project", emit: (event) => events.push(event) });
  const client = clients[0];
  assert.ok(client);

  client.emit({ type: "message_start", message: assistantMessage("", "pending") });
  client.emit({ type: "message_end", message: assistantMessage("", "error") });
  assert.deepEqual(events.find((event) => event.type === "session.error"), {
    type: "session.error",
    error: {
      code: "provider_error",
      message: "Provider non raggiungibile",
      retryable: true,
    },
  });

  client.crash();
  assert.deepEqual(events.at(-1), {
    type: "session.error",
    error: { code: "pi_crashed", message: "Il processo pi è terminato in modo imprevisto", retryable: true },
  });
  await assert.rejects(session.sendPrompt("Dopo il crash"), (error: unknown) => {
    assert.ok(error instanceof PiAdapterError);
    assert.equal(error.code, "pi_crashed");
    return true;
  });

  const second = await adapter.start({ workspace: "C:/work/project", emit: (event) => events.push(event) });
  await second.close();
  await second.close();
  assert.equal(clients[1]?.closed, true);
  await assert.rejects(second.stop(), (error: unknown) => {
    assert.ok(error instanceof PiAdapterError);
    assert.equal(error.code, "session_closed");
    return true;
  });
});

test("elenca e riprende soltanto sessioni lineari del workspace", async () => {
  const record: PiSessionRecord = {
    sessionId: "pi-session",
    workspace: "C:/work/project",
    sessionFile: "C:/sessions/pi-session.jsonl",
    name: "Conversazione",
    firstMessage: "Messaggio salvato",
    createdAt: "2023-11-14T22:13:20.000Z",
    modifiedAt: "2023-11-14T22:13:21.000Z",
  };
  const catalog: PiSessionCatalog = {
    async list(workspace) {
      return workspace === record.workspace ? [record] : [];
    },
    async find(sessionId) {
      return sessionId === record.sessionId ? record : undefined;
    },
  };
  const { adapter, clients, events } = createHarness(catalog);

  assert.deepEqual(await adapter.listSessions(record.workspace), [record]);
  assert.deepEqual(await adapter.listSessions("C:/work/other"), []);
  const session = await adapter.resume(record.sessionId, { emit: (event) => events.push(event) });
  assert.equal(session.workspace, record.workspace);
  assert.equal(clients[0]?.options.cwd, record.workspace);
  assert.ok(clients[0]?.options.args.includes(record.sessionFile));
  assert.equal(events[0]?.type, "session.resumed");
  assert.equal(events[1]?.type, "session.snapshot");

  await assert.rejects(adapter.resume("missing", { emit: () => {} }), (error: unknown) => {
    assert.ok(error instanceof PiAdapterError);
    assert.equal(error.code, "session_not_found");
    return true;
  });
});
