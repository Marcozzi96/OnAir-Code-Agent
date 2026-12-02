import assert from "node:assert/strict";
import { request, type IncomingHttpHeaders } from "node:http";
import test from "node:test";

import type { CoreEvent } from "@onair/core";
import { FakePiAdapter, type FakePiSession } from "@onair/pi-adapter/testing";
import { WebSocket } from "ws";

import { OnAirServer, ServerStartError } from "../src/index.ts";

async function startServer(t: test.TestContext, adapter = new FakePiAdapter()): Promise<OnAirServer> {
  const server = new OnAirServer({ adapter });
  await server.listen();
  t.after(() => server.close());
  return server;
}

async function pair(server: OnAirServer): Promise<string> {
  const response = await fetch(`${server.baseUrl}/pair?token=${encodeURIComponent(server.pairingToken)}`, {
    redirect: "manual",
  });
  assert.equal(response.status, 302);
  const cookie = response.headers.get("set-cookie")?.split(";", 1)[0];
  assert.ok(cookie);
  return cookie;
}

function requestWithHeaders(
  url: string,
  headers: Record<string, string>,
): Promise<{ status: number; headers: IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const outgoing = request(url, { headers }, (response) => {
      response.resume();
      response.on("end", () => resolve({ status: response.statusCode ?? 0, headers: response.headers }));
    });
    outgoing.once("error", reject);
    outgoing.end();
  });
}

async function openClient(server: OnAirServer, cookie: string): Promise<WebSocket> {
  const socket = new WebSocket(`${server.webSocketUrl}/ws`, {
    headers: { cookie },
    origin: server.baseUrl,
  });
  await new Promise<void>((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  socket.on("error", () => {});
  return socket;
}

class EventReader {
  readonly #events: CoreEvent[] = [];
  readonly #history: string[] = [];
  readonly #waiters: ((event: CoreEvent) => void)[] = [];

  constructor(socket: WebSocket) {
    socket.on("message", (data) => {
      const event = JSON.parse(data.toString()) as CoreEvent;
      this.#history.push(event.type);
      const waiter = this.#waiters.shift();
      if (waiter === undefined) {
        this.#events.push(event);
      } else {
        waiter(event);
      }
    });
  }

  next(): Promise<CoreEvent> {
    const event = this.#events.shift();
    if (event !== undefined) {
      return Promise.resolve(event);
    }
    return new Promise<CoreEvent>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(
        `Timeout in attesa di un evento WebSocket; ricevuti: ${this.#history.join(", ")}`,
      )), 2_000);
      this.#waiters.push((received) => {
        clearTimeout(timer);
        resolve(received);
      });
    });
  }
}

test("il pairing usa un cookie associato e rimuove il token con un redirect", async (t) => {
  const server = await startServer(t);
  const other = new OnAirServer({ adapter: new FakePiAdapter() });
  assert.equal(server.host, "127.0.0.1");
  assert.ok(server.pairingToken.length >= 32);
  assert.notEqual(server.pairingToken, other.pairingToken);

  assert.equal((await fetch(`${server.baseUrl}/api/session`)).status, 401);
  assert.equal((await fetch(`${server.baseUrl}/pair?token=wrong`, { redirect: "manual" })).status, 403);

  const cookie = await pair(server);
  const paired = await fetch(`${server.baseUrl}/pair?token=${encodeURIComponent(server.pairingToken)}`, {
    redirect: "manual",
  });
  assert.equal(paired.headers.get("location"), "/");
  const setCookie = paired.headers.get("set-cookie")!;
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Strict/i);

  const response = await fetch(`${server.baseUrl}/api/session`, {
    headers: { cookie, origin: server.baseUrl },
  });
  assert.equal(response.status, 200);
  assert.deepStrictEqual(await response.json(), { snapshot: null });
  assert.equal((await fetch(`${server.baseUrl}/api/session`, {
    headers: { cookie, origin: "https://evil.example" },
  })).status, 403);

  const restarted = await startServer(t);
  assert.equal((await fetch(`${restarted.baseUrl}/api/session`, {
    headers: { cookie, origin: restarted.baseUrl },
  })).status, 401);
  assert.equal((await fetch(
    `${restarted.baseUrl}/pair?token=${encodeURIComponent(server.pairingToken)}`,
    { redirect: "manual" },
  )).status, 403);
});

test("il pairing tramite Tailscale accetta l'origine HTTPS e imposta un cookie Secure", async (t) => {
  const server = await startServer(t);
  server.enableTailscaleHost("desktop.example.ts.net");

  const pairingUrl = server.pairingUrlFor("https://desktop.example.ts.net");
  assert.equal(
    pairingUrl,
    `https://desktop.example.ts.net/pair?token=${encodeURIComponent(server.pairingToken)}`,
  );
  const headers = {
    host: "desktop.example.ts.net",
    origin: "https://desktop.example.ts.net",
  };
  const response = await requestWithHeaders(
    `${server.baseUrl}/pair?token=${encodeURIComponent(server.pairingToken)}`,
    headers,
  );

  assert.equal(response.status, 302);
  const setCookie = response.headers["set-cookie"]?.[0];
  assert.ok(setCookie);
  assert.match(setCookie, /Secure/i);
  const cookie = setCookie.split(";", 1)[0]!;
  const session = await requestWithHeaders(`${server.baseUrl}/api/session`, { ...headers, cookie });
  assert.equal(session.status, 200);
});

test("il binding locale segnala un conflitto di porta senza sostituire il server attivo", async (t) => {
  const first = await startServer(t);
  const second = new OnAirServer({
    adapter: new FakePiAdapter(),
    host: first.host,
    port: first.port,
  });

  await assert.rejects(second.listen(), (error: unknown) => {
    assert.ok(error instanceof ServerStartError);
    assert.equal(error.code, "port_in_use");
    return true;
  });
  assert.equal((await fetch(`${first.baseUrl}/api/session`)).status, 401);
});

test("più client WebSocket condividono comandi, streaming, coda, stop e richieste native", async (t) => {
  const adapter = new FakePiAdapter();
  let activeSession: FakePiSession | undefined;
  const start = adapter.start.bind(adapter);
  adapter.start = async (options) => {
    activeSession = await start(options);
    return activeSession;
  };
  const server = await startServer(t, adapter);
  const [cookieA, cookieB] = await Promise.all([pair(server), pair(server)]);
  const clientA = await openClient(server, cookieA);
  const clientB = await openClient(server, cookieB);
  t.after(() => {
    clientA.close();
    clientB.close();
  });
  const eventsA = new EventReader(clientA);
  const eventsB = new EventReader(clientB);

  clientA.send(JSON.stringify({ type: "session.new", workspace: process.cwd() }));
  const [snapshotA, snapshotB] = await Promise.all([eventsA.next(), eventsB.next()]);
  assert.equal(snapshotA.type, "session.snapshot");
  assert.deepStrictEqual(snapshotA, snapshotB);
  assert.ok(activeSession);

  clientB.send(JSON.stringify({ type: "prompt.send", text: "Ciao" }));
  assert.deepStrictEqual(await eventsA.next(), await eventsB.next());
  assert.ok(activeSession.calls.some((call) => call.type === "sendPrompt"));

  clientB.send(JSON.stringify({ type: "prompt.stop" }));
  assert.deepStrictEqual(await eventsA.next(), await eventsB.next());
  clientB.send(JSON.stringify({ type: "prompt.steer", text: "Prima scrivi i test" }));
  assert.deepStrictEqual(await eventsA.next(), await eventsB.next());
  assert.ok(activeSession.calls.some((call) => call.type === "steer"));

  clientB.send(JSON.stringify({ type: "prompt.follow_up", text: "Aggiungi i test" }));
  const [queuedA, queuedB] = await Promise.all([eventsA.next(), eventsB.next()]);
  assert.deepStrictEqual(queuedA, queuedB);
  assert.equal(queuedA.type, "follow_up.queued");
  if (queuedA.type !== "follow_up.queued") {
    assert.fail("Evento follow_up.queued atteso");
  }

  clientA.send(JSON.stringify({ type: "follow_up.cancel", followUpId: queuedA.followUp.id }));
  assert.deepStrictEqual(await eventsA.next(), await eventsB.next());

  activeSession.emit({
    type: "message.received",
    message: { id: "message-1", role: "assistant", content: "", createdAt: "2026-12-02T10:00:00.000Z" },
  });
  assert.deepStrictEqual(await eventsA.next(), await eventsB.next());
  activeSession.emit({ type: "message.delta", messageId: "message-1", delta: "Parziale" });
  assert.deepStrictEqual(await eventsA.next(), await eventsB.next());
  activeSession.emit({
    type: "message.completed",
    message: {
      id: "message-1",
      role: "assistant",
      content: "Completa",
      createdAt: "2026-12-02T10:00:00.000Z",
    },
  });
  assert.deepStrictEqual(await eventsA.next(), await eventsB.next());

  activeSession.emit({
    type: "interaction.requested",
    request: { id: "request-1", kind: "confirm", prompt: "Continuare?" },
  });
  assert.deepStrictEqual(await eventsA.next(), await eventsB.next());
  clientA.send(JSON.stringify({
    type: "interaction.respond",
    requestId: "request-1",
    response: { confirmed: true },
  }));
  assert.deepStrictEqual(await eventsA.next(), await eventsB.next());
  clientB.send(JSON.stringify({
    type: "interaction.respond",
    requestId: "request-1",
    response: { confirmed: true },
  }));
  const expired = await eventsB.next();
  assert.equal(expired.type, "session.error");
  if (expired.type === "session.error") {
    assert.equal(expired.error.code, "interaction_expired");
  }

  clientB.send(JSON.stringify({ type: "prompt.stop" }));
  assert.deepStrictEqual(await eventsA.next(), await eventsB.next());
  assert.ok(activeSession.calls.some((call) => call.type === "stop"));

  const reconnected = new WebSocket(`${server.webSocketUrl}/ws`, {
    headers: { cookie: cookieA },
    origin: server.baseUrl,
  });
  const recoveredEvents = new EventReader(reconnected);
  await new Promise<void>((resolve, reject) => {
    reconnected.once("open", resolve);
    reconnected.once("error", reject);
  });
  reconnected.on("error", () => {});
  t.after(() => reconnected.close());
  const recovered = await recoveredEvents.next();
  assert.equal(recovered.type, "session.snapshot");
  if (recovered.type === "session.snapshot") {
    assert.equal(recovered.snapshot.messages[0]?.content, "Completa");
    assert.equal(recovered.snapshot.interaction, null);
    assert.deepStrictEqual(recovered.snapshot.followUps, []);
    assert.equal(recovered.snapshot.phase, "idle");
  }

  const closed = Promise.all([clientA, clientB].map((client) => new Promise<void>((resolve) => {
    client.once("close", () => resolve());
    client.close();
  })));
  await closed;
  assert.ok(!activeSession.calls.some((call) => call.type === "close"));
});

test("il server rifiuta WebSocket senza pairing o con origine non attendibile e messaggi non validi", async (t) => {
  const server = await startServer(t);
  const cookie = await pair(server);

  for (const options of [
    { origin: server.baseUrl },
    { headers: { cookie }, origin: "https://evil.example" },
  ]) {
    const socket = new WebSocket(`${server.webSocketUrl}/ws`, options);
    await assert.rejects(new Promise<void>((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    }));
  }

  const client = await openClient(server, cookie);
  t.after(() => client.close());
  const events = new EventReader(client);
  client.send("not-json");
  const error = await events.next();
  assert.equal(error.type, "session.error");
  if (error.type === "session.error") {
    assert.equal(error.error.code, "invalid_command");
  }
});

test("le API HTTP elencano le sessioni e accettano comandi con la stessa associazione", async (t) => {
  const server = await startServer(t);
  const cookie = await pair(server);
  const response = await fetch(`${server.baseUrl}/api/commands`, {
    method: "POST",
    headers: {
      cookie,
      origin: server.baseUrl,
      "content-type": "application/json",
    },
    body: JSON.stringify({ type: "session.new", workspace: process.cwd() }),
  });
  assert.equal(response.status, 200);
  const body = await response.json() as { snapshot: { sessionId: string } };
  assert.ok(body.snapshot.sessionId);

  const sessions = await fetch(`${server.baseUrl}/api/sessions?workspace=${encodeURIComponent(process.cwd())}`, {
    headers: { cookie, origin: server.baseUrl },
  });
  assert.equal(sessions.status, 200);
  const list = await sessions.json() as { sessions: readonly { sessionId: string }[] };
  assert.equal(list.sessions[0]?.sessionId, body.snapshot.sessionId);
});
