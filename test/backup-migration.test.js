import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");

test("backup version is bumped and legacy backups remain importable", () => {
  assert.match(html, /const BACKUP_VERSION=3/);
  assert.match(html, /\[1,2,BACKUP_VERSION\]\.includes\(data\.backupVersion\)/);
  assert.match(html, /const legacyOptional=\['marketplaceAcquiring','marketplaceDelivery',\.\.\.\(data\.backupVersion<3\?\['buyoutRate','returnCostPerNonBuyout'\]:\[\]\)\]/);
  assert.ok(html.includes("const migrateRows=rows=>rows.map(item=>({...item,values:{marketplaceAcquiring:'0',marketplaceDelivery:'0',buyoutRate:'100',returnCostPerNonBuyout:'0',...item.values}}));"));
  assert.match(html, /JSON\.stringify\(migratedProducts\)/);
  assert.match(html, /JSON\.stringify\(migratedHistory\)/);
});

test("buyout rate validation matches the input minimum", () => {
  assert.match(html, /raw\.buyoutRate>=0\.1&&raw\.buyoutRate<=100/);
  assert.match(html, /id="buyoutRate" type="number" min="0\.1" max="100"/);
});

test("copied calculation exposes buyout and return assumptions separately", () => {
  assert.match(html, /Процент выкупа: \$\{x\.buyoutRate\}%/);
  assert.match(html, /Ожидаемые расходы на невыкуп: \$\{money\(x\.expectedReturns\)\}/);
  assert.match(html, /Дополнительный резерв возвратов и брака: \$\{money\(x\.manualReturns\)\}/);
});

test("reset action restores the example values in all calculator fields", () => {
  assert.match(html, /id="reset"[^>]*>Сбросить пример</);
  assert.match(html, /const DEFAULT_VALUES=Object\.fromEntries\(ids\.map/);
  assert.match(html, /function resetExample\(\)[\s\S]*?field\.value=DEFAULT_VALUES\[id\]\?\?''/);
});


test("backup restore rejects nonnumeric and impossible calculator values before writing", async () => {
  const start = html.indexOf("const validBackupRows=");
  const end = html.indexOf("if(!validBackupRows", start);
  assert.ok(start >= 0 && end > start, "backup row validator must exist");
  const source = html.slice(start, end);
  const ids = ["market","price","cost","commission","logistics","marketplaceAcquiring","marketplaceDelivery","ads","other","storage","packaging","returns","buyoutRate","returnCostPerNonBuyout","tax","quantity"];
  const context = { ids };
  const vm = await import("node:vm");
  vm.runInNewContext(source + "\nthis.validate = validBackupRows;", context);
  const values = Object.fromEntries(ids.map(id => [id, id === "market" ? "Wildberries" : "1"]));
  Object.assign(values, { price: "1000", commission: "15", tax: "6", buyoutRate: "80", quantity: "1" });
  const row = { name: "Тест", market: "Wildberries", values };
  const legacy = ["marketplaceAcquiring","marketplaceDelivery","buyoutRate","returnCostPerNonBuyout"];
  assert.equal(context.validate([row], true, legacy), true);
  for (const [field, invalid] of [
    ["price", "0"], ["commission", "NaN"], ["commission", "99"],
    ["tax", "-1"], ["buyoutRate", "0"], ["quantity", "1.5"],
    ["logistics", "-10"], ["storage", "Infinity"]
  ]) {
    const bad = { ...row, values: { ...values, [field]: invalid } };
    assert.equal(context.validate([bad], true, legacy), false, field + " must be rejected");
  }
  const oldVersion = { ...row, values: { ...values } };
  delete oldVersion.values.buyoutRate;
  delete oldVersion.values.returnCostPerNonBuyout;
  assert.equal(context.validate([oldVersion], true, legacy), true);
});
