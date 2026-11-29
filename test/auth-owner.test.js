import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const server = readFileSync(new URL("../server.js", import.meta.url), "utf8");

test("owner privileges are disabled unless an explicit valid OWNER_PHONE is configured", () => {
  assert.ok(server.includes('const OWNER_PHONE = normalizePhone(process.env.OWNER_PHONE);'));
  assert.ok(server.includes('Boolean(OWNER_PHONE && normalizePhone(user.phone) === OWNER_PHONE)'));
  assert.ok(server.includes('role: isOwner ? "owner" : "user"'));
});

test("owner overview is authenticated, owner-only, read-only, and excludes customer PII", () => {
  const route = server.match(/app\.get\("\/api\/admin\/overview",[\s\S]*?\n\}\);/);
  assert.ok(route, "owner overview route must exist");
  assert.ok(route[0].includes("requireUser"), "route must require an authenticated session");
  assert.ok(route[0].includes('res.status(403)'), "non-owners must be denied");
  assert.ok(route[0].includes("COUNT(*)"), "overview must use aggregate counts");
  assert.ok(!/SELECT\s+.*(phone|email|password|encrypted_credentials)/i.test(route[0]), "overview must not retrieve customer PII or secrets");
  assert.ok(!/INSERT|UPDATE|DELETE/i.test(route[0]), "overview must remain read-only");
});

test("owner mode is visibly identified in the signed-in account badge", () => {
  const page = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.ok(page.includes("accountUser.isOwner?' · РЕЖИМ ВЛАДЕЛЬЦА':'"));
  assert.ok(page.includes("el('ownerPanel').hidden=!Boolean(accountUser?.isOwner)"));
});

test("owner overview exposes only aggregate business metrics", () => {
  const route = server.match(/app\\.get\\("\/api\/admin\/overview",[\\s\\S]*?\\n\\}\\);/);
  assert.ok(route);
  for (const field of ["new_last_30_days", "revenue", "pending", "subscriptionsByPlan", "COUNT(*)"]) {
    assert.ok(route[0].includes(field), "missing aggregate metric: " + field);
  }
  assert.ok(!/SELECT\\s+.*(phone|email|password|encrypted_credentials)/i.test(route[0]));
});

test("owner dashboard renders aggregate revenue and plan distribution", () => {
  const page = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  for (const id of ["ownerNewUsers", "ownerPending", "ownerRevenue", "ownerPlans"]) {
    assert.ok(page.includes('id="' + id + '"'));
  }
  assert.ok(page.includes("data.payments?.revenue"));
  assert.ok(page.includes("data.subscriptionsByPlan"));
});
