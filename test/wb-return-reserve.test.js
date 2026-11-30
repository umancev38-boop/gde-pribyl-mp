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


test("reset example restores the original calculator defaults instead of clearing every field", () => {
  assert.match(html, /const DEFAULT_VALUES=Object\.fromEntries\(ids\.map\(id=>\[id,el\(id\)\.tagName==='SELECT'\?el\(id\)\.value:el\(id\)\.defaultValue\]\)\)/);
  assert.match(html, /field\.value=DEFAULT_VALUES\[id\]\?\?''/);
  assert.match(html, /el\('targetMargin'\)\.value=el\('targetMargin'\)\.defaultValue/);
  assert.doesNotMatch(html, /function resetExample\(\)\s*\{\s*for\(const id of ids\)\s*\{\s*const field=el\(id\);\s*if\(field\)field\.value='';/);
});

test("WB imports reject unusable commission and warehouse data before replacing saved imports", () => {
  assert.match(html, /const usableRows=rows\.filter\(row=>\{/);
  assert.match(html, /\['paidStorageKgvp','kgvpMarketplace','kgvpSupplier'\]\.some\(field=>/);
  assert.match(html, /Предыдущая выгрузка сохранена/);
  assert.match(html, /validFields\(\['boxDeliveryBase','boxDeliveryLiter','boxDeliveryCoefExpr','boxStorageBase','boxStorageLiter','boxStorageCoefExpr'\]\)/);
  assert.match(html, /validFields\(\['boxDeliveryMarketplaceBase','boxDeliveryMarketplaceLiter','boxDeliveryMarketplaceCoefExpr','boxStorageBase','boxStorageLiter','boxStorageCoefExpr'\]\)/);
  const commissionValidation=html.indexOf("if(kind==='commission'){");
  const commissionWrite=html.indexOf("localStorage.setItem(WB_COMMISSION_KEY",commissionValidation);
  const commissionGuard=html.indexOf("if(!usableRows.length)",commissionValidation);
  const warehouseWrite=html.indexOf("localStorage.setItem(WB_BOX_KEY",commissionValidation);
  const warehouseGuard=html.indexOf("if(!usableRows.length)",commissionGuard+1);
  assert.ok(commissionGuard>commissionValidation&&commissionWrite>commissionGuard);
  assert.ok(warehouseGuard>commissionGuard&&warehouseWrite>warehouseGuard);
});
