import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const html = await readFile(new URL("../index.html", import.meta.url), "utf8");

test("browser data keys are namespaced per authenticated account", () => {
  assert.match(html, /const PRODUCT_KEY_BASE='gde_pribyl_mp_products_v04'/);
  assert.match(html, /HISTORY_KEY_BASE='gde_pribyl_mp_history_v04'/);
  assert.match(html, /DELETED_KEY_BASE='gde_pribyl_mp_deleted_v1'/);
  assert.match(html, /const next=userId===null\|\|userId===undefined\?'guest':'user_'\+String\(userId\)/);
  assert.match(html, /PRODUCT_KEY=PRODUCT_KEY_BASE\+suffix;HISTORY_KEY=HISTORY_KEY_BASE\+suffix/);
  assert.match(html, /DELETED_KEY=DELETED_KEY_BASE\+suffix/);
  assert.match(html, /WB_COMMISSION_KEY=WB_COMMISSION_KEY_BASE\+suffix;WB_BOX_KEY=WB_BOX_KEY_BASE\+suffix/);
});

test("account switching restores only that profile's local data", () => {
  assert.match(html, /setStorageScope\(accountUser\?\.id\?\?null\)/);
  assert.match(html, /setStorageScope\(null\);renderRecords\(\)/);
  assert.match(html, /recordsPanel\.style\.display='none'/);
  const scopeSwitch = html.slice(html.indexOf("function setStorageScope"), html.indexOf("const parseWBNumber"));
  assert.ok(scopeSwitch.indexOf("storageScope=next") > 0);
  assert.match(scopeSwitch, /PRODUCT_KEY=PRODUCT_KEY_BASE\+suffix/);
  assert.doesNotMatch(scopeSwitch, /marketplace|ozonDemo|connectWb|connectOzon/i);
  assert.match(html, /recordsPanel\.style\.display='';renderRecords\(\)/);
});


test("sync uses collection-scoped legacy IDs and preserves re-added identical records", () => {
  assert.match(html, /legacyRecordId\(item,key===PRODUCT_KEY\?'products':'history'\)/);
  assert.match(html, /const key=item&&typeof item.id==='string'\?'id:'\+item.id/);
  assert.match(html, /filter\(item=>!deletedSet.has\(item.id\)\)/);
});

test("backup restore validates size, shape, quotas and calculator values before writing", () => {
  assert.match(html, /if\(file\.size>1800000\)/);
  assert.match(html, /new TextEncoder\(\)\.encode\(raw\)\.length>1800000/);
  assert.match(html, /!\[1,2,BACKUP_VERSION\]\.includes\(data\.backupVersion\)/);
  assert.match(html, /data\.products\.length>limits\.products\|\|data\.history\.length>limits\.history/);
  assert.match(html, /Object\.hasOwn\(item\.values,id\)/);
  assert.match(html, /Number\.isFinite\(Number\(value\)\)&&Number\(value\)>=0/);
});

test("backup restore rolls back all local datasets if any storage write fails", () => {
  const restore = html.slice(html.indexOf("el('importData').addEventListener"), html.indexOf("function mergeUnique"));
  assert.ok(restore.indexOf("previousProducts=localStorage.getItem(PRODUCT_KEY)") < restore.indexOf("localStorage.setItem(PRODUCT_KEY,JSON.stringify(migratedProducts))"));
  assert.ok(restore.indexOf("localStorage.setItem(PRODUCT_KEY,JSON.stringify(migratedProducts))") < restore.indexOf("localStorage.setItem(HISTORY_KEY,JSON.stringify(migratedHistory))"));
  assert.match(restore, /previousProducts===null\?localStorage\.removeItem\(PRODUCT_KEY\):localStorage\.setItem\(PRODUCT_KEY,previousProducts\)/);
  assert.match(restore, /previousHistory===null\?localStorage\.removeItem\(HISTORY_KEY\):localStorage\.setItem\(HISTORY_KEY,previousHistory\)/);
  assert.match(restore, /previousDeleted===null\?localStorage\.removeItem\(DELETED_KEY\):localStorage\.setItem\(DELETED_KEY,previousDeleted\)/);
});


test("cloud sync cannot write a stale account response into the newly selected account", () => {
  const sync = html.slice(html.indexOf("async function syncAccount"), html.indexOf("async function startPayment"));
  assert.match(sync, /const syncUserId=String\(accountUser\.id\),syncScope=storageScope/);
  assert.match(sync, /const ensureCurrentAccount=\(\)=>/);
  const initialRead = sync.indexOf("let cloud=await apiRequest('/api/account/data')");
  assert.ok(initialRead >= 0);
  assert.ok(sync.indexOf("ensureCurrentAccount()", initialRead) > initialRead);
  const save = sync.indexOf("saved=await apiRequest('/api/account/data'");
  assert.ok(save >= 0);
  assert.ok(sync.indexOf("ensureCurrentAccount()", save) > save);
  const localWrite = sync.indexOf("if(!writeStore(PRODUCT_KEY,products)");
  assert.ok(localWrite >= 0);
  assert.ok(sync.lastIndexOf("ensureCurrentAccount()", localWrite) > save);
  assert.match(sync, /if\(String\(accountUser\?\.id\?\?'\'\)===syncUserId&&storageScope===syncScope\)setAccountStatus/);
});

test("restored account sessions automatically sync cloud data on startup", () => {
  assert.ok(html.includes("async function refreshSubscription({syncData=false}={})"));
  assert.ok(html.includes("if(syncData&&accountUser)await syncAccount();"));
  assert.ok(html.includes("refreshSubscription({syncData:true});"));
});

test("successful login, registration and recovery sync account data after authentication", () => {
  const auth = html.slice(html.indexOf("async function runAuthAction"), html.indexOf("function normalizePhoneInput"));
  assert.ok(auth.indexOf("await refreshSubscription();")>=0);\n  assert.ok(auth.indexOf("await syncAccount();")>auth.indexOf("await refreshSubscription();"));
});

test("cloud sync deduplicates records regardless of JSON object key order", () => {
  const sync = html.slice(html.indexOf("function stableSerialize"), html.indexOf("async function syncAccount"));
  assert.match(sync, /Object\.keys\(value\)\.sort\(\)/);
  assert.match(sync, /const key=item&&typeof item.id==='string'\?'id:'\+item.id/);
  assert.match(sync, /if\(!map.has\(key\)\)\{map.set\(key,item\);return\}/);
});


test("frontend account switching no longer depends on marketplace API credentials", () => {
  assert.doesNotMatch(html, /\/api\/marketplaces/);
  assert.doesNotMatch(html, /marketplaceLoadGeneration|connectMarketplace|refreshMarketplace|disconnectMarketplace/);
  assert.match(html, /setStorageScope\(accountUser\?\.id\?\?null\)/);
});

test("reset example button restores calculator defaults and recalculates results", () => {
  assert.match(html, /<button id="reset"[^>]*type="button">Сбросить пример<\/button>/);
  const reset = html.slice(html.indexOf("function resetExample"), html.indexOf("function snapshot"));
  assert.doesNotMatch(reset, /if\(id==='market'\)continue/);
  assert.match(html, /const DEFAULT_VALUES=Object\.fromEntries\(ids\.map/);
  assert.match(reset, /field\.value=DEFAULT_VALUES\[id\]\?\?''/);
  assert.match(reset, /calc\(\)/);
  assert.match(reset, /addEventListener\('click',resetExample\)/);
  for (const id of ["price","cost","commission","logistics","marketplaceAcquiring","marketplaceDelivery","ads","other","storage","packaging","returns","buyoutRate","returnCostPerNonBuyout","tax","quantity"]) {
    assert.match(html, new RegExp('id="'+id+'" type="number"'));
  }
});


test("corrupt local storage is reported and never overwritten by ordinary saves", async () => {
  const start = html.indexOf("const corruptedStores=new Set()");
  const end = html.indexOf("const el=id=>", start);
  assert.ok(start >= 0 && end > start, "safe storage helpers must exist");
  const source = html.slice(start, end);
  const vm = await import("node:vm");
  const values = new Map([
    ["products", "{broken"],
    ["history", JSON.stringify([{ id: "ok" }])],
    ["deleted", JSON.stringify(["id-1"])]
  ]);
  const status = { textContent: "" };
  const context = {
    DELETED_KEY: "deleted",
    localStorage: {
      getItem: key => values.has(key) ? values.get(key) : null,
      setItem: (key, value) => values.set(key, value)
    },
    document: { getElementById: id => id === "backupStatus" ? status : null },
    alert: () => {}
  };
  vm.runInNewContext(source + "\nthis.readStore=readStore;this.writeStore=writeStore;this.corruptedStores=corruptedStores;", context);
  assert.deepEqual(Array.from(context.readStore("products")), []);
  assert.equal(context.corruptedStores.has("products"), true);
  assert.match(status.textContent, /повреждённое локальное хранилище/);
  assert.equal(context.writeStore("products", [{ id: "new" }]), false);
  assert.equal(values.get("products"), "{broken");
  assert.equal(context.writeStore("history", [{ id: "updated" }]), true);
  assert.deepEqual(JSON.parse(values.get("history")), [{ id: "updated" }]);
  assert.deepEqual(Array.from(context.readStore("deleted")), ["id-1"]);
  assert.equal(context.writeStore("deleted", ["id-1", "id-2"]), true);
  assert.equal(context.writeStore("products", {}), false);
});

test("successful backup restore clears corrupt-store guards only after all writes succeed", () => {
  const restore = html.slice(html.indexOf("el('importData').addEventListener"), html.indexOf("function mergeUnique"));
  const writes = [
    restore.indexOf("localStorage.setItem(PRODUCT_KEY,JSON.stringify(migratedProducts))"),
    restore.indexOf("localStorage.setItem(HISTORY_KEY,JSON.stringify(migratedHistory))"),
    restore.indexOf("localStorage.setItem(DELETED_KEY,JSON.stringify(importedDeletedIds))")
  ];
  assert.ok(writes.every(index => index >= 0));
  const clear = restore.indexOf("corruptedStores.delete(PRODUCT_KEY)");
  assert.ok(clear > Math.max(...writes), "corruption guards clear only after all restore writes");
  assert.ok(restore.includes("corruptedStores.delete(HISTORY_KEY)"));
  assert.ok(restore.includes("corruptedStores.delete(DELETED_KEY)"));
});


test("sync merge refuses divergent records with the same ID", async () => {
  const start = html.indexOf("function stableSerialize(value)");
  const end = html.indexOf("async function syncAccount()", start);
  assert.ok(start >= 0 && end > start, "sync merge helpers must exist");
  const source = html.slice(start, end);
  const vm = await import("node:vm");
  const context = {};
  vm.runInNewContext(source + "\nthis.mergeUnique=mergeUnique;", context);
  const same = { id: "p-1", name: "Product", price: 100 };
  assert.deepEqual(
    JSON.parse(JSON.stringify(context.mergeUnique([same], [{ ...same }] ))),
    [same],
    "identical copies should merge once"
  );
  assert.equal(context.mergeUnique([{ id: "local" }], [{ id: "cloud" }]).length, 2,
    "different IDs should be preserved together");
  assert.throws(
    () => context.mergeUnique([{ id: "p-1", name: "Local edit" }], [{ id: "p-1", name: "Cloud edit" }]),
    /Конфликт синхронизации/,
    "different contents with the same ID must stop sync instead of silently choosing cloud"
  );
});
