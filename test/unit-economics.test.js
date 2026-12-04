import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const start = html.indexOf("function calc(){");
const end = html.indexOf("function resetExample(){", start);
assert.ok(start >= 0 && end > start, "production calc() function must be present");
const source = html.slice(start, end);
const targetStart = html.indexOf("function updateTargetPrice(data){");
const targetEnd = html.indexOf("function renderBusinessDashboard", targetStart);
assert.ok(targetStart >= 0 && targetEnd > targetStart, "production target-price function must be present");
const targetSource = html.slice(targetStart, targetEnd);
const inputHandlerStart = html.indexOf("function handleCalculatorInput(){");
const inputBindingText = "ids.forEach(id=>el(id).addEventListener('input',handleCalculatorInput));";
const marginBindingText = "el('targetMargin').addEventListener('input',()=>updateTargetPrice(calc()));";
const inputBindingStart = html.indexOf(inputBindingText, inputHandlerStart);
assert.ok(inputHandlerStart >= 0 && inputBindingStart > inputHandlerStart,
  "production calculator input handler must be present");
assert.ok(html.includes(marginBindingText), "target margin input must trigger a fresh target-price calculation");
const inputHandlerSource = html.slice(inputHandlerStart, inputBindingStart);

function runTargetPrice(overrides = {}) {
  const { elements } = runCalc(overrides);
  elements.targetMargin = { value: String(overrides.targetMargin ?? "20"), textContent: "", className: "" };
  elements.targetPriceResult = { value: "", textContent: "", className: "" };
  elements.targetPriceHint = { value: "", textContent: "", className: "" };
  elements.targetMargin.addEventListener = (event, callback) => { elements.targetMargin.onInput = callback; };
  for (const id of ids) elements[id].addEventListener = (event, callback) => { elements[id].onInput = callback; };
  const context = {
    ids,
    el: id => elements[id] || (elements[id] = { value: "", textContent: "", className: "" }),
    money: n => Number(n).toFixed(2) + " ₽",
    show: n => Number.isFinite(n) ? Number(n).toFixed(2) + " ₽" : "—",
    renderExpenseChart() {},
    hasPlan: () => true
  };
  vm.runInNewContext(source + "\n" + targetSource + "\n" + inputHandlerSource + "\n" + inputBindingText + "\n" + marginBindingText + "\nupdateTargetPrice();", context);
  return elements;
}

const ids = [
  "market", "price", "cost", "commission", "logistics",
  "marketplaceAcquiring", "marketplaceDelivery", "ads", "other",
  "storage", "packaging", "returns", "buyoutRate",
  "returnCostPerNonBuyout", "tax", "quantity"
];

function runCalc(overrides = {}) {
  const values = {
    market: "Wildberries",
    price: "2490",
    cost: "800",
    commission: "15",
    logistics: "250",
    marketplaceAcquiring: "0",
    marketplaceDelivery: "0",
    ads: "200",
    other: "140",
    storage: "0",
    packaging: "0",
    returns: "0",
    buyoutRate: "100",
    returnCostPerNonBuyout: "0",
    tax: "6",
    quantity: "1",
    ...overrides
  };
  const elements = Object.fromEntries(ids.map(id => [id, {
    value: values[id],
    textContent: "",
    className: ""
  }]));
  const context = {
    ids,
    el: id => elements[id] || (elements[id] = { value: values[id] ?? "", textContent: "", className: "" }),
    money: n => Number(n).toFixed(2) + " ₽",
    show: n => Number.isFinite(n) ? Number(n).toFixed(2) + " ₽" : "—",
    renderExpenseChart() {}
  };
  vm.runInNewContext(source + "\nresult = calc();", context);
  return { result: context.result, elements };
}

test("production calculator matches the published default example", () => {
  const { result } = runCalc();
  assert.equal(result.valid, true);
  assert.ok(Math.abs(result.profit - 577.1) < 1e-9);
  assert.ok(Math.abs(result.expenses - 1912.9) < 1e-9);
  assert.ok(Math.abs(result.breakeven - 1759.493670886076) < 1e-9);
  assert.equal(result.total, result.profit);
});

test("non-buyout costs are distributed across successful sales by the buyout rate", () => {
  const { result } = runCalc({ buyoutRate: "80", returnCostPerNonBuyout: "100" });
  assert.equal(result.valid, true);
  assert.ok(Math.abs(result.expectedReturns - 25) < 1e-9);
  assert.ok(Math.abs(result.returns - 25) < 1e-9);
  assert.ok(Math.abs(result.profit - 552.1) < 1e-9);
});

test("manual return reserve is added once and quantity scales totals only", () => {
  const { result } = runCalc({
    buyoutRate: "50",
    returnCostPerNonBuyout: "100",
    returns: "30",
    quantity: "3"
  });
  assert.equal(result.valid, true);
  assert.equal(result.expectedReturns, 100);
  assert.equal(result.returns, 130);
  assert.ok(Math.abs(result.profit - 447.1) < 1e-9);
  assert.ok(Math.abs(result.total - 1341.3) < 1e-9);
  assert.ok(Math.abs(result.expensesTotal - result.expenses * 3) < 1e-9);
});

test("invalid percentages and fractional sale quantities are rejected", () => {
  assert.equal(runCalc({ commission: "95", tax: "6" }).result.valid, false);
  assert.equal(runCalc({ buyoutRate: "0" }).result.valid, false);
  assert.equal(runCalc({ quantity: "1.5" }).result.valid, false);
  assert.equal(runCalc({ logistics: "-1" }).result.valid, false);
});


test("tax input clearly states the simplified price-based tax assumption", () => {
  assert.ok(html.includes("Налог в модели, % от цены продажи"));
  assert.ok(html.includes("налог считается как указанная ставка от цены продажи"));
  assert.ok(html.includes("сервис не определяет налоговый режим и не рассчитывает его автоматически"));
});


test("target price includes expected non-buyout expenses", () => {
  const elements = runTargetPrice({ buyoutRate: "80", returnCostPerNonBuyout: "100" });
  const expected = (800 + 250 + 200 + 140 + 25) / (1 - 0.15 - 0.06 - 0.20);
  assert.ok(Math.abs(Number(elements.targetPriceResult.textContent.replace(" ₽", "")) - expected) < 0.01);
});

test("target price recalculates when a cost input changes", () => {
  const elements = runTargetPrice({ buyoutRate: "80", returnCostPerNonBuyout: "100" });
  const before = Number(elements.targetPriceResult.textContent.replace(" ₽", ""));
  elements.cost.value = "1000";
  elements.cost.onInput();
  const after = Number(elements.targetPriceResult.textContent.replace(" ₽", ""));
  const expected = (1000 + 250 + 200 + 140 + 25) / (1 - 0.15 - 0.06 - 0.20);
  assert.ok(after > before, "target price must rise after increasing product cost");
  assert.ok(Math.abs(after - expected) < 0.01,
    "target price must recalculate from the changed calculator inputs");
});


test("manual WB and Ozon tariff application refreshes target price", () => {
  const refresh = "calc();\n if(hasPlan('pro'))updateTargetPrice();";
  assert.equal((html.split(refresh).length - 1), 3,
    "reset, WB tariff application, and Ozon manual tariff application must refresh target price");
});

test("target price recalculates when the target margin changes", () => {
  const elements = runTargetPrice();
  const before = Number(elements.targetPriceResult.textContent.replace(" ₽", ""));
  elements.targetMargin.value = "30";
  elements.targetMargin.onInput();
  const after = Number(elements.targetPriceResult.textContent.replace(" ₽", ""));
  const expected = (800 + 250 + 200 + 140) / (1 - 0.15 - 0.06 - 0.30);
  assert.ok(after > before, "target price must rise when the requested margin rises");
  assert.ok(Math.abs(after - expected) < 0.01,
    "target price must recalculate using the newly selected margin");
});

test("loading saved product and history recalculates target price", () => {
  const loadAction = "calc();if(hasPlan('pro'))updateTargetPrice();window.scrollTo({top:0,behavior:'smooth'})";
  assert.equal((html.split(loadAction).length - 1), 2,
    "both saved product and history load actions must refresh target price");
});

test("target price refuses impossible margin after commission and tax", () => {
  const elements = runTargetPrice({ targetMargin: "90" });
  assert.equal(elements.targetPriceResult.textContent, "Невозможно рассчитать");
});


test("reset example clears every calculator field and target margin", () => {
  const resetStart = html.indexOf("function resetExample(){");
  const resetEnd = html.indexOf("function handleCalculatorInput(){", resetStart);
  assert.ok(resetStart >= 0 && resetEnd > resetStart, "production reset handler must be present");
  const resetSource = html.slice(resetStart, resetEnd);
  const elements = Object.fromEntries([...ids, "targetMargin", "reset"].map(id => [id, {
    value: "filled",
    blur() { this.blurred = true; }
  }]));
  let calculations = 0;
  let targetRefreshes = 0;
  const context = {
    ids,
    el: id => elements[id],
    calc() { calculations++; },
    hasPlan(plan) { return plan === "pro"; },
    updateTargetPrice() { targetRefreshes++; }
  };
  vm.runInNewContext(resetSource + "\nresetExample();", context);
  for (const id of [...ids, "targetMargin"]) {
    assert.equal(elements[id].value, "", id + " must be cleared");
  }
  assert.equal(calculations, 1, "results must refresh after clearing");
  assert.equal(targetRefreshes, 1, "PRO target price must refresh after clearing");
  assert.equal(elements.reset.blurred, true, "reset button must release focus");
  assert.ok(html.includes("el('reset').addEventListener('click',resetExample);"),
    "reset button must invoke the clearing handler");
});
