import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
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
