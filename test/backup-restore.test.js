import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { createHmac } from "node:crypto";
import { execFileSync } from "node:child_process";
import { Pool } from "pg";

test("logical backup restores schema, rows, and identity sequence into an isolated database", { skip: !process.env.TEST_DATABASE_URL }, async () => {
  const adminUrl = new URL(process.env.TEST_DATABASE_URL);
  adminUrl.pathname = "/postgres";
  const admin = new Pool({ connectionString: adminUrl.toString(), max: 1 });
  const restoreUrl = new URL(process.env.TEST_DATABASE_URL);
  restoreUrl.pathname = "/gde_pribyl_restore_test";
  const dbName = "gde_pribyl_restore_test";
  const dir = mkdtempSync(join(tmpdir(), "gde-pribyl-restore-"));
  const archive = join(dir, "fixture.jsonl.gz");
  try {
    await admin.query("DROP DATABASE IF EXISTS " + dbName + " WITH (FORCE)");
    await admin.query("CREATE DATABASE " + dbName);
    const secret = "test-backup-signing-secret-".padEnd(64, "x");
    const unsignedRecords = [
      { type: "manifest", format: "gde-pribyl-mp-logical-backup", version: 1, exportedAt: "2026-11-30T00:00:00.000Z", database: { database_name: "fixture" }, tableCount: 1, sequenceCount: 1 },
      { type: "table", name: "backup_fixture", columns: [
        { name: "id", data_type: "bigint", not_null: true, column_default: null, identity_generation: "a", generated: "" },
        { name: "label", data_type: "text", not_null: true, column_default: null, identity_generation: "", generated: "" }
      ], constraints: [{ name: "backup_fixture_pkey", type: "p", definition: "PRIMARY KEY (id)" }], indexes: [],
      rowCount: 2, rows: ['{"id":"1","label":"first"}', '{"id":"2","label":"second"}'] },
      { type: "sequences", items: [{ schemaname: "public", sequencename: "backup_fixture_id_seq", data_type: "bigint", start_value: "1", min_value: "1", max_value: "9223372036854775807", increment_by: "1", cycle: false, cache_size: "1", last_value: "2" }] }
    ];
    const signedContent = unsignedRecords.map((record) => JSON.stringify(record)).join("\n") + "\n";
    const signature = createHmac("sha256", secret).update(signedContent).digest("hex");
    const records = [...unsignedRecords, { type: "complete", exportedAt: "2026-11-30T00:00:00.000Z", tableCount: 1, hmac: signature }];
    writeFileSync(archive, gzipSync(records.map((record) => JSON.stringify(record)).join("\n") + "\n"));
    execFileSync(process.execPath, ["scripts/restore-logical-backup.mjs", archive], {
      env: { ...process.env, RESTORE_DATABASE_URL: restoreUrl.toString(), ALLOW_DESTRUCTIVE_RESTORE: "true", BACKUP_EXPORT_TOKEN: secret },
      stdio: "pipe"
    });
    const restored = new Pool({ connectionString: restoreUrl.toString(), max: 1 });
    try {
      const rows = await restored.query("SELECT id,label FROM backup_fixture ORDER BY id");
      assert.deepEqual(rows.rows, [{ id: "1", label: "first" }, { id: "2", label: "second" }]);
      const next = await restored.query("SELECT nextval('backup_fixture_id_seq')::text AS value");
      assert.equal(next.rows[0].value, "3");
    } finally {
      await restored.end();
    }
  } finally {
    await admin.query("DROP DATABASE IF EXISTS " + dbName + " WITH (FORCE)").catch(() => {});
    await admin.end();
    rmSync(dir, { recursive: true, force: true });
  }
});
