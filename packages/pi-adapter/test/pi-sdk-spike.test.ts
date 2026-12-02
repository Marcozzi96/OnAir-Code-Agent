import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type AgentSessionEvent,
} from "@earendil-works/pi-coding-agent";

async function createTemporaryPiPaths(prefix: string) {
  const root = await mkdtemp(join(tmpdir(), prefix));
  const workspace = join(root, "workspace");
  const agentDir = join(root, "agent");
  const sessionDir = join(root, "sessions");
  await Promise.all([
    mkdir(workspace, { recursive: true }),
    mkdir(agentDir, { recursive: true }),
    mkdir(sessionDir, { recursive: true }),
  ]);
  return { root, workspace, agentDir, sessionDir };
}

async function createOfflineSession(
  paths: { workspace: string; agentDir: string },
  sessionManager: SessionManager,
) {
  const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false } });
  const resourceLoader = new DefaultResourceLoader({
    cwd: paths.workspace,
    agentDir: paths.agentDir,
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
  });
  await resourceLoader.reload();
  const modelRuntime = await ModelRuntime.create({
    authPath: join(paths.agentDir, "auth.json"),
    modelsPath: null,
    allowModelNetwork: false,
    refreshOnCreate: false,
  });

  return createAgentSession({
    cwd: paths.workspace,
    agentDir: paths.agentDir,
    modelRuntime,
    resourceLoader,
    sessionManager,
    settingsManager,
    noTools: "all",
  });
}

test("spike SDK: avvio, eventi e ripresa di una sessione persistente", async (t) => {
  assert.ok(Number(process.versions.node.split(".")[0]) >= 26);
  const paths = await createTemporaryPiPaths("onair-pi-sdk-");
  t.after(() => rm(paths.root, { recursive: true, force: true }));

  const manager = SessionManager.create(paths.workspace, paths.sessionDir);
  const { session } = await createOfflineSession(paths, manager);
  const events: AgentSessionEvent[] = [];
  const unsubscribe = session.subscribe((event) => events.push(event));
  const sessionId = session.sessionId;

  session.sessionManager.appendMessage({
    role: "user",
    content: "Messaggio persistito dallo spike",
    timestamp: Date.now(),
  });
  session.refreshContext();
  session.setSessionName("Spike M1");
  unsubscribe();
  session.dispose();

  assert.ok(session.sessionFile !== undefined);
  assert.ok(events.some((event) => event.type === "session_info_changed"));
  assert.deepEqual(
    (await SessionManager.list(paths.workspace, paths.sessionDir)).map((info) => info.id),
    [sessionId],
  );

  const reopenedManager = SessionManager.open(session.sessionFile);
  const { session: reopened } = await createOfflineSession(paths, reopenedManager);
  try {
    assert.equal(reopened.sessionId, sessionId);
    assert.equal(reopened.messages.length, 1);
    assert.equal(reopened.messages[0]?.role, "user");
  } finally {
    reopened.dispose();
  }
});

interface RpcRecord {
  id?: string;
  type?: string;
  method?: string;
  command?: string;
  success?: boolean;
  data?: {
    entries?: Array<{ type: string; customType?: string; data?: { confirmed?: boolean } }>;
    sessionId?: string;
    isStreaming?: boolean;
  };
}

function writeRpcRecord(child: ChildProcessWithoutNullStreams, record: unknown): void {
  child.stdin.write(`${JSON.stringify(record)}\n`);
}

test("spike RPC: una richiesta interattiva riceve la risposta del client", { timeout: 30_000 }, async (t) => {
  const paths = await createTemporaryPiPaths("onair-pi-rpc-");
  t.after(() => rm(paths.root, { recursive: true, force: true }));

  const sdkEntry = fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"));
  const cliPath = join(dirname(sdkEntry), "bundle", "cli.js");
  const extensionPath = fileURLToPath(new URL("./fixtures/interactive-extension.ts", import.meta.url));
  const child = spawn(process.execPath, [
    cliPath,
    "--mode", "rpc",
    "--no-session",
    "--offline",
    "--no-extensions",
    "--no-mcp",
    "--no-tools",
    "--no-skills",
    "--no-prompt-templates",
    "--no-themes",
    "--no-context-files",
    "--agent-dir", paths.agentDir,
    "--session-dir", paths.sessionDir,
    "--extension", extensionPath,
  ], {
    cwd: paths.workspace,
    env: {
      HOME: paths.root,
      PATH: process.env.PATH ?? "",
      PI_OFFLINE: "1",
      SystemRoot: process.env.SystemRoot ?? "",
      USERPROFILE: paths.root,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
    }
  });

  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });

  await new Promise<void>((resolve, reject) => {
    let buffer = "";
    const timeout = setTimeout(() => reject(new Error(`Timeout RPC: ${stderr}`)), 20_000);
    const finish = (error?: Error) => {
      clearTimeout(timeout);
      if (error === undefined) {
        resolve();
      } else {
        reject(error);
      }
    };

    child.once("error", finish);
    child.once("exit", (code, signal) => {
      if (code !== 0) {
        finish(new Error(`RPC terminato: code=${code}, signal=${signal}, stderr=${stderr}`));
      }
    });
    writeRpcRecord(child, { type: "prompt", id: "spike-prompt", message: "/onair-confirm" });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
        if (line.length === 0) {
          continue;
        }

        try {
          const record = JSON.parse(line) as RpcRecord;
          if (record.type === "extension_ui_request") {
            assert.equal(record.method, "confirm");
            writeRpcRecord(child, {
              type: "extension_ui_response",
              id: record.id,
              confirmed: true,
            });
          } else if (record.type === "response" && record.id === "spike-prompt") {
            assert.equal(record.success, true);
            writeRpcRecord(child, { type: "get_entries", id: "spike-entries" });
          } else if (record.type === "response" && record.id === "spike-entries") {
            assert.equal(record.success, true);
            const confirmation = record.data?.entries?.find(
              (entry) => entry.type === "custom" && entry.customType === "onair-m1-spike",
            );
            assert.equal(confirmation?.data?.confirmed, true);
            writeRpcRecord(child, { type: "get_state", id: "spike-state" });
          } else if (record.type === "response" && record.id === "spike-state") {
            assert.equal(record.success, true);
            assert.equal(record.data?.isStreaming, false);
            assert.equal(typeof record.data?.sessionId, "string");
            child.stdin.end();
            finish();
          }
        } catch (error) {
          finish(error as Error);
        }
      }
    });
  });

  await new Promise<void>((resolve) => child.once("exit", () => resolve()));
  assert.equal(child.exitCode, 0, stderr);
});
