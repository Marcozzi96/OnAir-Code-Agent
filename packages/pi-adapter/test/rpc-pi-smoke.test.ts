import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import type { CoreEvent } from "@onair/core";
import { RpcPiAdapter } from "../src/index.ts";

async function readBody(request: IncomingMessage): Promise<string> {
  let body = "";
  request.setEncoding("utf8");
  for await (const chunk of request) {
    body += chunk;
  }
  return body;
}

function writeChunk(response: ServerResponse, delta: Record<string, unknown>, finishReason: string | null = null) {
  response.write(`data: ${JSON.stringify({
    id: "chatcmpl-onair-smoke",
    object: "chat.completion.chunk",
    created: 1_700_000_000,
    model: "streaming-model",
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  })}\n\n`);
}

async function waitFor(predicate: () => boolean, timeout = 15_000): Promise<void> {
  const deadline = Date.now() + timeout;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error("Timeout durante la smoke RPC");
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test("smoke M2: conversazione streaming, richiesta nativa e ripresa con pi reale", { timeout: 45_000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "onair-pi-m2-"));
  const workspace = join(root, "workspace");
  const agentDir = join(root, "agent");
  const sessionDir = join(root, "sessions");
  await Promise.all([
    mkdir(workspace, { recursive: true }),
    mkdir(agentDir, { recursive: true }),
    mkdir(sessionDir, { recursive: true }),
  ]);

  const providerRequests: Array<{ url: string | undefined; body: unknown }> = [];
  const provider = createServer((request, response) => {
    void (async () => {
      const body = JSON.parse(await readBody(request)) as unknown;
      providerRequests.push({ url: request.url, body });
      response.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      writeChunk(response, { role: "assistant", content: "Risposta " });
      writeChunk(response, { content: "streaming reale" });
      writeChunk(response, {}, "stop");
      response.end("data: [DONE]\n\n");
    })().catch((error: unknown) => {
      response.destroy(error instanceof Error ? error : undefined);
    });
  });
  await new Promise<void>((resolve, reject) => {
    provider.once("error", reject);
    provider.listen(0, "127.0.0.1", resolve);
  });
  const address = provider.address();
  assert.ok(address !== null && typeof address === "object");
  await writeFile(join(agentDir, "models.json"), JSON.stringify({
    providers: {
      "onair-smoke": {
        baseUrl: `http://127.0.0.1:${address.port}/v1`,
        api: "openai-completions",
        apiKey: "onair-smoke",
        models: [{
          id: "streaming-model",
          name: "OnAir streaming smoke",
          reasoning: false,
          input: ["text"],
          contextWindow: 32_000,
          maxTokens: 1_000,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        }],
      },
    },
  }));

  const extensionPath = fileURLToPath(new URL("./fixtures/interactive-extension.ts", import.meta.url));
  const adapter = new RpcPiAdapter({
    agentDir,
    sessionDir,
    provider: "onair-smoke",
    model: "streaming-model",
    env: {
      HOME: root,
      USERPROFILE: root,
      PI_OFFLINE: "1",
    },
    args: [
      "--offline",
      "--no-extensions",
      "--no-mcp",
      "--no-tools",
      "--no-skills",
      "--no-prompt-templates",
      "--no-themes",
      "--no-context-files",
      "--extension", extensionPath,
    ],
  });
  const events: CoreEvent[] = [];
  let session = await adapter.start({ workspace, emit: (event) => events.push(event) });
  t.after(async () => {
    await session.close().catch(() => {});
    await new Promise<void>((resolve) => {
      provider.close(() => resolve());
      provider.closeAllConnections();
    });
    await rm(root, { recursive: true, force: true });
  });
  const sessionId = session.sessionId;

  const promptPromise = session.sendPrompt("/onair-confirm");
  await waitFor(() => events.some((event) => event.type === "interaction.requested"));
  await session.respond("missing", { confirmed: true }).then(
    () => assert.fail("Una richiesta sconosciuta non deve essere accettata"),
    () => {},
  );
  const interaction = events.find((event) => event.type === "interaction.requested");
  assert.ok(interaction?.type === "interaction.requested");
  await session.respond(interaction.request.id, { confirmed: true });
  await promptPromise;

  await session.sendPrompt("Ciao dal smoke test");
  await waitFor(() => providerRequests.length > 0);
  assert.equal(providerRequests[0]?.url, "/v1/chat/completions");
  const providerBody = providerRequests[0]?.body as { messages?: Array<{ content?: unknown }> };
  const lastMessage = providerBody.messages?.at(-1)?.content;
  assert.ok(JSON.stringify(lastMessage).includes("Ciao dal smoke test"));
  await waitFor(() => events.some((event) =>
    event.type === "message.completed" && event.message.role === "assistant"));
  const completed = events.find((event) => event.type === "message.completed" && event.message.role === "assistant");
  assert.ok(completed?.type === "message.completed");
  assert.equal(completed.message.content, "Risposta streaming reale", JSON.stringify(events));
  const streamed = events
    .flatMap((event) => event.type === "message.delta" && event.messageId === completed.message.id
      ? [event.delta]
      : [])
    .join("");
  assert.equal(streamed, "Risposta streaming reale");

  await session.close();
  const sessions = await adapter.listSessions(workspace);
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0]?.sessionId, sessionId);
  assert.equal(sessions[0]?.firstMessage, "Ciao dal smoke test");

  const resumedEvents: CoreEvent[] = [];
  session = await adapter.resume(sessionId, { emit: (event) => resumedEvents.push(event) });
  const snapshot = resumedEvents.find((event) => event.type === "session.snapshot");
  assert.ok(snapshot?.type === "session.snapshot");
  assert.deepEqual(snapshot.snapshot.messages.map((message) => [message.role, message.content]), [
    ["user", "Ciao dal smoke test"],
    ["assistant", "Risposta streaming reale"],
  ]);
  await session.close();
});
