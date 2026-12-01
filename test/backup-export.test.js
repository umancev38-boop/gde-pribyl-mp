import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const server = readFileSync(new URL("../server.js", import.meta.url), "utf8");

test("database export is disabled without a long one-time secret", () => {
  const route = server.match(/app\.get\("\/api\/internal\/backup\/export\/:token",[\s\S]*?\n\}\);/);
  assert.ok(route, "protected backup export route must exist");
  assert.ok(route[0].includes("BACKUP_EXPORT_TOKEN"));
  assert.ok(route[0].includes("crypto.timingSafeEqual"));
  assert.ok(route[0].includes("expected.length<48"));
  assert.ok(route[0].includes("res.sendStatus(404)"));
});

test("database export uses a consistent read-only snapshot and includes schema plus data", () => {
  const route = server.match(/app\.get\("\/api\/internal\/backup\/export\/:token",[\s\S]*?\n\}\);/);
  assert.ok(route);
  for (const required of [
    "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
    "pg_class",
    "pg_attribute",
    "pg_constraint",
    "pg_indexes",
    "pg_sequences",
    "json_agg(to_jsonb(t)::text)",
    "createGzip",
    "Cache-Control",
    "ROLLBACK"
  ]) assert.ok(route[0].includes(required), "backup export is missing " + required);
  assert.ok(!/\b(INSERT|UPDATE|DELETE|TRUNCATE)\b(?!\s*\()/i.test(route[0]), "backup export must never mutate production data");
});

test("database export does not expose a route when the temporary secret is absent", () => {
  assert.ok(server.includes('const expected=String(process.env.BACKUP_EXPORT_TOKEN||"")'));
  assert.ok(server.includes('if(expected.length<48'));
});
