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


test("WB tariff coefficients are retained but not multiplied twice", () => {
  assert.ok(html.includes("const deliveryCoef=parseWBNumber(scheme==='fbo'?warehouse.boxDeliveryCoefExpr:warehouse.boxDeliveryMarketplaceCoefExpr);"));
  assert.ok(html.includes("const storageBase=parseWBNumber(warehouse.boxStorageBase),storageLiter=parseWBNumber(warehouse.boxStorageLiter),storageCoef=parseWBNumber(warehouse.boxStorageCoefExpr);"));
  assert.ok(html.includes("const logistics=deliveryBase+extraLiters*deliveryLiter;"));
  assert.ok(html.includes("const storage=(storageBase+extraLiters*storageLiter)*storageDays;"));
  assert.ok(html.includes("уже включены в ставки, повторно не умножаются"));
  assert.ok(!html.includes("const logistics=(deliveryBase+extraLiters*deliveryLiter)*deliveryCoef/100;"));
  assert.ok(!html.includes("const storage=(storageBase+extraLiters*storageLiter)*storageCoef/100*storageDays;"));
});


test("WB commission fields are mapped to the correct sales schemes", () => {
  assert.match(html, /const commissionField=scheme==='fbo'\?'paidStorageKgvp':'kgvpMarketplace';/);
  assert.match(html, /const commission=parseWBNumber\(chosen\[commissionField\]\);/);
  assert.match(html, /корректная комиссия '\+commissionField/);
  assert.doesNotMatch(html, /scheme==='fbo'\?chosen\.kgvpMarketplace:chosen\.kgvpSupplier/);
  assert.doesNotMatch(html, /scheme==='fbo'\?chosen\.paidStorageKgvp:chosen\.kgvpSupplier/);
});


test("WB imports reject incomplete tariffs before replacing previously saved data", () => {
  assert.match(html, /hasUsableWBCommissionRows\(rows\)/);
  assert.match(html, /paidStorageKgvp.*kgvpMarketplace/);
  assert.match(html, /hasUsableWBWarehouseRows\(rows\)/);
  assert.match(html, /полным набором числовых ставок доставки и хранения\. Старые тарифы сохранены/);
});
test("reset example restores the documented calculator defaults", () => {
  assert.match(html, /const example=\{market:'Wildberries',price:'2490',cost:'800',commission:'15'/);
  assert.match(html, /field\.value=example\[id\]\?\?''/);
});
