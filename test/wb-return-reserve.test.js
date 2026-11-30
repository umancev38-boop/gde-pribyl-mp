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


test("WB delivery and storage apply the corresponding warehouse coefficients", () => {
  assert.match(html, /const deliveryCoef=parseWBNumber\(scheme===\x27fbo\x27\?warehouse\.boxDeliveryCoefExpr:warehouse\.boxDeliveryMarketplaceCoefExpr\);/);
  assert.match(html, /const storageBase=parseWBNumber\(warehouse\.boxStorageBase\),storageLiter=parseWBNumber\(warehouse\.boxStorageLiter\),storageCoef=parseWBNumber\(warehouse\.boxStorageCoefExpr\);/);
  assert.match(html, /logistics=\(deliveryBase\+extraLiters\*deliveryLiter\)\*deliveryCoef\/100/);
  assert.match(html, /storage=\(storageBase\+extraLiters\*storageLiter\)\*storageCoef\/100\*storageDays/);
  assert.match(html, /Применены коэффициенты WB: доставка/);
});
