import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, resolve, sep } from "node:path";
import type { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";

import {
  ContractError,
  parseClientCommand,
  type CoreEvent,
  type OnAirError,
  type OnAirErrorCode,
} from "@onair/core";
import { PiAdapterError, type PiAdapter } from "@onair/pi-adapter";
import { WebSocket, WebSocketServer } from "ws";

import { SessionCoordinator } from "./session-coordinator.ts";

const COOKIE_NAME = "onair_association";
const MAX_BODY_BYTES = 64 * 1024;

export interface OnAirServerOptions {
  adapter: PiAdapter;
  host?: string;
  port?: number;
  token?: string;
  allowedHosts?: readonly string[];
  webRoot?: string;
}

export class ServerStartError extends Error {
  readonly code: "port_in_use" | "listen_failed";

  constructor(code: "port_in_use" | "listen_failed", message: string, cause: unknown) {
    super(message, { cause });
    this.name = "ServerStartError";
    this.code = code;
  }
}

export class OnAirServer {
  readonly #host: string;
  readonly #requestedPort: number;
  readonly #allowedHosts: Set<string>;
  readonly #secureHosts = new Set<string>();
  readonly #pairingToken: string;
  readonly #webRoot: string;
  readonly #associations = new Set<string>();
  readonly #coordinator: SessionCoordinator;
  readonly #http: Server;
  readonly #webSockets: WebSocketServer;
  readonly #clients = new Set<WebSocket>();
  #port: number | null = null;
  #closing: Promise<void> | null = null;

  constructor(options: OnAirServerOptions) {
    this.#host = options.host ?? "127.0.0.1";
    this.#requestedPort = options.port ?? 0;
    this.#pairingToken = options.token ?? randomBytes(32).toString("base64url");
    this.#webRoot = resolve(options.webRoot ?? defaultWebRoot());
    this.#allowedHosts = new Set([
      "127.0.0.1",
      "localhost",
      "::1",
      ...options.allowedHosts ?? [],
      this.#host,
    ].map((host) => host.toLowerCase()));
    this.#coordinator = new SessionCoordinator(options.adapter);
    this.#http = createServer((request, response) => {
      void this.#handleRequest(request, response).catch((error: unknown) => {
        this.#sendError(response, error);
      });
    });
    this.#http.on("upgrade", (request, socket, head) => {
      this.#handleUpgrade(request, socket, head);
    });
    this.#webSockets = new WebSocketServer({
      noServer: true,
      maxPayload: MAX_BODY_BYTES,
      perMessageDeflate: false,
    });
  }

  get host(): string {
    return this.#host;
  }

  get port(): number {
    return this.#port ?? this.#requestedPort;
  }

  get pairingToken(): string {
    return this.#pairingToken;
  }

  get baseUrl(): string {
    if (this.#port === null) {
      throw new Error("Il server non è in ascolto");
    }
    const host = this.#host.includes(":") ? `[${this.#host}]` : this.#host;
    return `http://${host}:${this.#port}`;
  }

  get webSocketUrl(): string {
    return this.baseUrl.replace(/^http:/, "ws:");
  }

  get pairingUrl(): string {
    return this.pairingUrlFor(this.baseUrl);
  }

  pairingUrlFor(origin: string): string {
    const url = new URL(origin);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.origin !== origin.replace(/\/$/, "")) {
      throw new Error("Origine pubblica non valida");
    }
    return `${url.origin}/pair?token=${encodeURIComponent(this.#pairingToken)}`;
  }

  enableTailscaleHost(hostname: string): void {
    const normalized = hostname.toLowerCase();
    const url = new URL(`https://${normalized}`);
    if (url.hostname !== normalized || url.port.length > 0) {
      throw new Error("Hostname Tailscale non valido");
    }
    this.#allowedHosts.add(normalized);
    this.#secureHosts.add(normalized);
  }

  async listen(): Promise<void> {
    if (this.#port !== null) {
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const onError = (error: NodeJS.ErrnoException): void => {
        reject(new ServerStartError(
          error.code === "EADDRINUSE" ? "port_in_use" : "listen_failed",
          error.code === "EADDRINUSE"
            ? `La porta ${this.#requestedPort} è già in uso`
            : "Impossibile avviare il server OnAir",
          error,
        ));
      };
      this.#http.once("error", onError);
      this.#http.listen(this.#requestedPort, this.#host, () => {
        this.#http.off("error", onError);
        const address = this.#http.address();
        if (address === null || typeof address === "string") {
          reject(new ServerStartError("listen_failed", "Indirizzo del server non disponibile", null));
          return;
        }
        this.#port = address.port;
        resolve();
      });
    });
  }

  close(): Promise<void> {
    this.#closing ??= this.#close();
    return this.#closing;
  }

  async #close(): Promise<void> {
    await this.#coordinator.close();
    for (const client of this.#clients) {
      client.terminate();
    }
    this.#clients.clear();
    await new Promise<void>((resolve) => this.#webSockets.close(() => resolve()));
    if (this.#http.listening) {
      await new Promise<void>((resolve, reject) => {
        this.#http.close((error) => error === undefined ? resolve() : reject(error));
        this.#http.closeAllConnections();
      });
    }
    this.#port = null;
  }

  async #handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    response.setHeader("Cache-Control", "no-store");
    const url = new URL(request.url ?? "/", "http://localhost");

    if (url.pathname === "/pair") {
      if (request.method !== "GET") {
        sendJson(response, 405, { error: "Metodo non consentito" });
        return;
      }
      if (!this.#isTrustedOrigin(request) || !this.#validPairingToken(url.searchParams.get("token"))) {
        sendJson(response, 403, { error: "Pairing non valido" });
        return;
      }
      const association = randomBytes(32).toString("base64url");
      this.#associations.add(association);
      const secure = this.#secureHosts.has(requestHostname(request.headers.host));
      response.writeHead(302, {
        Location: "/",
        "Set-Cookie": `${COOKIE_NAME}=${association}; Path=/; HttpOnly; SameSite=Strict${secure ? "; Secure" : ""}`,
      });
      response.end();
      return;
    }

    if (!url.pathname.startsWith("/api/")) {
      await this.#serveWebApp(request, response, url.pathname);
      return;
    }
    if (!this.#isAssociated(request)) {
      sendJson(response, 401, { error: "Associazione richiesta" });
      return;
    }
    if (!this.#isTrustedOrigin(request, request.method === "POST")) {
      sendJson(response, 403, { error: "Origine non attendibile" });
      return;
    }

    if (url.pathname === "/api/session" && request.method === "GET") {
      sendJson(response, 200, { snapshot: this.#coordinator.snapshot });
      return;
    }
    if (url.pathname === "/api/sessions" && request.method === "GET") {
      const workspace = url.searchParams.get("workspace") ?? "";
      const sessions = await this.#coordinator.listSessions(workspace);
      sendJson(response, 200, { sessions });
      return;
    }
    if (url.pathname === "/api/commands" && request.method === "POST") {
      if (!request.headers["content-type"]?.toLowerCase().startsWith("application/json")) {
        sendJson(response, 415, { error: "Content-Type application/json richiesto" });
        return;
      }
      const command = parseClientCommand(await readJsonBody(request));
      await this.#coordinator.execute(command);
      sendJson(response, 200, { snapshot: this.#coordinator.snapshot });
      return;
    }
    sendJson(response, 404, { error: "API non trovata" });
  }

  async #serveWebApp(request: IncomingMessage, response: ServerResponse, pathname: string): Promise<void> {
    if (request.method !== "GET" && request.method !== "HEAD") {
      sendJson(response, 405, { error: "Metodo non consentito" });
      return;
    }
    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(pathname);
    } catch {
      sendJson(response, 400, { error: "Percorso non valido" });
      return;
    }
    if (decodedPath.includes("\0")) {
      sendJson(response, 400, { error: "Percorso non valido" });
      return;
    }
    const filePath = resolve(this.#webRoot, `.${decodedPath === "/" ? "/index.html" : decodedPath}`);
    if (filePath !== this.#webRoot && !filePath.startsWith(`${this.#webRoot}${sep}`)) {
      sendJson(response, 403, { error: "Percorso non consentito" });
      return;
    }
    try {
      const body = await readFile(filePath);
      response.writeHead(200, {
        "Content-Type": contentType(filePath),
        "Content-Length": body.length,
        "X-Content-Type-Options": "nosniff",
      });
      response.end(request.method === "HEAD" ? undefined : body);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT" || (error as NodeJS.ErrnoException).code === "EISDIR") {
        sendJson(response, 404, { error: "Risorsa non trovata" });
        return;
      }
      throw error;
    }
  }

  #handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (url.pathname !== "/ws") {
      rejectUpgrade(socket, 404, "Not Found");
      return;
    }
    if (!this.#isAssociated(request)) {
      rejectUpgrade(socket, 401, "Unauthorized");
      return;
    }
    if (!this.#isTrustedOrigin(request, true)) {
      rejectUpgrade(socket, 403, "Forbidden");
      return;
    }
    this.#webSockets.handleUpgrade(request, socket, head, (client) => {
      this.#acceptClient(client);
    });
  }

  #acceptClient(client: WebSocket): void {
    this.#clients.add(client);
    client.on("error", () => {});
    const unsubscribe = this.#coordinator.subscribe((event) => sendEvent(client, event));
    client.on("close", () => {
      unsubscribe();
      this.#clients.delete(client);
    });
    client.on("message", (data, isBinary) => {
      if (isBinary) {
        sendErrorEvent(client, {
          code: "invalid_command",
          message: "Sono consentiti soltanto messaggi JSON testuali",
          retryable: false,
        });
        return;
      }
      try {
        const command = parseClientCommand(JSON.parse(data.toString()));
        void this.#coordinator.execute(command).catch((error: unknown) => {
          sendErrorEvent(client, normalizeError(error));
        });
      } catch (error) {
        sendErrorEvent(client, normalizeError(error));
      }
    });
    if (this.#coordinator.snapshot !== null) {
      sendEvent(client, { type: "session.snapshot", snapshot: this.#coordinator.snapshot });
    }
  }

  #isAssociated(request: IncomingMessage): boolean {
    const association = parseCookies(request.headers.cookie)[COOKIE_NAME];
    return association !== undefined && this.#associations.has(association);
  }

  #validPairingToken(token: string | null): boolean {
    if (token === null) {
      return false;
    }
    const expected = Buffer.from(this.#pairingToken);
    const received = Buffer.from(token);
    return expected.length === received.length && timingSafeEqual(expected, received);
  }

  #isTrustedOrigin(request: IncomingMessage, required = false): boolean {
    const host = request.headers.host;
    if (host === undefined || !this.#allowedHost(host)) {
      return false;
    }
    const origin = request.headers.origin;
    if (origin === undefined) {
      return !required;
    }
    try {
      const parsed = new URL(origin);
      return (parsed.protocol === "http:" || parsed.protocol === "https:")
        && parsed.host.toLowerCase() === host.toLowerCase()
        && this.#allowedHost(parsed.host);
    } catch {
      return false;
    }
  }

  #allowedHost(hostHeader: string): boolean {
    try {
      const hostname = new URL(`http://${hostHeader}`).hostname.toLowerCase();
      return this.#allowedHosts.has(hostname.startsWith("[") ? hostname.slice(1, -1) : hostname);
    } catch {
      return false;
    }
  }

  #sendError(response: ServerResponse, error: unknown): void {
    if (response.headersSent || response.destroyed) {
      response.destroy();
      return;
    }
    const normalized = normalizeError(error);
    sendJson(response, errorStatus(normalized.code), { error: normalized });
  }
}

function defaultWebRoot(): string {
  const moduleDirectory = fileURLToPath(new URL(".", import.meta.url));
  const compiled = moduleDirectory.endsWith(`${sep}dist${sep}src${sep}`);
  const serverRoot = resolve(moduleDirectory, compiled ? "../.." : "..");
  return resolve(serverRoot, "../web/dist");
}

function contentType(filePath: string): string {
  switch (extname(filePath).toLowerCase()) {
    case ".html": return "text/html; charset=utf-8";
    case ".js": return "text/javascript; charset=utf-8";
    case ".css": return "text/css; charset=utf-8";
    case ".json": return "application/json; charset=utf-8";
    case ".webmanifest": return "application/manifest+json; charset=utf-8";
    case ".png": return "image/png";
    case ".svg": return "image/svg+xml";
    case ".woff2": return "font/woff2";
    default: return "application/octet-stream";
  }
}

function sendEvent(client: WebSocket, event: CoreEvent): void {
  if (client.readyState === WebSocket.OPEN) {
    client.send(JSON.stringify(event));
  }
}

function sendErrorEvent(client: WebSocket, error: OnAirError): void {
  sendEvent(client, { type: "session.error", error });
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

function rejectUpgrade(socket: Duplex, status: number, message: string): void {
  socket.end(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\n\r\n`);
}

function requestHostname(hostHeader: string | undefined): string {
  if (hostHeader === undefined) {
    return "";
  }
  try {
    const hostname = new URL(`http://${hostHeader}`).hostname.toLowerCase();
    return hostname.startsWith("[") ? hostname.slice(1, -1) : hostname;
  } catch {
    return "";
  }
}

function parseCookies(header: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  for (const entry of header?.split(";") ?? []) {
    const separator = entry.indexOf("=");
    if (separator <= 0) {
      continue;
    }
    try {
      cookies[entry.slice(0, separator).trim()] = decodeURIComponent(entry.slice(separator + 1).trim());
    } catch {}
  }
  return cookies;
}

async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) {
      throw new ContractError("Il messaggio supera la dimensione massima consentita");
    }
    chunks.push(buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new ContractError("JSON non valido");
  }
}

function normalizeError(error: unknown): OnAirError {
  if (error instanceof ContractError || error instanceof SyntaxError) {
    return { code: "invalid_command", message: error.message, retryable: false };
  }
  if (error instanceof PiAdapterError) {
    return {
      code: error.code,
      message: error.message,
      retryable: ["pi_unavailable", "pi_crashed", "provider_error"].includes(error.code),
    };
  }
  return { code: "internal_error", message: "Errore interno del server", retryable: false };
}

function errorStatus(code: OnAirErrorCode): number {
  switch (code) {
    case "invalid_command":
      return 400;
    case "session_not_found":
    case "follow_up_not_found":
      return 404;
    case "session_busy":
      return 409;
    case "interaction_expired":
      return 410;
    case "provider_error":
      return 502;
    case "pi_unavailable":
    case "pi_crashed":
      return 503;
    default:
      return 500;
  }
}
