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


test("root and published calculator pages stay identical and reset every input to its example defaults", () => {
  assert.equal(html, publishedHtml, "API root and Render static publish files must not drift");
  const reset = html.match(/function resetExample\(\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(reset, "resetExample handler must exist");
  assert.ok(!reset[1].includes("continue"), "reset must not skip any calculator field");
  assert.match(html, /const DEFAULT_VALUES=Object\.fromEntries\(ids\.map/);
  assert.ok(reset[1].includes("field.value=DEFAULT_VALUES[id]??''"), "reset must restore every field's original example value");
  assert.ok(reset[1].includes("calc()"), "reset must recalculate results");
});
