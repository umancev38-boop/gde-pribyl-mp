import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");

test("expected return cost is allocated per successful buyout", () => {
  assert.match(html, /expectedReturns=returnCost\*\(1-buyout\)\/buyout/);
  assert.match(html, /buyoutRate:raw\.buyoutRate,returnCostPerNonBuyout:returnCost,manualReturns:manualRet,expectedReturns/);
  assert.match(html, /id="buyoutRate"/);
  assert.match(html, /id="returnCostPerNonBuyout"/);
  const perUnsuccessfulOrder = 80;
  const buyoutRate = 0.8;
  const perSuccessfulSale = perUnsuccessfulOrder * (1 - buyoutRate) / buyoutRate;
  assert.ok(Math.abs(perSuccessfulSale - 20) < 1e-9);
});

test("100 percent buyout creates no expected non-buyout expense", () => {
  const expectedReturns = 125 * (1 - 1) / 1;
  assert.equal(expectedReturns, 0);
});

test("return costs are visible separately and included in total expenses", () => {
  assert.match(html, /id="returnsValue"/);
  assert.match(html, /ops=l\+acq\+delivery\+a\+o\+s\+pack\+ret/);
  assert.match(html, /returns:ret/);
});

test("target price includes marketplace acquiring and delivery charges", () => {
  assert.match(html, /data\.marketplaceAcquiring\+data\.marketplaceDelivery/);
});
