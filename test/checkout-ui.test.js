import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");

test("PRO and BUSINESS checkout buttons are present exactly once", () => {
  assert.equal((html.match(/data-pay-plan="pro"/g) || []).length, 1);
  assert.equal((html.match(/data-pay-plan="business"/g) || []).length, 1);
});

test("each checkout button receives a direct click handler", () => {
  assert.match(html, /document\.querySelectorAll\('\[data-pay-plan\]'\)\.forEach\(button=>\{/);
  assert.match(html, /button\.onclick=event=>\{/);
  assert.match(html, /document\.addEventListener\('click',event=>\{/);
  assert.doesNotMatch(html, /document\.addEventListener\('click',event=>\{\s*const button=event\.target instanceof Element\?event\.target\.closest\('\[data-pay-plan\]'\)/);
});

test("checkout validates login, consent, live server readiness and both plan codes", () => {
  assert.match(html, /if\(!\['pro','business'\]\.includes\(planCode\)\)/);
  assert.match(html, /if\(!accountUser\)\{[\s\S]{0,100}Для покупки сначала войди в аккаунт/);
  assert.match(html, /if\(!el\('paymentConsent'\)\.checked\)/);
  assert.match(html, /health\.ok===true&&health\.paymentsConfigured===true&&pricesMatch/);
  assert.match(html, /if\(!ready\)throw new Error\(paymentConfigMessage\)/);
  assert.match(html, /apiRequest\('\/api\/payments\/create'/);
});

test("checkout only posts signed parameters to the official Robokassa HTTPS endpoint", () => {
  assert.match(html, /destination\.protocol!=='https:'\|\|destination\.hostname!=='auth\.robokassa\.ru'/);
  for (const key of ["MerchantLogin", "OutSum", "InvId", "SignatureValue"]) {
    assert.ok(html.includes("'" + key + "'"), "required payment field " + key + " must be validated");
  }
  assert.match(html, /form\.method='POST'/);
  assert.match(html, /form\.target='_self'/);
  assert.match(html, /HTMLFormElement\.prototype\.submit\.call\(form\)/);
});

test("failed checkout restores the button and exposes a readable status", () => {
  assert.match(html, /paymentStatus\.className='status is-error'/);
  assert.match(html, /paymentStatus\.textContent=error\.message\|\|'Не удалось начать оформление платежа\.'/);
  assert.match(html, /button\.disabled=false;[\s\S]{0,180}button\.removeAttribute\('aria-busy'\)/);
});
