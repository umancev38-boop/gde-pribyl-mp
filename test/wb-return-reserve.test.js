import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");

test("WB return reserve is separate from direct delivery logistics", () => {
  assert.match(html, /const logistics=deliveryBase\+extraLiters\*deliveryLiter;/);
  assert.match(html, /const returnReserve=parseWBNumber\(el\('wbReturnReserve'\)\.value\);/);
  assert.match(html, /el\('returns'\)\.value=returnReserve\.toFixed\(2\);/);
  assert.doesNotMatch(html, /const logistics=deliveryBase\+extraLiters\*deliveryLiter\+parseWBNumber\(el\('wbReturnReserve'\)\.value\)\s*;/);
});

test("calculator describes profit as an estimate based on entered data", () => {
  assert.match(html, /расчётную прибыль с одной продажи и маржинальность по введённым данным/);
  assert.doesNotMatch(html, /Калькулятор покажет точную прибыль с одной продажи/);
});
