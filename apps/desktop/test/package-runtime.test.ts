import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

import { installRuntime } from "../scripts/package-runtime.mjs";

test("l'installazione del runtime esegue la CLI npm tramite Node anche su Windows", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "onair-runtime-installer-"));
  const fixture = join(root, "fixture");
  const staging = join(root, "staging");
  const npmCli = join(root, "fake-npm.mjs");
  const output = join(root, "arguments.json");
  await Promise.all([mkdir(fixture), mkdir(staging)]);
  await Promise.all([
    writeFile(npmCli, `import { writeFile } from "node:fs/promises";\nawait writeFile(${JSON.stringify(output)}, JSON.stringify(process.argv.slice(2)));\n`),
    writeFile(join(fixture, "package.json"), JSON.stringify({ name: "runtime-fixture", version: "1.0.0" })),
  ]);
  const previousNpmCli = process.env.npm_execpath;
  process.env.npm_execpath = npmCli;
  t.after(async () => {
    if (previousNpmCli === undefined) {
      delete process.env.npm_execpath;
    } else {
      process.env.npm_execpath = previousNpmCli;
    }
    await rm(root, { recursive: true, force: true });
  });

  await installRuntime(staging, pathToFileURL(fixture).href);

  const args = JSON.parse(await readFile(output, "utf8")) as string[];
  assert.ok(args.includes("--ignore-scripts"));
  assert.ok(args.includes(pathToFileURL(fixture).href));
});
