import { spawn } from "node:child_process";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";

import { app, BrowserWindow } from "electron";

import { resolveNodeRuntimePath, resolvePiWorkerPath } from "./runtime.ts";

interface SmokeResult {
  type: "ready";
  nodeVersion: string;
  sessionId: string;
  eventCount: number;
}

async function runPiWorker(): Promise<SmokeResult> {
  const child = spawn(resolveNodeRuntimePath(), [resolvePiWorkerPath()], {
    env: { ...process.env, PI_OFFLINE: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });

  const [code, signal] = await once(child, "exit") as [number | null, NodeJS.Signals | null];
  if (code !== 0) {
    throw new Error(`Worker pi non avviato: code=${code}, signal=${signal}, stderr=${stderr}`);
  }

  const result = JSON.parse(stdout) as SmokeResult;
  if (result.type !== "ready" || !result.nodeVersion.startsWith("26.") || result.eventCount < 1) {
    throw new Error("Risultato del worker pi non valido");
  }
  return result;
}

const smokeOutput = process.env.ONAIR_PACKAGING_SMOKE;

async function start(): Promise<void> {
  try {
    const resultPromise = runPiWorker();
    let window: BrowserWindow | undefined;
    if (smokeOutput === undefined) {
      window = new BrowserWindow({ width: 640, height: 360 });
      await window.loadURL("data:text/html;charset=utf-8,<h1>OnAir M1</h1><p>Avvio del worker pi...</p>");
    }

    const result = await resultPromise;
    if (smokeOutput !== undefined) {
      await writeFile(smokeOutput, JSON.stringify(result), "utf8");
      app.exit(0);
    } else {
      const text = `Node ${result.nodeVersion} · sessione ${result.sessionId} · eventi ${result.eventCount}`;
      await window?.loadURL(`data:text/html;charset=utf-8,<h1>OnAir M1</h1><p>${text}</p>`);
    }
  } catch {
    app.exit(1);
  }
}

void app.whenReady().then(start);
