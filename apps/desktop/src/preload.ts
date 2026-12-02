import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

import type {
  PiAuthEvent,
  PiAuthMethod,
  PiProviderSelection,
} from "@onair/pi-adapter";

import type { DesktopState } from "./application.ts";
import type { DesktopAuthPrompt, OnAirRendererApi } from "./renderer-api.ts";

function subscribe<T>(channel: string, callback: (value: T) => void): () => void {
  const listener = (_event: IpcRendererEvent, value: T): void => callback(value);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.off(channel, listener);
}

const api: OnAirRendererApi = {
  getState: () => ipcRenderer.invoke("desktop:get-state") as Promise<DesktopState>,
  chooseWorkspace: () => ipcRenderer.invoke("desktop:choose-workspace") as Promise<string | undefined>,
  authenticate: (providerId: string, method: PiAuthMethod) => ipcRenderer.invoke(
    "desktop:authenticate",
    providerId,
    method,
  ) as Promise<void>,
  respondToAuth: (requestId: string, value: string) => ipcRenderer.invoke(
    "desktop:auth-response",
    requestId,
    value,
    false,
  ) as Promise<void>,
  cancelAuthPrompt: (requestId: string) => ipcRenderer.invoke(
    "desktop:auth-response",
    requestId,
    "",
    true,
  ) as Promise<void>,
  start: (selection: PiProviderSelection) => ipcRenderer.invoke("desktop:start", selection) as Promise<void>,
  restart: () => ipcRenderer.invoke("desktop:restart") as Promise<void>,
  stop: () => ipcRenderer.invoke("desktop:stop") as Promise<void>,
  openChat: () => ipcRenderer.invoke("desktop:open-chat") as Promise<void>,
  copyPairingUrl: () => ipcRenderer.invoke("desktop:copy-pairing-url") as Promise<void>,
  openExternal: (url: string) => ipcRenderer.invoke("desktop:open-external", url) as Promise<void>,
  onStateChanged: (callback) => subscribe("desktop:state-changed", callback),
  onAuthPrompt: (callback) => subscribe("desktop:auth-prompt", callback),
  onAuthEvent: (callback) => subscribe("desktop:auth-event", callback),
};

contextBridge.exposeInMainWorld("onAir", api);
