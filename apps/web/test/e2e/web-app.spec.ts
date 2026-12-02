import assert from "node:assert/strict";

import { expect, test, type Browser, type Page } from "@playwright/test";
import { FakePiAdapter, type FakePiSession } from "@onair/pi-adapter/testing";
import { OnAirServer } from "@onair/server";

let server: OnAirServer;
let activeSession: FakePiSession | undefined;

test.beforeAll(async () => {
  const adapter = new FakePiAdapter();
  const start = adapter.start.bind(adapter);
  adapter.start = async (options) => {
    activeSession = await start(options);
    return activeSession;
  };
  server = new OnAirServer({ adapter });
  await server.listen();
});

test.afterAll(async () => {
  await server.close();
});

async function pairedPage(browser: Browser): Promise<Page> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(server.pairingUrl);
  await expect(page).toHaveURL(`${server.baseUrl}/`);
  await expect(page.getByRole("heading", { name: "OnAir", exact: true })).toBeVisible();
  return page;
}

async function newSession(page: Page): Promise<void> {
  await page.getByRole("textbox", { name: "Workspace" }).fill(process.cwd());
  await expect(page.getByRole("status")).toContainText("Connesso");
  await page.getByRole("button", { name: "Nuova sessione" }).click();
}

test("due browser condividono chat, streaming, controlli, richieste native e ripresa", async ({ browser }) => {
  const pageA = await pairedPage(browser);
  const pageB = await pairedPage(browser);
  await newSession(pageA);
  await expect(pageB.getByText("session-1", { exact: true }).first()).toBeVisible();

  await pageA.getByRole("textbox", { name: "Messaggio" }).fill("Ciao");
  await pageA.getByRole("button", { name: "Invia", exact: true }).click();
  assert.ok(activeSession);
  assert.ok(activeSession.calls.some((call) => call.type === "sendPrompt" && call.text === "Ciao"));

  activeSession.emit({
    type: "message.received",
    message: { id: "user-1", role: "user", content: "Ciao", createdAt: "2026-12-02T10:00:00.000Z" },
  });
  activeSession.emit({
    type: "message.received",
    message: { id: "assistant-1", role: "assistant", content: "", createdAt: "2026-12-02T10:00:01.000Z" },
  });
  activeSession.emit({ type: "message.delta", messageId: "assistant-1", delta: "Risposta" });
  await expect(pageA.getByRole("list", { name: "Conversazione" })).toContainText("Risposta");
  await expect(pageB.getByRole("list", { name: "Conversazione" })).toContainText("Risposta");
  activeSession.emit({
    type: "message.completed",
    message: { id: "assistant-1", role: "assistant", content: "Risposta completa", createdAt: "2026-12-02T10:00:01.000Z" },
  });
  await expect(pageB.getByRole("list", { name: "Conversazione" })).toContainText("Risposta completa");

  await pageA.getByRole("textbox", { name: "Messaggio" }).fill("Correggi rotta");
  await pageA.getByRole("button", { name: "Invia", exact: true }).click();
  await pageB.getByRole("textbox", { name: "Messaggio" }).fill("Prima i test");
  await pageB.getByRole("button", { name: "Steer", exact: true }).click();
  assert.ok(activeSession.calls.some((call) => call.type === "steer" && call.text === "Prima i test"));
  await pageB.getByRole("textbox", { name: "Messaggio" }).fill("Poi la build");
  await pageB.getByRole("button", { name: "Accoda", exact: true }).click();
  await expect(pageA.getByRole("list", { name: "Follow-up in coda" })).toContainText("Poi la build");
  await pageA.getByRole("button", { name: "Annulla follow-up" }).click();
  await expect(pageB.getByRole("list", { name: "Follow-up in coda" })).toBeEmpty();

  activeSession.emit({
    type: "interaction.requested",
    request: { id: "request-1", kind: "confirm", prompt: "Continuare?" },
  });
  await expect(pageA.getByRole("dialog")).toContainText("Continuare?");
  await expect(pageB.getByRole("dialog")).toContainText("Continuare?");
  await pageA.getByRole("button", { name: "Conferma", exact: true }).click();
  await expect(pageA.getByRole("dialog")).toHaveCount(0);
  await expect(pageB.getByRole("dialog")).toHaveCount(0);
  assert.ok(activeSession.calls.some((call) => call.type === "respond"
    && call.requestId === "request-1"
    && JSON.stringify(call.response) === JSON.stringify({ confirmed: true })));

  activeSession.emit({
    type: "interaction.requested",
    request: { id: "request-2", kind: "editor", prompt: "Modifica il testo", payload: { prefill: "Linea iniziale" } },
  });
  await expect(pageB.getByRole("textbox", { name: "Risposta" })).toHaveValue("Linea iniziale");
  await pageB.getByRole("textbox", { name: "Risposta" }).fill("Testo modificato");
  await pageB.getByRole("button", { name: "Rispondi", exact: true }).click();
  await expect(pageA.getByRole("dialog")).toHaveCount(0);
  assert.ok(activeSession.calls.some((call) => call.type === "respond"
    && call.requestId === "request-2"
    && JSON.stringify(call.response) === JSON.stringify({ value: "Testo modificato" })));

  await pageA.getByRole("button", { name: "Interrompi", exact: true }).click();
  assert.ok(activeSession.calls.some((call) => call.type === "stop"));
  await pageB.reload();
  await expect(pageB.getByRole("list", { name: "Conversazione" })).toContainText("Risposta completa");

  await pageA.getByRole("button", { name: "Nuova sessione" }).click();
  await expect(pageA.getByText("session-2", { exact: true }).first()).toBeVisible();
  await pageA.getByRole("button", { name: "Carica sessioni" }).click();
  await pageA.getByRole("button", { name: /session-1/ }).click();
  await expect(pageB.getByText("session-1", { exact: true }).first()).toBeVisible();

  await pageA.context().close();
  await pageB.context().close();
});

test("layout mobile, manifest, service worker e schermata offline funzionano senza cache sensibile", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await page.goto(server.pairingUrl);
  await newSession(page);

  const dimensions = await page.evaluate(() => ({ width: document.documentElement.scrollWidth, viewport: window.innerWidth }));
  assert.ok(dimensions.width <= dimensions.viewport, "La pagina mobile non deve scorrere orizzontalmente");
  const manifest = await page.evaluate(async () => {
    const href = document.querySelector<HTMLLinkElement>('link[rel="manifest"]')?.href;
    if (href === undefined) {
      return null;
    }
    const body = await (await fetch(href)).json() as { display: string; start_url: string };
    return { display: body.display, start_url: body.start_url };
  });
  assert.deepEqual(manifest, { display: "standalone", start_url: "/" });

  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  const cachedUrls = await page.evaluate(async () => {
    const cacheNames = await caches.keys();
    const requests = await Promise.all(cacheNames.map(async (name) => (await caches.open(name)).keys()));
    return requests.flat().map((request) => request.url);
  });
  assert.ok(cachedUrls.some((url) => url.endsWith("/offline.html")));
  assert.ok(cachedUrls.every((url) => !url.includes("/api/") && !url.includes("/pair") && !url.includes("token=")));

  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Sei offline" })).toBeVisible();
  await context.setOffline(false);
  await context.close();
});
