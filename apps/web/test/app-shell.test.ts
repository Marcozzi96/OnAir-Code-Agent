import assert from "node:assert/strict";
import test from "node:test";

import { appShell } from "../src/app-shell.ts";

test("la shell web iniziale espone il contenuto OnAir", () => {
  const template = appShell();
  const markup = template.strings.join("");

  assert.match(markup, /<main>/);
  assert.match(markup, /<h1>OnAir<\/h1>/);
});
