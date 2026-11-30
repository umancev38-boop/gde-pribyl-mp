import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");

test("frontend exposes no marketplace API-key or connection controls", () => {
  for (const id of [
    "marketplacePanel", "wbApiToken", "ozonClientId", "ozonApiKey",
    "connectWb", "connectOzon", "refreshWb", "refreshOzon",
    "disconnectWb", "disconnectOzon", "showOzonDemo", "ozonProductSelect"
  ]) assert.doesNotMatch(html, new RegExp(id));
  assert.doesNotMatch(html, /\/api\/marketplaces/);
  assert.doesNotMatch(html, /Seller API-ключ|API-токен WB|Client-Id/);
});

test("frontend keeps manual Ozon tariff entry and Wildberries JSON import", () => {
  assert.match(html, /Тарифы Ozon без API-ключей/);
  assert.match(html, /applyOzonManualTariffs/);
  assert.match(html, /commissionFile/);
  assert.match(html, /boxFile/);
  assert.match(html, /Загрузи совместимые JSON-файлы тарифов WB/);
});
