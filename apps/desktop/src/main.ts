import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { OnAirServer, TailscaleService } from "@onair/server";
import { SdkPiProviderManager, type PiAuthPrompt, type PiProviderSelection } from "@onair/pi-adapter";
import { app, BrowserWindow, clipboard, dialog, ipcMain, shell } from "electron";
import { toDataURL } from "qrcode";

import { DesktopApplication, type DesktopState } from "./application.ts";
import { DesktopConfigurationStore } from "./configuration.ts";
import { resolveNodeRuntimePath, resolvePiWorkerPath, resolveWebRoot } from "./runtime.ts";
import { exposeWithTailscale } from "./tailscale-server.ts";

interface SmokeResult {
  type: "ready";
  nodeVersion: string;
  sessionId: string;
  eventCount: number;
}

interface PendingAuthPrompt {
  resolve(value: string): void;
  reject(error: Error): void;
  cleanup(): void;
}

const smokeOutput = process.env.ONAIR_PACKAGING_SMOKE;
if (process.env.ONAIR_USER_DATA_DIR !== undefined) {
  app.setPath("userData", process.env.ONAIR_USER_DATA_DIR);
}

async function runPiWorker(): Promise<SmokeResult> {
  const child = spawn(resolveNodeRuntimePath(process.resourcesPath, app.isPackaged), [resolvePiWorkerPath()], {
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

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isProviderSelection(value: unknown): value is PiProviderSelection {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const selection = value as Record<string, unknown>;
  return typeof selection.workspace === "string"
    && typeof selection.provider === "string"
    && typeof selection.model === "string";
}

function externalUrl(value: unknown): string {
  if (typeof value !== "string") {
    throw new Error("URL non valido");
  }
  const url = new URL(value);
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("Protocollo URL non consentito");
  }
  return url.toString();
}

async function startDesktop(): Promise<void> {
  const store = new DesktopConfigurationStore(join(app.getPath("userData"), "settings.json"));
  const initialConfiguration = await store.load();
  const providerManager = new SdkPiProviderManager({
    agentDir: join(app.getPath("userData"), "pi"),
    deviceId: initialConfiguration.deviceId,
    nodePath: resolveNodeRuntimePath(process.resourcesPath, app.isPackaged),
  });
  const application = new DesktopApplication({
    configurationStore: store,
    providerManager,
    createServer: async (selection) => {
      const server = new OnAirServer({
        adapter: providerManager.createAdapter(selection),
        webRoot: resolveWebRoot(process.resourcesPath, app.isPackaged),
      });
      try {
        await server.listen();
        return await exposeWithTailscale(server, new TailscaleService());
      } catch (error) {
        await server.close().catch(() => {});
        throw error;
      }
    },
    generateQrCode: (text) => toDataURL(text, {
      errorCorrectionLevel: "M",
      margin: 2,
      width: 256,
    }),
  });
  let startupError: string | undefined;
  let window: BrowserWindow | undefined;
  const pendingAuthPrompts = new Map<string, PendingAuthPrompt>();

  function sendState(state: DesktopState): void {
    if (window !== undefined && !window.isDestroyed()) {
      window.webContents.send("desktop:state-changed", startupError === undefined ? state : { ...state, error: startupError });
    }
  }

  application.onChange(sendState);

  window = new BrowserWindow({
    width: 900,
    height: 820,
    minWidth: 480,
    minHeight: 640,
    show: false,
    backgroundColor: "#0b1017",
    webPreferences: {
      preload: fileURLToPath(new URL("./preload.js", import.meta.url)),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  window.once("ready-to-show", () => window?.show());
  window.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(externalUrl(url)).catch(() => {});
    return { action: "deny" };
  });
  window.on("closed", () => {
    for (const pending of pendingAuthPrompts.values()) {
      pending.cleanup();
      pending.reject(new Error("Login cancelled"));
    }
    pendingAuthPrompts.clear();
    window = undefined;
  });

  ipcMain.handle("desktop:get-state", () => startupError === undefined
    ? application.state
    : { ...application.state, error: startupError });
  ipcMain.handle("desktop:choose-workspace", async () => {
    if (window === undefined) {
      return undefined;
    }
    const defaultPath = application.state.configuration.workspace;
    const result = await dialog.showOpenDialog(window, {
      properties: ["openDirectory", "createDirectory"],
      ...(defaultPath === undefined ? {} : { defaultPath }),
    });
    return result.canceled ? undefined : result.filePaths[0];
  });
  ipcMain.handle("desktop:authenticate", async (_event, providerId: unknown, method: unknown) => {
    if (typeof providerId !== "string" || (method !== "api_key" && method !== "oauth")) {
      throw new Error("Richiesta di accesso non valida");
    }
    const target = window;
    if (target === undefined) {
      throw new Error("Finestra OnAir non disponibile");
    }
    await application.authenticate(providerId, method, {
      notify: (event) => {
        target.webContents.send("desktop:auth-event", event);
        const url = event.type === "auth_url"
          ? event.url
          : event.type === "device_code" && event.openBrowserOnConfirm !== false
            ? event.verificationUri
            : undefined;
        if (url !== undefined) {
          void shell.openExternal(externalUrl(url)).catch(() => {});
        }
      },
      prompt: (prompt: PiAuthPrompt) => new Promise<string>((resolve, reject) => {
        const requestId = randomUUID();
        const onAbort = (): void => {
          const pending = pendingAuthPrompts.get(requestId);
          if (pending !== undefined) {
            pendingAuthPrompts.delete(requestId);
            pending.cleanup();
            pending.reject(new Error("Login cancelled"));
          }
        };
        const cleanup = (): void => prompt.signal?.removeEventListener("abort", onAbort);
        pendingAuthPrompts.set(requestId, {
          resolve: (value) => {
            cleanup();
            resolve(value);
          },
          reject,
          cleanup,
        });
        prompt.signal?.addEventListener("abort", onAbort, { once: true });
        target.webContents.send("desktop:auth-prompt", { requestId, prompt });
      }),
    });
  });
  ipcMain.handle("desktop:auth-response", (_event, requestId: unknown, value: unknown, cancelled: unknown) => {
    if (typeof requestId !== "string" || typeof value !== "string" || typeof cancelled !== "boolean") {
      throw new Error("Risposta di accesso non valida");
    }
    const pending = pendingAuthPrompts.get(requestId);
    if (pending === undefined) {
      return;
    }
    pendingAuthPrompts.delete(requestId);
    pending.cleanup();
    if (cancelled) {
      pending.reject(new Error("Login cancelled"));
    } else {
      pending.resolve(value);
    }
  });
  ipcMain.handle("desktop:start", (_event, selection: unknown) => {
    if (!isProviderSelection(selection)) {
      throw new Error("Configurazione del provider non valida");
    }
    return application.start(selection);
  });
  ipcMain.handle("desktop:restart", () => application.restart());
  ipcMain.handle("desktop:stop", () => application.stop());
  ipcMain.handle("desktop:open-chat", async () => {
    const url = application.state.pairingUrl;
    if (url === undefined) {
      throw new Error("Il server OnAir non è attivo");
    }
    await shell.openExternal(url);
  });
  ipcMain.handle("desktop:copy-pairing-url", () => {
    const url = application.state.pairingUrl;
    if (url === undefined) {
      throw new Error("Il server OnAir non è attivo");
    }
    clipboard.writeText(url);
  });
  ipcMain.handle("desktop:open-external", (_event, url: unknown) => shell.openExternal(externalUrl(url)));

  let shutdownComplete = false;
  let shutdown: Promise<void> | undefined;
  app.on("before-quit", (event) => {
    if (shutdownComplete) {
      return;
    }
    event.preventDefault();
    shutdown ??= application.stop().catch(() => {}).finally(() => {
      shutdownComplete = true;
      app.quit();
    });
  });

  await window.loadFile(fileURLToPath(new URL("./renderer/index.html", import.meta.url)));
  try {
    await application.initialize(initialConfiguration);
  } catch (error) {
    startupError = message(error);
    sendState(application.state);
  }
}

async function start(): Promise<void> {
  try {
    if (smokeOutput !== undefined) {
      const result = await runPiWorker();
      await writeFile(smokeOutput, JSON.stringify(result), "utf8");
      app.exit(0);
      return;
    }
    await startDesktop();
  } catch {
    app.exit(1);
  }
}

app.on("window-all-closed", () => app.quit());
void app.whenReady().then(start);
