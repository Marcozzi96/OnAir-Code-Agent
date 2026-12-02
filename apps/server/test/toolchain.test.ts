import assert from "node:assert/strict";
import test from "node:test";

import { SERVER_PROTOCOL_VERSION } from "../src/index.ts";

test("il server usa la versione del protocollo condivisa", () => {
  assert.equal(SERVER_PROTOCOL_VERSION, 1);
});
