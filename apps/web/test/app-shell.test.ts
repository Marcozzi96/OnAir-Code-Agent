import assert from "node:assert/strict";
import test from "node:test";

import { appShell, type AppHandlers, type AppView } from "../src/app-shell.ts";

const view: AppView = {
  snapshot: null,
  sessions: [],
  workspace: "",
  draft: "",
  connection: "connecting",
  error: null,
  installAvailable: false,
};
const handlers: AppHandlers = {
  onWorkspaceInput() {}, onDraftInput() {}, onNewSession() {}, onLoadSessions() {}, onResume() {},
  onSend() {}, onSteer() {}, onFollowUp() {}, onStop() {}, onCancelFollowUp() {},
  onInteractionResponse() {}, onInstall() {},
};

test("la shell web espone navigazione sessioni, conversazione e stato connessione", () => {
  const template = appShell(view, handlers);
  const markup = template.strings.join("");

  assert.match(markup, /<main>/);
  assert.match(markup, /<h1>OnAir<\/h1>/);
  assert.match(markup, /aria-label="Sessioni"/);
  assert.match(markup, /role="status"/);
  assert.match(markup, /Workspace/);
});
