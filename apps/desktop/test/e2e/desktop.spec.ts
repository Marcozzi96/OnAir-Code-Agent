import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  _electron as electron,
  chromium,
  expect,
  test,
  type BrowserContext,
  type ElectronApplication,
  type Page,
} from "@playwright/test";

async function readBody(request: IncomingMessage): Promise<string> {
  let body = "";
  request.setEncoding("utf8");
  for await (const chunk of request) {
    body += chunk;
  }
  return body;
}

function writeChunk(response: ServerResponse, delta: Record<string, unknown>, finishReason: string | null = null): void {
  response.write(`data: ${JSON.stringify({
    id: "chatcmpl-onair-desktop-e2e",
    object: "chat.completion.chunk",
    created: 1_700_000_000,
    model: "desktop-model",
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  })}\n\n`);
}

async function launch(userData: string): Promise<ElectronApplication> {
  const executablePath = process.env.ONAIR_E2E_EXECUTABLE;
  return electron.launch({
    ...(executablePath === undefined ? { args: ["."] } : { executablePath, args: [] }),
    env: {
      ...process.env,
      ONAIR_USER_DATA_DIR: userData,
      ONAIR_TAILSCALE_PATH: process.env.ONAIR_TAILSCALE_PATH ?? "onair-tailscale-unavailable",
      ...(executablePath === undefined
        ? { ONAIR_WEB_ROOT: fileURLToPath(new URL("../../../web/dist/", import.meta.url)) }
        : {}),
    },
  });
}

async function closeElectron(electronApp: ElectronApplication): Promise<void> {
  let timeout: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      electronApp.close(),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error("Timeout durante la chiusura di Electron")), 15_000);
      }),
    ]);
  } catch (error) {
    const child = electronApp.process();
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function captureErrors(page: Page, errors: string[]): void {
  page.on("pageerror", (error) => errors.push(error.message));
}

test("procedura guidata, chat reale, riavvio con nuovo token e arresto alla chiusura", async () => {
  const root = await mkdtemp(join(tmpdir(), "onair-desktop-e2e-"));
  const workspace = join(root, "workspace");
  const userData = join(root, "user-data");
  const requests: string[] = [];
  const rendererErrors: string[] = [];
  let provider: Server | undefined;
  let electronApp: ElectronApplication | undefined;
  let browserContext: BrowserContext | undefined;
  try {
    await Promise.all([
      mkdir(workspace, { recursive: true }),
      mkdir(join(userData, "pi"), { recursive: true }),
    ]);
    provider = createServer((request, response) => {
      void (async () => {
        const body = JSON.parse(await readBody(request)) as { messages?: unknown };
        requests.push(JSON.stringify(body.messages));
        response.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });
        writeChunk(response, { role: "assistant", content: "Risposta desktop E2E" });
        writeChunk(response, {}, "stop");
        response.end("data: [DONE]\n\n");
      })().catch((error: unknown) => response.destroy(error instanceof Error ? error : undefined));
    });
    await new Promise<void>((resolve, reject) => {
      provider?.once("error", reject);
      provider?.listen(0, "127.0.0.1", resolve);
    });
    const address = provider.address();
    assert.ok(address !== null && typeof address === "object");
    await writeFile(join(userData, "pi", "models.json"), JSON.stringify({
      providers: {
        "desktop-e2e": {
          baseUrl: `http://127.0.0.1:${address.port}/v1`,
          api: "openai-completions",
          apiKey: "desktop-e2e-placeholder",
          models: [{
            id: "desktop-model",
            name: "Modello desktop E2E",
            reasoning: false,
            input: ["text"],
            contextWindow: 32_000,
            maxTokens: 1_000,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          }],
        },
      },
    }));

    electronApp = await launch(userData);
    let window = await electronApp.firstWindow({ timeout: 15_000 });
    captureErrors(window, rendererErrors);
    await window.getByLabel("Workspace").fill(workspace);
    await expect(window.getByLabel("Provider").locator("option").first()).toBeAttached();
    const providerIds = await window.getByLabel("Provider").locator("option").evaluateAll((options) =>
      options.map((option) => (option as HTMLOptionElement).value));
    assert.ok(providerIds.includes("desktop-e2e"), `Provider disponibili: ${providerIds.join(", ")}`);
    const selectedProvider = await window.evaluate(() => {
      const select = document.getElementById("provider") as HTMLSelectElement;
      select.value = "desktop-e2e";
      select.dispatchEvent(new Event("change", { bubbles: true }));
      return select.value;
    });
    assert.equal(selectedProvider, "desktop-e2e");
    const selectedModel = await window.evaluate(() => {
      const select = document.getElementById("model") as HTMLSelectElement;
      select.value = "desktop-model";
      select.dispatchEvent(new Event("change", { bubbles: true }));
      return select.value;
    });
    assert.equal(selectedModel, "desktop-model");
    await window.getByRole("button", { name: "Configura accesso" }).click();
    await window.getByLabel("Enter API key").fill("desktop-e2e-secret");
    await window.getByRole("button", { name: "Invia risposta" }).click();
    await expect(window.getByRole("status")).toContainText("Accesso configurato");
    await window.getByRole("button", { name: "Testa e avvia" }).click();
    await expect(window.getByRole("heading", { name: "Server attivo" })).toBeVisible({ timeout: 30_000 });
    await expect(window.getByRole("img", { name: "QR code di associazione" })).toHaveAttribute("src", /^data:image\/png;base64,/);
    await expect(window.locator("#connection-info")).toContainText("Tailscale non disponibile; uso HTTP locale.");
    await expect(window.locator("#local-fallback")).toBeHidden();
    const firstPairingUrl = await window.getByLabel("URL di associazione").inputValue();

    browserContext = await chromium.launchPersistentContext(join(root, "browser-profile"), {
      headless: true,
      viewport: { width: 1280, height: 800 },
    });
    const chat = browserContext.pages()[0] ?? await browserContext.newPage();
    await chat.goto(firstPairingUrl);
    await chat.getByRole("textbox", { name: "Workspace" }).fill(workspace);
    await chat.getByRole("button", { name: "Nuova sessione" }).click();
    await chat.getByRole("textbox", { name: "Messaggio" }).fill("Ciao dalla shell");
    await chat.getByRole("button", { name: "Invia", exact: true }).click();
    await expect(chat.getByText("Risposta desktop E2E", { exact: true })).toBeVisible({ timeout: 20_000 });
    assert.ok(requests.some((messages) => messages.includes("Rispondi soltanto OK")));
    assert.ok(requests.some((messages) => messages.includes("Ciao dalla shell")));
    await browserContext.close();
    browserContext = undefined;

    await window.getByRole("button", { name: "Riavvia server" }).click();
    await expect.poll(() => window.getByLabel("URL di associazione").inputValue(), {
      timeout: 30_000,
    }).not.toBe(firstPairingUrl);
    await expect(window.getByRole("heading", { name: "Server attivo" })).toBeVisible();
    const secondPairingUrl = await window.getByLabel("URL di associazione").inputValue();
    assert.notEqual(secondPairingUrl, firstPairingUrl);
    const secondBaseUrl = new URL(secondPairingUrl).origin;

    const settings = await readFile(join(userData, "settings.json"), "utf8");
    assert.equal(settings.includes("desktop-e2e-secret"), false);
    assert.equal(settings.includes(new URL(secondPairingUrl).searchParams.get("token") ?? "missing"), false);

    await closeElectron(electronApp);
    electronApp = undefined;
    await assert.rejects(fetch(secondBaseUrl));

    electronApp = await launch(userData);
    window = await electronApp.firstWindow({ timeout: 15_000 });
    captureErrors(window, rendererErrors);
    await expect(window.getByRole("heading", { name: "Server attivo" })).toBeVisible({ timeout: 30_000 });
    const restartedPairingUrl = await window.getByLabel("URL di associazione").inputValue();
    assert.notEqual(restartedPairingUrl, secondPairingUrl);
    await closeElectron(electronApp);
    electronApp = undefined;
    assert.deepEqual(rendererErrors, []);
  } finally {
    await browserContext?.close();
    if (electronApp !== undefined) {
      await closeElectron(electronApp).catch(() => {});
    }
    if (provider !== undefined) {
      await new Promise<void>((resolve) => {
        provider?.close(() => resolve());
        provider?.closeAllConnections();
      });
    }
    try {
      await rm(root, { recursive: true, force: true, maxRetries: 0 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EPERM" && (error as NodeJS.ErrnoException).code !== "EACCES") {
        throw error;
      }
      console.warn("Directory di cache Chromium non eliminabile dall'utente corrente");
    }
  }
});
