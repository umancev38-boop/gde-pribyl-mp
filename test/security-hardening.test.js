import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const server = readFileSync(new URL("../server.js", import.meta.url), "utf8");
const blueprint = readFileSync(new URL("../render.yaml", import.meta.url), "utf8");

test("API applies restrictive security headers and disables caching of private API responses", () => {
  assert.ok(server.includes('X-Content-Type-Options", "nosniff"'));
  assert.ok(server.includes('X-Frame-Options", "DENY"'));
  assert.ok(server.includes('Strict-Transport-Security'));
  assert.ok(server.includes("Content-Security-Policy"));
  assert.ok(server.includes('Cache-Control", "no-store, private"'));
});

test("rate limits use shared PostgreSQL storage instead of process-local memory", () => {
  assert.ok(server.includes("CREATE TABLE IF NOT EXISTS api_rate_limits"));
  assert.ok(server.includes("INSERT INTO api_rate_limits"));
  assert.ok(server.includes("ON CONFLICT(bucket_key) DO UPDATE"));
  assert.ok(server.includes("crypto.createHash(\"sha256\")"));
  assert.ok(!server.includes("const rateBuckets = new Map()"));
});

test("production static site has a restrictive CSP and disables framing and object embeds", () => {
  assert.ok(blueprint.includes("Content-Security-Policy"));
  assert.ok(blueprint.includes("object-src 'none'"));
  assert.ok(blueprint.includes("frame-ancestors 'none'"));
  assert.ok(blueprint.includes("upgrade-insecure-requests"));
  assert.ok(blueprint.includes("X-Frame-Options"));
});


test("API starts listening only after database schema initialization and round-trip verification", () => {
  const startup = server.slice(server.indexOf("async function startServer"));
  assert.match(startup, /await initDb\(\);[\s\S]*await verifyDbRoundTrip\(\);[\s\S]*app\.listen\(PORT/);
  assert.doesNotMatch(server, /app\.listen\(PORT,\s*async/);
});
