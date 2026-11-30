import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const helperStart = html.indexOf("function stableSerialize(value){");
const syncStart = html.indexOf("async function syncAccount(){", helperStart);
const syncEnd = html.indexOf("el('syncAccount').addEventListener('click',syncAccount);", syncStart);
assert.ok(helperStart >= 0 && syncStart > helperStart && syncEnd > syncStart,
  "production sync helpers and syncAccount() must be present");
const syncSource = html.slice(helperStart, syncEnd);

const clone = value => JSON.parse(JSON.stringify(value));

test("sync retries when a local record is saved during the cloud write", async () => {
  const first = { id: "product-1", name: "Первый товар" };
  const addedDuringSync = { id: "product-2", name: "Товар, сохранённый во время синхронизации" };
  const store = { products: [first], history: [], deleted: [] };
  const cloud = { products: [], history: [], deletedIds: [], version: 0 };
  const button = { disabled: false, textContent: "" };
  let putCount = 0;
  let getCount = 0;
  let status = "";

  const context = {
    PRODUCT_KEY: "products",
    HISTORY_KEY: "history",
    DELETED_KEY: "deleted",
    accountUser: { id: 42 },
    storageScope: "account:42",
    accountLimits: { products: 10, history: 10 },
    el: id => id === "syncAccount" ? button : {},
    ensureRecordIds: key => store[key],
    readStore: key => clone(store[key]),
    writeStore: (key, value) => { store[key] = clone(value); return true; },
    renderRecords: () => {},
    renderBusinessDashboard: () => {},
    setAccountStatus: message => { status = message; },
    apiRequest: async (path, options = {}) => {
      if (!options.method || options.method === "GET") {
        getCount++;
        return clone(cloud);
      }
      assert.equal(path, "/api/account/data");
      assert.equal(options.method, "PUT");
      const payload = JSON.parse(options.body);
      if (payload.expectedVersion !== cloud.version) {
        const error = new Error("version conflict");
        error.status = 409;
        throw error;
      }
      putCount++;
      cloud.products = clone(payload.products);
      cloud.history = clone(payload.history);
      cloud.deletedIds = clone(payload.deletedIds);
      cloud.version++;
      if (putCount === 1) {
        store.products = [...store.products, addedDuringSync];
      }
      return {
        saved: true,
        version: cloud.version,
        productCount: cloud.products.length,
        historyCount: cloud.history.length
      };
    }
  };

  await vm.runInNewContext(syncSource + "\nsyncAccount()", context);

  assert.equal(putCount, 2, "sync must perform a second write after detecting a local change");
  assert.equal(getCount, 2, "sync must reload the latest cloud version before retrying");
  assert.deepEqual(store.products.map(item => item.id), ["product-1", "product-2"]);
  assert.deepEqual(cloud.products.map(item => item.id), ["product-1", "product-2"]);
  assert.match(status, /Синхронизация завершена/);
  assert.equal(button.disabled, false);
});
