import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { resolveNodeRuntimePath } from "../src/runtime.ts";

const manifest = JSON.parse(
  await readFile(new URL("../package.json", import.meta.url), "utf8"),
) as {
  scripts: Record<string, string>;
  build: {
    afterPack?: string;
    linux?: { target?: string[]; category?: string; executableName?: string };
    nsis?: { oneClick?: boolean; perMachine?: boolean };
    win?: { target?: string[] };
  };
};

test("la distribuzione M7 genera installer Windows NSIS e Linux AppImage x64", () => {
  assert.match(manifest.scripts["package:win"] ?? "", /electron-builder --win nsis --x64/);
  assert.match(manifest.scripts["package:linux"] ?? "", /electron-builder --linux AppImage --x64/);
  assert.deepEqual(manifest.build.win?.target, ["nsis"]);
  assert.deepEqual(manifest.build.linux?.target, ["AppImage"]);
  assert.equal(manifest.build.linux?.category, "Development");
  assert.equal(manifest.build.linux?.executableName, "onair");
  assert.equal(manifest.build.nsis?.oneClick, false);
  assert.equal(manifest.build.nsis?.perMachine, false);
  assert.equal(manifest.build.afterPack, "./scripts/package-runtime.mjs");
});

test("il pacchetto usa il runtime Node della piattaforma di destinazione", () => {
  assert.equal(
    resolveNodeRuntimePath("C:\\OnAir\\resources", true, "win32"),
    join("C:\\OnAir\\resources", "node-runtime", "node.exe"),
  );
  assert.equal(
    resolveNodeRuntimePath("/opt/OnAir/resources", true, "linux"),
    join("/opt/OnAir/resources", "node-runtime", "node"),
  );
});
