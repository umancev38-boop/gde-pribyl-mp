import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const server = await readFile(new URL("../server.js", import.meta.url), "utf8");
const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");

test("server does not expose marketplace credential, connection or refresh endpoints", () => {
  assert.doesNotMatch(server, /\/api\/marketplaces/);
  assert.doesNotMatch(server, /normalizeMarketplaceCredentials|encryptCredentials|decryptCredentials|fetchMarketplaceSnapshot/);
  assert.doesNotMatch(server, /MARKETPLACE_ENCRYPTION_KEY|marketplaceEncryptionConfigured/);
});

test("owner dashboard and frontend do not advertise marketplace API integrations", () => {
  assert.doesNotMatch(server, /marketplace_integrations|marketplaceIntegrations/);
  assert.doesNotMatch(html, /marketplacePanel|wbApiToken|ozonApiKey|connectWb|connectOzon/);
  assert.match(html, /Тарифы Ozon без API-ключей/);
  assert.match(html, /Загрузи совместимые JSON-файлы тарифов WB/);
});
