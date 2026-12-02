import type {
  PiAuthEvent,
  PiAuthMethod,
  PiAuthPrompt,
  PiProviderSelection,
} from "@onair/pi-adapter";

import type { DesktopState } from "./application.ts";

export interface DesktopAuthPrompt {
  requestId: string;
  prompt: PiAuthPrompt;
}

export interface OnAirRendererApi {
  getState(): Promise<DesktopState>;
  chooseWorkspace(): Promise<string | undefined>;
  authenticate(providerId: string, method: PiAuthMethod): Promise<void>;
  respondToAuth(requestId: string, value: string): Promise<void>;
  cancelAuthPrompt(requestId: string): Promise<void>;
  start(selection: PiProviderSelection): Promise<void>;
  restart(): Promise<void>;
  stop(): Promise<void>;
  openChat(): Promise<void>;
  copyPairingUrl(): Promise<void>;
  openExternal(url: string): Promise<void>;
  onStateChanged(callback: (state: DesktopState) => void): () => void;
  onAuthPrompt(callback: (request: DesktopAuthPrompt) => void): () => void;
  onAuthEvent(callback: (event: PiAuthEvent) => void): () => void;
}

declare global {
  interface Window {
    onAir: OnAirRendererApi;
  }
}
