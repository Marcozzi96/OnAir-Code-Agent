import type {
  PiAuthEvent,
  PiAuthMethod,
  PiProviderDescriptor,
} from "@onair/pi-adapter";

import type { DesktopState } from "../application.ts";
import type { DesktopAuthPrompt } from "../renderer-api.ts";

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (element === null) {
    throw new Error(`Elemento mancante: ${id}`);
  }
  return element as T;
}

const setupSection = byId<HTMLElement>("setup");
const busySection = byId<HTMLElement>("busy");
const readySection = byId<HTMLElement>("ready");
const setupForm = byId<HTMLFormElement>("setup-form");
const workspaceInput = byId<HTMLInputElement>("workspace");
const providerSelect = byId<HTMLSelectElement>("provider");
const modelSelect = byId<HTMLSelectElement>("model");
const authMethodSelect = byId<HTMLSelectElement>("auth-method");
const authenticateButton = byId<HTMLButtonElement>("authenticate");
const authInteraction = byId<HTMLElement>("auth-interaction");
const authEvents = byId<HTMLElement>("auth-events");
const authPromptForm = byId<HTMLElement>("auth-prompt-form");
const authPromptLabel = byId<HTMLLabelElement>("auth-prompt-label");
const authPromptInput = byId<HTMLInputElement>("auth-prompt-input");
const authPromptSelect = byId<HTMLSelectElement>("auth-prompt-select");
const errorElement = byId<HTMLParagraphElement>("error");
const statusElement = byId<HTMLParagraphElement>("status");
const pairingUrlInput = byId<HTMLInputElement>("pairing-url");
const localPairingUrlInput = byId<HTMLInputElement>("local-pairing-url");
const qrCodeImage = byId<HTMLImageElement>("qr-code");

let providers: readonly PiProviderDescriptor[] = [];
let currentState: DesktopState | undefined;
let currentAuthPrompt: DesktopAuthPrompt | undefined;
let authenticating = false;

function showError(error: unknown): void {
  errorElement.textContent = error instanceof Error ? error.message : String(error);
  errorElement.hidden = false;
}

function clearError(): void {
  errorElement.hidden = true;
  errorElement.textContent = "";
}

function selectedProvider(): PiProviderDescriptor | undefined {
  return providers.find((provider) => provider.id === providerSelect.value);
}

function renderAuthMethods(preferred?: string): void {
  const provider = selectedProvider();
  authMethodSelect.replaceChildren();
  for (const method of provider?.authMethods ?? []) {
    const option = document.createElement("option");
    option.value = method;
    option.textContent = method === "api_key" ? "API key" : "Account (OAuth)";
    authMethodSelect.append(option);
  }
  if (preferred !== undefined && provider?.authMethods.includes(preferred as PiAuthMethod)) {
    authMethodSelect.value = preferred;
  }
  authenticateButton.disabled = authenticating || provider === undefined || provider.authMethods.length === 0;
}

function renderModels(preferred?: string): void {
  const provider = selectedProvider();
  modelSelect.replaceChildren();
  for (const model of provider?.models ?? []) {
    const option = document.createElement("option");
    option.value = model.id;
    option.textContent = model.name;
    modelSelect.append(option);
  }
  if (preferred !== undefined && provider?.models.some((model) => model.id === preferred)) {
    modelSelect.value = preferred;
  }
  renderAuthMethods();
}

function renderProviders(preferredProvider?: string, preferredModel?: string): void {
  const previousProvider = preferredProvider ?? providerSelect.value;
  const previousModel = preferredModel ?? modelSelect.value;
  providerSelect.replaceChildren();
  for (const provider of providers.filter((candidate) => candidate.models.length > 0)) {
    const option = document.createElement("option");
    option.value = provider.id;
    option.textContent = provider.name;
    providerSelect.append(option);
  }
  if (previousProvider.length > 0 && providers.some((provider) => provider.id === previousProvider)) {
    providerSelect.value = previousProvider;
  } else if (providers.some((provider) => provider.id === "openai")) {
    providerSelect.value = "openai";
  }
  renderModels(previousModel);
}

function applyState(state: DesktopState): void {
  const firstState = currentState === undefined;
  currentState = state;
  setupSection.hidden = state.phase !== "setup";
  busySection.hidden = state.phase !== "testing" && state.phase !== "starting";
  readySection.hidden = state.phase !== "ready";
  if (firstState || providers !== state.providers) {
    providers = state.providers;
    renderProviders(state.configuration.provider, state.configuration.model);
  }
  if (firstState && state.configuration.workspace !== undefined) {
    workspaceInput.value = state.configuration.workspace;
  }
  if (state.error !== undefined) {
    showError(state.error);
  } else if (state.phase !== "setup") {
    clearError();
  }
  if (state.phase === "setup") {
    statusElement.textContent = "Node 26 e pi sono pronti. Configura il provider per continuare.";
  } else if (state.phase === "testing") {
    clearError();
    statusElement.textContent = "Test funzionale del modello in corso…";
    byId("busy-title").textContent = "Verifica del provider";
    byId("busy-message").textContent = "Invio di un prompt di prova al modello…";
  } else if (state.phase === "starting") {
    statusElement.textContent = "Avvio del server OnAir…";
    byId("busy-title").textContent = "Avvio dei servizi";
    byId("busy-message").textContent = "Generazione del token e preparazione del QR code…";
  } else {
    clearError();
    statusElement.textContent = "Server e pi sono attivi.";
    pairingUrlInput.value = state.pairingUrl ?? "";
    qrCodeImage.src = state.qrCode ?? "";
    byId("connection-info").textContent = state.tailscale?.diagnostic
      ?? "Server disponibile tramite HTTP locale.";
    const showLocalFallback = state.tailscale?.status === "ready" && state.localPairingUrl !== undefined;
    byId("local-fallback").hidden = !showLocalFallback;
    localPairingUrlInput.value = showLocalFallback ? state.localPairingUrl ?? "" : "";
    byId("ready-workspace").textContent = state.configuration.workspace ?? "";
  }
}

providerSelect.addEventListener("change", () => renderModels());

byId<HTMLButtonElement>("browse-workspace").addEventListener("click", () => {
  void window.onAir.chooseWorkspace().then((workspace) => {
    if (workspace !== undefined) {
      workspaceInput.value = workspace;
    }
  }).catch(showError);
});

authenticateButton.addEventListener("click", () => {
  const provider = selectedProvider();
  const method = authMethodSelect.value as PiAuthMethod;
  if (provider === undefined || (method !== "api_key" && method !== "oauth")) {
    showError("Seleziona un provider e un metodo di accesso");
    return;
  }
  authenticating = true;
  authenticateButton.disabled = true;
  clearError();
  authInteraction.hidden = false;
  authEvents.replaceChildren();
  statusElement.textContent = `Accesso a ${provider.name} in corso…`;
  void window.onAir.authenticate(provider.id, method).then(() => {
    authPromptForm.hidden = true;
    currentAuthPrompt = undefined;
    statusElement.textContent = `Accesso configurato per ${provider.name}. Ora puoi testare il modello.`;
  }).catch(showError).finally(() => {
    authenticating = false;
    authenticateButton.disabled = false;
  });
});

function addExternalLink(url: string, label: string): void {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "secondary";
  button.textContent = label;
  button.addEventListener("click", () => {
    void window.onAir.openExternal(url).catch(showError);
  });
  authEvents.append(button);
}

function showAuthEvent(event: PiAuthEvent): void {
  authInteraction.hidden = false;
  const message = document.createElement("p");
  if (event.type === "auth_url") {
    message.textContent = event.instructions ?? "Apri la pagina di accesso nel browser.";
    authEvents.append(message, document.createTextNode(event.url));
    addExternalLink(event.url, "Apri accesso");
  } else if (event.type === "device_code") {
    message.textContent = `Codice: ${event.userCode} — ${event.verificationUri}`;
    authEvents.append(message);
    addExternalLink(event.verificationUri, "Apri verifica");
  } else if (event.type === "info") {
    message.textContent = event.message;
    authEvents.append(message);
    for (const link of event.links ?? []) {
      addExternalLink(link.url, link.label ?? "Apri collegamento");
    }
  } else {
    message.textContent = event.message;
    authEvents.append(message);
  }
}

function showAuthPrompt(request: DesktopAuthPrompt): void {
  currentAuthPrompt = request;
  authInteraction.hidden = false;
  authPromptForm.hidden = false;
  authPromptLabel.textContent = request.prompt.message;
  const select = request.prompt.type === "select";
  authPromptSelect.hidden = !select;
  authPromptInput.hidden = select;
  authPromptInput.type = request.prompt.type === "secret" ? "password" : "text";
  authPromptInput.placeholder = "placeholder" in request.prompt ? request.prompt.placeholder ?? "" : "";
  authPromptInput.value = "";
  authPromptSelect.replaceChildren();
  if (request.prompt.type === "select") {
    for (const item of request.prompt.options) {
      const option = document.createElement("option");
      option.value = item.id;
      option.textContent = item.description === undefined ? item.label : `${item.label} — ${item.description}`;
      authPromptSelect.append(option);
    }
    authPromptSelect.focus();
  } else {
    authPromptInput.focus();
  }
}

byId<HTMLButtonElement>("submit-auth-prompt").addEventListener("click", () => {
  const request = currentAuthPrompt;
  if (request === undefined) {
    return;
  }
  const value = request.prompt.type === "select" ? authPromptSelect.value : authPromptInput.value;
  void window.onAir.respondToAuth(request.requestId, value).then(() => {
    if (currentAuthPrompt?.requestId === request.requestId) {
      currentAuthPrompt = undefined;
      authPromptForm.hidden = true;
      authPromptInput.value = "";
    }
  }).catch(showError);
});

byId<HTMLButtonElement>("cancel-auth-prompt").addEventListener("click", () => {
  const request = currentAuthPrompt;
  if (request !== undefined) {
    void window.onAir.cancelAuthPrompt(request.requestId).catch(showError);
  }
});

setupForm.addEventListener("submit", (event) => {
  event.preventDefault();
  clearError();
  const provider = selectedProvider();
  if (provider === undefined || modelSelect.value.length === 0) {
    showError("Seleziona provider e modello");
    return;
  }
  void window.onAir.start({
    workspace: workspaceInput.value.trim(),
    provider: provider.id,
    model: modelSelect.value,
  }).catch(showError);
});

byId<HTMLButtonElement>("open-chat").addEventListener("click", () => {
  void window.onAir.openChat().catch(showError);
});

byId<HTMLButtonElement>("copy-url").addEventListener("click", () => {
  void window.onAir.copyPairingUrl().then(() => {
    statusElement.textContent = "URL copiato negli appunti.";
  }).catch(showError);
});

byId<HTMLButtonElement>("restart").addEventListener("click", () => {
  clearError();
  void window.onAir.restart().catch(showError);
});

byId<HTMLButtonElement>("change-configuration").addEventListener("click", () => {
  clearError();
  void window.onAir.stop().catch(showError);
});

window.onAir.onStateChanged(applyState);
window.onAir.onAuthEvent(showAuthEvent);
window.onAir.onAuthPrompt(showAuthPrompt);
void window.onAir.getState().then(applyState).catch(showError);
