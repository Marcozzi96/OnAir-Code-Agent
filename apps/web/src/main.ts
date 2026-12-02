import type { ClientCommand, CoreEvent, SessionSnapshot } from "@onair/core";
import { render } from "lit";

import { appShell, type AppHandlers, type AppView, type SessionListItem } from "./app-shell.ts";
import { reduceSessionSnapshot } from "./session-state.ts";

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
}

class BrowserApp {
  readonly #root: HTMLDivElement;
  readonly #handlers: AppHandlers;
  #view: AppView;
  #socket: WebSocket | null = null;
  #retryTimer: number | null = null;
  #retryDelay = 250;
  #installPrompt: BeforeInstallPromptEvent | null = null;

  constructor(root: HTMLDivElement) {
    this.#root = root;
    this.#view = {
      snapshot: null,
      sessions: [],
      workspace: "",
      draft: "",
      connection: navigator.onLine ? "connecting" : "offline",
      error: null,
      installAvailable: false,
    };
    this.#handlers = {
      onWorkspaceInput: (workspace) => this.#update({ workspace }),
      onDraftInput: (draft) => { this.#view.draft = draft; },
      onNewSession: () => this.#newSession(),
      onLoadSessions: () => { void this.#loadSessions(); },
      onResume: (sessionId) => this.#send({ type: "session.resume", sessionId }),
      onSend: () => this.#sendPrompt(),
      onSteer: () => this.#steer(),
      onFollowUp: () => this.#followUp(),
      onStop: () => this.#send({ type: "prompt.stop" }),
      onCancelFollowUp: (followUpId) => this.#send({ type: "follow_up.cancel", followUpId }),
      onInteractionResponse: (response) => {
        const requestId = this.#view.snapshot?.interaction?.id;
        if (requestId !== undefined) {
          this.#send({ type: "interaction.respond", requestId, response });
        }
      },
      onInstall: () => { void this.#install(); },
    };
    this.#render();
    this.#connect();
    window.addEventListener("online", () => {
      this.#update({ connection: "connecting" });
      this.#connect();
    });
    window.addEventListener("offline", () => {
      this.#update({ connection: "offline" });
      this.#socket?.close();
    });
    window.addEventListener("beforeinstallprompt", (event) => {
      event.preventDefault();
      this.#installPrompt = event as BeforeInstallPromptEvent;
      this.#update({ installAvailable: true });
    });
    window.addEventListener("appinstalled", () => {
      this.#installPrompt = null;
      this.#update({ installAvailable: false });
    });
  }

  #update(patch: Partial<AppView>): void {
    this.#view = { ...this.#view, ...patch };
    this.#render();
  }

  #render(): void {
    render(appShell(this.#view, this.#handlers), this.#root);
  }

  #connect(): void {
    if (!navigator.onLine || this.#socket?.readyState === WebSocket.OPEN || this.#socket?.readyState === WebSocket.CONNECTING) {
      return;
    }
    if (this.#retryTimer !== null) {
      window.clearTimeout(this.#retryTimer);
      this.#retryTimer = null;
    }
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(`${protocol}//${window.location.host}/ws`);
    this.#socket = socket;
    socket.addEventListener("open", () => {
      if (this.#socket !== socket) {
        return;
      }
      this.#retryDelay = 250;
      this.#update({ connection: "connected", error: null });
      void this.#recover();
      if (this.#view.workspace.trim().length > 0) {
        void this.#loadSessions();
      }
    });
    socket.addEventListener("message", (event) => {
      if (this.#socket !== socket || typeof event.data !== "string") {
        return;
      }
      try {
        this.#applyEvent(JSON.parse(event.data) as CoreEvent);
      } catch {
        this.#update({ error: "Il server ha inviato un evento non valido" });
      }
    });
    socket.addEventListener("close", () => {
      if (this.#socket !== socket) {
        return;
      }
      this.#socket = null;
      if (!navigator.onLine) {
        this.#update({ connection: "offline" });
        return;
      }
      this.#update({ connection: "reconnecting" });
      this.#retryTimer = window.setTimeout(() => this.#connect(), this.#retryDelay);
      this.#retryDelay = Math.min(this.#retryDelay * 2, 5_000);
    });
    socket.addEventListener("error", () => socket.close());
  }

  #applyEvent(event: CoreEvent): void {
    if (event.type === "session.error") {
      this.#update({ error: event.error.message });
      return;
    }
    const previousSessionId = this.#view.snapshot?.sessionId;
    const snapshot = reduceSessionSnapshot(this.#view.snapshot, event);
    this.#update({ snapshot, error: null });
    if (snapshot !== null && snapshot.sessionId !== previousSessionId) {
      this.#view.workspace = snapshot.workspace;
      this.#render();
      void this.#loadSessions();
    }
  }

  async #recover(): Promise<void> {
    try {
      const response = await fetch("/api/session");
      if (!response.ok) {
        throw new Error(await responseError(response));
      }
      const body = await response.json() as { snapshot: SessionSnapshot | null };
      if (body.snapshot !== null || this.#view.snapshot === null) {
        this.#update({ snapshot: body.snapshot });
        if (body.snapshot !== null) {
          this.#view.workspace = body.snapshot.workspace;
          this.#render();
        }
      }
    } catch (error) {
      this.#update({ error: errorMessage(error) });
    }
  }

  async #loadSessions(): Promise<void> {
    const workspace = this.#view.workspace.trim();
    if (workspace.length === 0) {
      this.#update({ error: "Inserisci il percorso assoluto del workspace" });
      return;
    }
    try {
      const response = await fetch(`/api/sessions?workspace=${encodeURIComponent(workspace)}`);
      if (!response.ok) {
        throw new Error(await responseError(response));
      }
      const body = await response.json() as { sessions: readonly SessionListItem[] };
      this.#update({ sessions: body.sessions, error: null });
    } catch (error) {
      this.#update({ error: errorMessage(error) });
    }
  }

  #newSession(): void {
    const workspace = this.#view.workspace.trim();
    if (workspace.length === 0) {
      this.#update({ error: "Inserisci il percorso assoluto del workspace" });
      return;
    }
    this.#send({ type: "session.new", workspace });
  }

  #sendPrompt(): void {
    const text = this.#view.draft.trim();
    if (text.length === 0) {
      this.#update({ error: "Scrivi un messaggio prima di inviare" });
      return;
    }
    if (this.#send({ type: "prompt.send", text })) {
      this.#update({ draft: "" });
    }
  }

  #steer(): void {
    const text = this.#view.draft.trim();
    if (text.length > 0 && this.#send({ type: "prompt.steer", text })) {
      this.#update({ draft: "" });
    }
  }

  #followUp(): void {
    const text = this.#view.draft.trim();
    if (text.length > 0 && this.#send({ type: "prompt.follow_up", text })) {
      this.#update({ draft: "" });
    }
  }

  #send(command: ClientCommand): boolean {
    if (this.#socket?.readyState !== WebSocket.OPEN) {
      this.#update({ error: "Connessione non disponibile. Riprova tra un momento." });
      return false;
    }
    this.#socket.send(JSON.stringify(command));
    this.#update({ error: null });
    return true;
  }

  async #install(): Promise<void> {
    if (this.#installPrompt === null) {
      return;
    }
    await this.#installPrompt.prompt();
    this.#installPrompt = null;
    this.#update({ installAvailable: false });
  }
}

async function responseError(response: Response): Promise<string> {
  if (response.status === 401) {
    return "Associazione richiesta. Apri il nuovo URL di pairing mostrato da OnAir.";
  }
  try {
    const body = await response.json() as { error?: { message?: string } | string };
    if (typeof body.error === "string") {
      return body.error;
    }
    return body.error?.message ?? `Richiesta non riuscita (${response.status})`;
  } catch {
    return `Richiesta non riuscita (${response.status})`;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Operazione non riuscita";
}

const root = document.querySelector<HTMLDivElement>("#app");
if (root === null) {
  throw new Error("Elemento #app mancante");
}
new BrowserApp(root);

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  });
}
