import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const publishedHtml = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const setup = readFileSync(new URL("../SMS_SETUP.md", import.meta.url), "utf8");

test("account UI uses free phone-password authentication and one-time recovery codes", () => {
  assert.ok(html.includes("Регистрация и вход бесплатные: номер телефона + пароль."));
  assert.ok(html.includes('id="requestSmsCode" type="button">Создать аккаунт'));
  assert.ok(html.includes('id="verifySmsCode" type="button" class="secondary" disabled>Войти'));
  assert.ok(html.includes('id="recoverAccount"'));
  assert.ok(html.includes('id="recoveryCodesDisplay"'));
  assert.ok(html.includes("SMS не отправляются."));
  assert.ok(!html.includes("/api/auth/sms/"));
  assert.ok(setup.includes("SMS-провайдер больше не используется"));
  assert.ok(setup.includes("8 резервных кодов"));
});

test("auth actions stay disabled until phone and password meet server validation", () => {
  assert.ok(html.includes("function updateAuthButtonStates()"));
  assert.ok(html.includes("login.disabled=!ready"));
  assert.ok(html.includes("register.disabled=!ready"));
  assert.ok(html.includes("digits.length>=10&&digits.length<=15"));
  assert.ok(html.includes("smsCode').value.length>=10"));
  assert.ok(html.includes("recoveryReady"));
  assert.ok(html.includes("addEventListener('input',updateAuthButtonStates)"));
});


test("root and published calculator pages stay identical and reset clears every calculator field", () => {
  assert.equal(html, publishedHtml, "API root and Render static publish files must not drift");
  const reset = html.match(/function resetExample\(\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(reset, "resetExample handler must exist");
  assert.ok(!reset[1].includes("continue"), "reset must not skip any calculator field");
  assert.ok(reset[1].includes("field.value=''"), "reset must clear every calculator field");
  assert.ok(reset[1].includes("el('targetMargin').value=''"), "reset must clear target margin");
  assert.ok(reset[1].includes("calc()"), "reset must recalculate results");
});


test("PRO-only break-even metric is hidden before subscription state is loaded", () => {
  assert.match(html, /<div class="metric" id="breakevenMetric" hidden>/);
  assert.ok(html.includes("el('breakevenMetric').hidden=!pro"));
});
