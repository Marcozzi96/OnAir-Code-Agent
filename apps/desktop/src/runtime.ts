import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export function resolveNodeRuntimePath(
  resourcesPath = process.resourcesPath,
  packaged = false,
  platform = process.platform,
): string {
  const executable = platform === "win32" ? "node.exe" : "node";
  if (packaged) {
    return join(resourcesPath, "node-runtime", executable);
  }
  const packagePath = fileURLToPath(import.meta.resolve("node/package.json"));
  return join(dirname(packagePath), "bin", executable);
}

export function resolvePiWorkerPath(): string {
  return fileURLToPath(import.meta.resolve("@onair/pi-adapter/packaging-worker"));
}

export function resolveWebRoot(resourcesPath = process.resourcesPath, packaged = false): string {
  if (process.env.ONAIR_WEB_ROOT !== undefined) {
    return process.env.ONAIR_WEB_ROOT;
  }
  return packaged
    ? join(resourcesPath, "web")
    : fileURLToPath(new URL("../../web/dist/", import.meta.url));
}
