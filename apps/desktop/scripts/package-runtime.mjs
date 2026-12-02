import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Arch } from "builder-util";

export async function installRuntime(staging, runtimePackage) {
  const npmCli = process.env.npm_execpath;
  if (npmCli === undefined) {
    throw new Error("CLI npm non disponibile: esegui il packaging tramite npm");
  }
  const child = spawn(process.execPath, [
    npmCli,
    "install",
    "--prefix", staging,
    "--no-save",
    "--package-lock=false",
    "--ignore-scripts",
    "--force",
    "--no-audit",
    "--no-fund",
    runtimePackage,
  ], { stdio: "inherit" });
  const [code, signal] = await once(child, "exit");
  if (code !== 0) {
    throw new Error(`Installazione del runtime ${runtimePackage} non riuscita: code=${code}, signal=${signal}`);
  }
}

export default async function packageRuntime(context) {
  const platform = context.electronPlatformName;
  const architecture = Arch[context.arch];
  if ((platform !== "win32" && platform !== "linux") || architecture !== "x64") {
    throw new Error(`Piattaforma di packaging non supportata: ${platform}/${architecture}`);
  }

  const manifest = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8"),
  );
  const runtimePlatform = platform === "win32" ? "win" : "linux";
  const runtimeName = `node-${runtimePlatform}-${architecture}`;
  const runtimePackage = `${runtimeName}@${manifest.dependencies.node}`;
  const staging = await mkdtemp(join(tmpdir(), "onair-node-runtime-"));
  try {
    await installRuntime(staging, runtimePackage);
    const executable = platform === "win32" ? "node.exe" : "node";
    const source = join(staging, "node_modules", runtimeName, "bin", executable);
    const destinationDirectory = join(context.appOutDir, "resources", "node-runtime");
    await mkdir(destinationDirectory, { recursive: true });
    const destination = join(destinationDirectory, executable);
    await copyFile(source, destination);
    if (platform === "linux") {
      await chmod(destination, 0o755);
    }
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
