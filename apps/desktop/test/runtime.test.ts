import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import test from "node:test";

import { resolveNodeRuntimePath, resolvePiWorkerPath } from "../src/runtime.ts";

test("il runtime Node incluso è avviabile e rispetta il requisito Node 26", () => {
  const runtimePath = resolveNodeRuntimePath();
  const result = spawnSync(runtimePath, ["--version"], { encoding: "utf8" });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^v26\./);
});

test("il worker dello spike pi è risolvibile dal pacchetto adapter", () => {
  assert.ok(existsSync(resolvePiWorkerPath()));
});
