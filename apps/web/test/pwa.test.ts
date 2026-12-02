import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

interface Manifest {
  name: string;
  start_url: string;
  scope: string;
  display: string;
  icons: readonly { src: string; sizes: string; type: string }[];
}

test("il manifest dichiara una PWA standalone con icone PNG 192 e 512", async () => {
  const manifestUrl = new URL("../public/manifest.webmanifest", import.meta.url);
  const manifest = JSON.parse(await readFile(manifestUrl, "utf8")) as Manifest;

  assert.equal(manifest.name, "OnAir");
  assert.equal(manifest.start_url, "/");
  assert.equal(manifest.scope, "/");
  assert.equal(manifest.display, "standalone");
  for (const size of [192, 512]) {
    const icon = manifest.icons.find((candidate) => candidate.sizes === `${size}x${size}`);
    assert.ok(icon, `Icona ${size}x${size} mancante`);
    assert.equal(icon.type, "image/png");
    const bytes = await readFile(new URL(`../public${icon.src}`, import.meta.url));
    assert.equal(bytes.toString("ascii", 1, 4), "PNG");
    assert.equal(bytes.readUInt32BE(16), size);
    assert.equal(bytes.readUInt32BE(20), size);
  }
});

test("il service worker esclude pairing, API e WebSocket dalla cache", async () => {
  const source = await readFile(new URL("../public/sw.js", import.meta.url), "utf8");
  const offline = await readFile(new URL("../public/offline.html", import.meta.url), "utf8");

  assert.match(source, /\/api\//);
  assert.match(source, /\/pair/);
  assert.match(source, /\/ws/);
  assert.match(source, /request\.method\s*!==\s*"GET"/);
  assert.match(source, /offline\.html/);
  assert.match(offline, /<html lang="it">/);
  assert.match(offline, /Sei offline/);
});
