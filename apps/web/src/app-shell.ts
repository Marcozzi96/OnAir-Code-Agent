import type { InteractionRequest, SessionSnapshot } from "@onair/core";
import { html, nothing, type TemplateResult } from "lit";
import { live } from "lit/directives/live.js";

export type ConnectionStatus = "connecting" | "connected" | "reconnecting" | "offline";

export interface SessionListItem {
  sessionId: string;
  workspace: string;
}

export interface AppView {
  snapshot: SessionSnapshot | null;
  sessions: readonly SessionListItem[];
  workspace: string;
  draft: string;
  connection: ConnectionStatus;
  error: string | null;
  installAvailable: boolean;
}

export interface AppHandlers {
  onWorkspaceInput(value: string): void;
  onDraftInput(value: string): void;
  onNewSession(): void;
  onLoadSessions(): void;
  onResume(sessionId: string): void;
  onSend(): void;
  onSteer(): void;
  onFollowUp(): void;
  onStop(): void;
  onCancelFollowUp(followUpId: string): void;
  onInteractionResponse(response: unknown): void;
  onInstall(): void;
}

const connectionLabels: Record<ConnectionStatus, string> = {
  connecting: "Connessione in corso",
  connected: "Connesso",
  reconnecting: "Riconnessione in corso",
  offline: "Offline",
};

export function appShell(view: AppView, handlers: AppHandlers): TemplateResult {
  const snapshot = view.snapshot;
  const busy = snapshot?.phase === "running" || snapshot?.phase === "awaiting_response";
  return html`
    <div class="app-shell">
      <header class="topbar">
        <div class="brand"><span class="brand-mark" aria-hidden="true"></span><h1>OnAir</h1></div>
        <div class="topbar-actions">
          ${view.installAvailable ? html`<button class="secondary" @click=${handlers.onInstall}>Installa app</button>` : nothing}
          <span class="connection ${view.connection}" role="status" aria-live="polite">
            <span aria-hidden="true"></span>${connectionLabels[view.connection]}
          </span>
        </div>
      </header>
      <div class="workspace-layout">
        <aside class="sidebar" aria-label="Gestione sessioni">
          <form @submit=${(event: Event) => { event.preventDefault(); handlers.onLoadSessions(); }}>
            <label for="workspace">Workspace</label>
            <div class="workspace-control">
              <input id="workspace" name="workspace" type="text" autocomplete="off"
                placeholder="Percorso assoluto" .value=${live(view.workspace)}
                @input=${(event: InputEvent) => handlers.onWorkspaceInput((event.target as HTMLInputElement).value)} />
              <button class="secondary" type="submit" title="Carica sessioni">Carica sessioni</button>
            </div>
          </form>
          <button class="primary new-session" ?disabled=${view.workspace.trim().length === 0}
            @click=${handlers.onNewSession}>Nuova sessione</button>
          <nav aria-label="Sessioni">
            <h2>Sessioni</h2>
            ${view.sessions.length === 0
              ? html`<p class="muted">Nessuna sessione caricata.</p>`
              : html`<ul class="session-list">${view.sessions.map((session) => html`
                <li><button class="session-button ${snapshot?.sessionId === session.sessionId ? "active" : ""}"
                  aria-current=${snapshot?.sessionId === session.sessionId ? "page" : nothing}
                  @click=${() => handlers.onResume(session.sessionId)}>
                  <span>${session.sessionId}</span><small>${session.workspace}</small>
                </button></li>`)}</ul>`}
          </nav>
        </aside>
        <main>
          ${view.error === null ? nothing : html`<div class="error" role="alert">${view.error}</div>`}
          ${snapshot === null ? welcomeView() : sessionView(view, handlers, busy)}
        </main>
      </div>
    </div>`;
}

function welcomeView(): TemplateResult {
  return html`<section class="empty-state">
    <div class="empty-icon" aria-hidden="true">⌁</div>
    <h2>La tua sessione pi, ovunque.</h2>
    <p>Inserisci il percorso del workspace e crea una sessione, oppure riprendine una esistente.</p>
  </section>`;
}

function sessionView(view: AppView, handlers: AppHandlers, busy: boolean): TemplateResult {
  const snapshot = view.snapshot!;
  return html`
    <section class="chat-panel" aria-label="Sessione attiva">
      <div class="session-heading">
        <div><p class="eyebrow">Sessione attiva</p><h2>${snapshot.sessionId}</h2></div>
        <span class="phase">${phaseLabel(snapshot.phase)}</span>
      </div>
      <ol class="messages" aria-label="Conversazione" aria-live="polite">
        ${snapshot.messages.length === 0 ? html`<li class="no-messages">Nessun messaggio. Inizia la conversazione.</li>` : nothing}
        ${snapshot.messages.map((message) => html`<li class="message-row ${message.role}">
          <article class="message">
            <header>${message.role === "assistant" ? "pi" : "Tu"}</header>
            <p>${message.content}${message.role === "assistant" && message.content.length === 0 && busy ? "…" : nothing}</p>
          </article>
        </li>`)}
      </ol>
      ${snapshot.followUps.length === 0 && !busy ? nothing : html`<div class="activity">
        <div><h3>Follow-up</h3>
          <ul aria-label="Follow-up in coda">${snapshot.followUps.map((followUp) => html`
            <li><span>${followUp.text}</span><button class="icon-button" aria-label="Annulla follow-up"
              title="Annulla follow-up" @click=${() => handlers.onCancelFollowUp(followUp.id)}>Annulla</button></li>`)}
          </ul></div>
        ${busy ? html`<button class="stop" @click=${handlers.onStop}>Interrompi</button>` : nothing}
      </div>`}
      ${snapshot.interaction === null ? composerView(view, handlers) : interactionView(snapshot.interaction, handlers)}
    </section>`;
}

function composerView(view: AppView, handlers: AppHandlers): TemplateResult {
  const running = view.snapshot?.phase === "running";
  const waiting = view.snapshot?.phase === "awaiting_response";
  return html`<form class="composer" @submit=${(event: Event) => { event.preventDefault(); handlers.onSend(); }}>
    <label for="message">Messaggio</label>
    <textarea id="message" name="message" rows="3" .value=${live(view.draft)}
      placeholder=${running ? "Scrivi uno steer o un follow-up" : "Scrivi un messaggio a pi"}
      ?disabled=${waiting}
      @input=${(event: InputEvent) => handlers.onDraftInput((event.target as HTMLTextAreaElement).value)}
      @keydown=${(event: KeyboardEvent) => {
        if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault();
          running ? handlers.onSteer() : handlers.onSend();
        }
      }}></textarea>
    <div class="composer-actions">
      ${running ? html`
        <button class="secondary" type="button" @click=${handlers.onFollowUp}>Accoda</button>
        <button class="primary" type="button" @click=${handlers.onSteer}>Steer</button>`
        : html`<button class="primary" type="submit" ?disabled=${waiting}>Invia</button>`}
    </div>
  </form>`;
}

function interactionView(request: InteractionRequest, handlers: AppHandlers): TemplateResult {
  return html`<section class="interaction" role="dialog" aria-modal="false" aria-labelledby="interaction-title">
    <p class="eyebrow">Richiesta di pi</p>
    <h2 id="interaction-title">${request.prompt}</h2>
    ${request.kind === "confirm" ? html`<div class="interaction-actions">
      <button class="secondary" @click=${() => handlers.onInteractionResponse({ confirmed: false })}>Rifiuta</button>
      <button class="primary" @click=${() => handlers.onInteractionResponse({ confirmed: true })}>Conferma</button>
    </div>` : interactionInput(request, handlers)}
    <button class="text-button" @click=${() => handlers.onInteractionResponse({ cancelled: true })}>Annulla richiesta</button>
  </section>`;
}

function interactionInput(request: InteractionRequest, handlers: AppHandlers): TemplateResult {
  const options = selectOptions(request.payload);
  const prefill = payloadText(request.payload, "prefill");
  const placeholder = payloadText(request.payload, "placeholder");
  return html`<form class="interaction-form" @submit=${(event: SubmitEvent) => {
    event.preventDefault();
    const data = new FormData(event.target as HTMLFormElement);
    handlers.onInteractionResponse({ value: String(data.get("value") ?? "") });
  }}>
    <label for="interaction-value">Risposta</label>
    ${request.kind === "select"
      ? html`<select id="interaction-value" name="value">${options.map((option) => html`<option value=${option}>${option}</option>`)}</select>`
      : request.kind === "editor"
        ? html`<textarea id="interaction-value" name="value" rows="6" .value=${prefill}></textarea>`
        : html`<input id="interaction-value" name="value" type="text" autocomplete="off" placeholder=${placeholder} />`}
    <button class="primary" type="submit">Rispondi</button>
  </form>`;
}

function payloadText(payload: unknown, key: "prefill" | "placeholder"): string {
  if (typeof payload !== "object" || payload === null || !(key in payload)) {
    return "";
  }
  const value = (payload as Record<string, unknown>)[key];
  return typeof value === "string" ? value : "";
}

function selectOptions(payload: unknown): string[] {
  if (typeof payload !== "object" || payload === null || !("options" in payload) || !Array.isArray(payload.options)) {
    return [];
  }
  return payload.options.filter((option): option is string => typeof option === "string");
}

function phaseLabel(phase: SessionSnapshot["phase"]): string {
  switch (phase) {
    case "idle": return "In attesa di un messaggio";
    case "running": return "pi sta lavorando";
    case "awaiting_response": return "Richiede una risposta";
    case "error": return "Errore";
  }
}
