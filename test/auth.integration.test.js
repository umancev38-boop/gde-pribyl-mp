import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";
import { PLAN_ENTITLEMENTS, normalizePlanCode, isWithinPlanLimits } from "../lib/entitlements.js";

const databaseUrl = process.env.TEST_DATABASE_URL;

test("registration, login, logout, PostgreSQL sync and FREE limits", {
  skip: !databaseUrl && "TEST_DATABASE_URL is not configured"
}, async () => {
  const port = 41000 + Math.floor(Math.random() * 10000);
  const origin = "http://127.0.0.1:" + port;
  const child = spawn(process.execPath, ["server.js"], {
    env: {
      ...process.env,
      NODE_ENV: "test",
      PORT: String(port),
      DATABASE_URL: databaseUrl,
      PGSSLMODE: "disable",
      FRONTEND_ORIGIN: origin,
      PLAN_CONFIG_JSON: "{}",
      ROBOKASSA_MERCHANT_LOGIN: "",
      ROBOKASSA_PASSWORD_1: "",
      ROBOKASSA_PASSWORD_2: ""
    },
    stdio: ["ignore", "pipe", "pipe"]
  });

  let logs = "";
  let testPool;
  child.stdout.on("data", chunk => { logs += chunk.toString(); });
  child.stderr.on("data", chunk => { logs += chunk.toString(); });

  const base = origin;
  const request = async (path, options = {}) => fetch(base + path, {
    ...options,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {})
    }
  });
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

  try {
    let ready = false;
    for (let attempt = 0; attempt < 60; attempt += 1) {
      if (child.exitCode !== null) throw new Error("API process exited early: " + logs);
      try {
        const response = await request("/health");
        if (response.status === 200) { ready = true; break; }
      } catch {}
      await wait(500);
    }
    assert.equal(ready, true, "API did not become healthy: " + logs);

    testPool = new pg.Pool({ connectionString: databaseUrl });
    const originHeader = { Origin: origin };
    const phone = "15551234567";
    const password = "Initial-Test-Password-123";
    const registration = await request("/api/auth/register", {
      method: "POST",
      headers: originHeader,
      body: JSON.stringify({ phone, password })
    });
    assert.equal(registration.status, 201);
    const registrationData = await registration.json();
    assert.equal(registrationData.plan, "free");
    assert.equal(registrationData.limits.products, 5);
    assert.equal(registrationData.user.phone, phone);
    assert.equal(registrationData.user.phoneVerified, false, "phone is a login identifier and is not SMS-verified");
    assert.equal(registrationData.recoveryCodes.length, 8, "registration must issue eight one-time recovery codes");
    const firstCookie = registration.headers.get("set-cookie")?.match(/gpm_session=([^;]+)/)?.[1];
    assert.ok(firstCookie, "registration must issue a session cookie");

    const invalidLogin = await request("/api/auth/login", {
      method: "POST",
      headers: originHeader,
      body: JSON.stringify({ phone, password: "Wrong-Password-123" })
    });
    assert.equal(invalidLogin.status, 401, "incorrect passwords must not create sessions");

    const removedSmsEndpoint = await request("/api/auth/sms/request", {
      method: "POST",
      headers: originHeader,
      body: JSON.stringify({ phone })
    });
    assert.equal(removedSmsEndpoint.status, 404, "SMS provider endpoints must be removed");

    const crossOriginPayment = await request("/api/payments/create", {
      method: "POST",
      headers: { Origin: "https://attacker.example", Cookie: "gpm_session=" + firstCookie },
      body: JSON.stringify({ plan: "pro" })
    });
    assert.equal(crossOriginPayment.status, 403, "cross-origin requests must not create payment sessions");

    const me = await request("/api/auth/me", { headers: { Cookie: "gpm_session=" + firstCookie } });

    // Marketplace credential endpoints are intentionally removed for the no-key product model.
    for (const endpoint of [
      ["/api/marketplaces", "GET"],
      ["/api/marketplaces/wildberries/credentials", "PUT"],
      ["/api/marketplaces/ozon/credentials", "PUT"],
      ["/api/marketplaces/wildberries/refresh", "POST"],
      ["/api/marketplaces/ozon/refresh", "POST"],
      ["/api/marketplaces/wildberries", "DELETE"],
      ["/api/marketplaces/ozon", "DELETE"]
    ]) {
      const response = await request(endpoint[0], {
        method: endpoint[1],
        headers: { ...originHeader, Cookie: "gpm_session=" + firstCookie },
        body: endpoint[1] === "GET" || endpoint[1] === "DELETE" ? undefined : "{}"
      });
      assert.equal(response.status, 404, "Marketplace API endpoint must not exist: " + endpoint.join(" "));
    }

    const paymentAttempt = await request("/api/payments/create", {
      method: "POST",
      headers: { ...originHeader, Cookie: "gpm_session=" + firstCookie },
      body: JSON.stringify({ plan: "pro" })
    });
    assert.equal(paymentAttempt.status, 503, "Payments must remain disabled without Robokassa credentials");

    assert.equal(me.status, 200);
    assert.equal((await me.json()).user.phone, phone);

    const products = Array.from({ length: 5 }, (_, i) => ({ id: "p" + i, name: "Test product " + i }));
    const history = Array.from({ length: 20 }, (_, i) => ({ id: "h" + i, profit: i }));
    const initialData = await request("/api/account/data", { headers: { Cookie: "gpm_session=" + firstCookie } });
    assert.equal(initialData.status, 200);
    const initialVersion = (await initialData.json()).version;
    const save = await request("/api/account/data", {
      method: "PUT",
      headers: { ...originHeader, Cookie: "gpm_session=" + firstCookie },
      body: JSON.stringify({ products, history, expectedVersion: initialVersion })
    });
    assert.equal(save.status, 200);
    assert.equal((await save.json()).saved, true);

    const read = await request("/api/account/data", {
      headers: { Cookie: "gpm_session=" + firstCookie }
    });
    assert.equal(read.status, 200);
    const savedData = await read.json();
    assert.equal(savedData.products.length, 5);
    assert.equal(savedData.history.length, 20);
    assert.deepEqual(savedData.products, products);
    assert.deepEqual(savedData.history, history);
    assert.equal(savedData.version, 1);

    for (const invalidPayload of [
      { products: [{ id: "duplicate" }, { id: "duplicate" }], history: [], expectedVersion: 1 },
      { products: [{ name: "Missing ID" }], history: [], expectedVersion: 1 },
      { products: [{ id: "cross-collection" }], history: [{ id: "cross-collection" }], expectedVersion: 1 },
      { products: [{ id: "  padded-id" }], history: [], expectedVersion: 1 },
      { products: [{ id: "x".repeat(129) }], history: [], expectedVersion: 1 }
    ]) {
      const rejected = await request("/api/account/data", {
        method: "PUT",
        headers: { ...originHeader, Cookie: "gpm_session=" + firstCookie },
        body: JSON.stringify(invalidPayload)
      });
      assert.equal(rejected.status, 400, "malformed or duplicate record IDs must be rejected");
    }
    const afterInvalidRecords = await request("/api/account/data", {
      headers: { Cookie: "gpm_session=" + firstCookie }
    });
    const unchangedAfterInvalidRecords = await afterInvalidRecords.json();
    assert.deepEqual(unchangedAfterInvalidRecords.products, products,
      "invalid record IDs must not replace the previously saved products");
    assert.deepEqual(unchangedAfterInvalidRecords.history, history,
      "invalid record IDs must not replace the previously saved history");
    assert.equal(unchangedAfterInvalidRecords.version, 1,
      "rejected records must not advance the cloud version");

    const staleWrite = await request("/api/account/data", {
      method: "PUT",
      headers: { ...originHeader, Cookie: "gpm_session=" + firstCookie },
      body: JSON.stringify({ products: [{ id: "stale", name: "Stale overwrite" }], history, expectedVersion: 0 })
    });
    assert.equal(staleWrite.status, 409, "a stale device version must not overwrite newer cloud data");
    assert.equal((await staleWrite.json()).code, "SYNC_VERSION_CONFLICT");
    const afterConflict = await request("/api/account/data", { headers: { Cookie: "gpm_session=" + firstCookie } });
    assert.deepEqual((await afterConflict.json()).products, products, "a rejected stale write must preserve the latest data");

    const tooManyProducts = await request("/api/account/data", {
      method: "PUT",
      headers: { ...originHeader, Cookie: "gpm_session=" + firstCookie },
      body: JSON.stringify({ products: [...products, { id: "overflow" }], history, expectedVersion: 1 })
    });
    assert.equal(tooManyProducts.status, 403);

    const tooMuchHistory = await request("/api/account/data", {
      method: "PUT",
      headers: { ...originHeader, Cookie: "gpm_session=" + firstCookie },
      body: JSON.stringify({ products, history: [...history, { id: "overflow" }], expectedVersion: 1 })
    });
    assert.equal(tooMuchHistory.status, 403);

    const deletedSave = await request("/api/account/data", {
      method: "PUT",
      headers: { ...originHeader, Cookie: "gpm_session=" + firstCookie },
      body: JSON.stringify({
        products: [...products.slice(1), { ...products[0], id: "p-readded" }],
        history: history.slice(1),
        deletedIds: ["p0", "h0"],
        expectedVersion: 1
      })
    });
    assert.equal(deletedSave.status, 200);
    const afterDeletion = await request("/api/account/data", { headers: { Cookie: "gpm_session=" + firstCookie } });
    const deletionData = await afterDeletion.json();
    assert.ok(!deletionData.products.some(item => item.id === "p0"), "deleted product must stay deleted");
    assert.ok(!deletionData.history.some(item => item.id === "h0"), "deleted history row must stay deleted");
    assert.ok(deletionData.products.some(item => item.id === "p-readded"), "a re-added identical product with a new ID must remain active");
    assert.deepEqual(new Set(deletionData.deletedIds), new Set(["p0", "h0"]));

    const repeatLogin = await request("/api/auth/login", {
      method: "POST",
      headers: originHeader,
      body: JSON.stringify({ phone, password })
    });
    assert.equal(repeatLogin.status, 200);
    assert.equal(String((await repeatLogin.json()).user.id), String(registrationData.user.id),
      "logging in must return the existing account, not create a duplicate");

    const logout = await request("/api/auth/logout", {
      method: "POST",
      headers: { ...originHeader, Cookie: "gpm_session=" + firstCookie },
      body: "{}"
    });
    assert.equal(logout.status, 200);
    const afterLogout = await request("/api/auth/me", { headers: { Cookie: "gpm_session=" + firstCookie } });
    assert.equal(afterLogout.status, 401);

    const login = await request("/api/auth/login", {
      method: "POST",
      headers: originHeader,
      body: JSON.stringify({ phone, password })
    });
    assert.equal(login.status, 200);
    const secondCookie = login.headers.get("set-cookie")?.match(/gpm_session=([^;]+)/)?.[1];
    assert.ok(secondCookie, "login must issue a session cookie");

    const afterLogin = await request("/api/account/data", {
      headers: { Cookie: "gpm_session=" + secondCookie }
    });
    assert.equal(afterLogin.status, 200);
    const restored = await afterLogin.json();
    assert.deepEqual(restored.products, deletionData.products);
    assert.deepEqual(restored.history, deletionData.history);
    assert.deepEqual(restored.deletedIds, ["p0", "h0"], "deletion tombstones must survive logout and login");

    const legacyRow = { name: "Legacy row without ID", market: "Wildberries", price: 100 };
    await testPool.query("INSERT INTO user_products(user_id,data) VALUES($1,$2::jsonb)", [registrationData.user.id, JSON.stringify(legacyRow)]);
    const migratedOnceResponse = await request("/api/account/data", { headers: { Cookie: "gpm_session=" + secondCookie } });
    const migratedOnce = await migratedOnceResponse.json();
    const migratedOnceRow = migratedOnce.products.find(item => item.name === legacyRow.name);
    assert.match(migratedOnceRow.id, /^legacy:[0-9a-f]{16}$/, "legacy records must receive deterministic IDs");
    const migratedAgainResponse = await request("/api/account/data", { headers: { Cookie: "gpm_session=" + secondCookie } });
    const migratedAgain = await migratedAgainResponse.json();
    assert.equal(migratedAgain.products.find(item => item.name === legacyRow.name).id, migratedOnceRow.id,
      "legacy ID migration must remain stable across reads");

    const passwordUpdate = await request("/api/auth/password", {
      method: "PUT",
      headers: { ...originHeader, Cookie: "gpm_session=" + secondCookie },
      body: JSON.stringify({ password: "Updated-Password-456" })
    });
    assert.equal(passwordUpdate.status, 200);
    const updatedPasswordData = await passwordUpdate.json();
    assert.equal(updatedPasswordData.recoveryCodes.length, 8, "password changes must rotate recovery codes");

    const rotatedCodes = await request("/api/auth/recovery-codes", {
      method: "POST",
      headers: { ...originHeader, Cookie: "gpm_session=" + secondCookie },
      body: "{}"
    });
    assert.equal(rotatedCodes.status, 200);
    const rotatedCodesData = await rotatedCodes.json();
    assert.equal(rotatedCodesData.recoveryCodes.length, 8, "users must be able to rotate recovery codes");

    const recovered = await request("/api/auth/recover", {
      method: "POST",
      headers: originHeader,
      body: JSON.stringify({
        phone,
        recoveryCode: rotatedCodesData.recoveryCodes[0],
        newPassword: "Recovered-Password-789"
      })
    });
    assert.equal(recovered.status, 200);
    const recoveredData = await recovered.json();
    assert.equal(recoveredData.user.phone, phone);
    assert.equal(recoveredData.recoveryCodes.length, 8, "successful recovery must issue a fresh code set");

    const invalidatedSession = await request("/api/auth/me", {
      headers: { Cookie: "gpm_session=" + secondCookie }
    });
    assert.equal(invalidatedSession.status, 401, "recovery must revoke previous sessions");

    const recoveredLogin = await request("/api/auth/login", {
      method: "POST",
      headers: originHeader,
      body: JSON.stringify({ phone, password: "Recovered-Password-789" })
    });
    assert.equal(recoveredLogin.status, 200, "the new password must work after recovery");
    const recoveredCookie = recoveredLogin.headers.get("set-cookie")?.match(/gpm_session=([^;]+)/)?.[1];
    assert.ok(recoveredCookie);

    const reusedCode = await request("/api/auth/recover", {
      method: "POST",
      headers: originHeader,
      body: JSON.stringify({
        phone,
        recoveryCode: rotatedCodesData.recoveryCodes[0],
        newPassword: "Another-Password-123"
      })
    });
    assert.equal(reusedCode.status, 400, "a recovery code must not be reusable");

  } finally {
    await testPool?.end();
    child.kill("SIGTERM");
    await Promise.race([new Promise(resolve => child.once("exit", resolve)), wait(3000)]);
  }
});

// Regression coverage for tenant-scoped tombstones and stable legacy record IDs.


test("account data reads use one read-only repeatable-read snapshot", () => {
  const server = readFileSync(new URL("../server.js", import.meta.url), "utf8");
  const route = server.slice(server.indexOf('app.get("/api/account/data"'), server.indexOf('app.put("/api/account/data"'));
  assert.ok(route.includes('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'));
  assert.ok(route.includes('client.query("SELECT data FROM user_products'));
  assert.ok(route.includes('client.query("SELECT data FROM user_history'));
  assert.ok(route.includes('client.query("SELECT version FROM user_data_versions'));
  assert.ok(route.includes('client.query("SELECT record_id FROM user_data_tombstones'));
  assert.ok(route.includes('client.query("COMMIT")'));
  assert.ok(!route.includes('UPDATE user_products'));
  assert.ok(!route.includes('UPDATE user_history'));
});
