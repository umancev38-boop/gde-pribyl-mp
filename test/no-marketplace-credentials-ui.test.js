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


test("manual Ozon tariffs require a named source and a non-future effective date", () => {
  assert.match(html, /id="ozonManualDate" type="date" required/);
  assert.match(html, /id="ozonManualSource" type="text" maxlength="120" required/);
  assert.match(html, /if\(!date\|\|date>today\|\|!source\|\|!\['fbo','fbs'\]\.includes\(scheme\)\)/);
  assert.match(html, /Калькулятор не изменён/);
  assert.match(html, /Источник: '\+source\+'. Актуальность: '\+date/);
});


test("Ozon FBO/FBS scheme is explicitly informational and does not imply automatic formula switching", () => {
  assert.match(html, /Схема продажи \(для справки\)/);
  assert.match(html, /Выбранная схема сохраняется только для справки и отображается в подтверждении/);
  assert.match(html, /Она не переключает формулы автоматически/);
  assert.match(html, /const displayScheme=scheme\.toUpperCase\(\);/);
});
