import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export function resolveNodeRuntimePath(): string {
  const packagePath = fileURLToPath(import.meta.resolve("node/package.json"));
  const executable = process.platform === "win32" ? "node.exe" : "node";
  return join(dirname(packagePath), "bin", executable);
}

export function resolvePiWorkerPath(): string {
  return fileURLToPath(import.meta.resolve("@onair/pi-adapter/packaging-worker"));
}
