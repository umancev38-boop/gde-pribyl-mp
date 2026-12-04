import express from "express";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { Readable } from "node:stream";
import { createGzip } from "node:zlib";
import { pipeline } from "node:stream/promises";
import { PLAN_ENTITLEMENTS, normalizePlanCode, isWithinPlanLimits } from "./lib/entitlements.js";
import { registerTesterRoutes } from "./lib/testers.js";

const { Pool } = pg;
const app = express();
app.disable("x-powered-by");
const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));
app.set("trust proxy", 1);
app.use(express.urlencoded({ extended: false, limit: "32kb" }));
app.use(express.json({ limit: "2mb" }));
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  res.setHeader("X-Permitted-Cross-Domain-Policies", "none");
  res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  if (req.path.startsWith("/api/")) res.setHeader("Cache-Control", "no-store, private");
  next();
});

const FRONTEND_ORIGIN = process.env.FRONTEND_ORIGIN || process.env.SITE_URL || "https://gde-pribyl-mp.onrender.com";
const FRONTEND_ORIGINS = new Set([
  "https://gde-pribyl-mp.onrender.com",
  FRONTEND_ORIGIN,
  ...(process.env.FRONTEND_ORIGINS || "").split(",").map((value) => value.trim()).filter(Boolean),
]);
function requestOrigin(req) {
  return `${req.protocol}://${req.get("host")}`;
}
function isAllowedOrigin(req) {
  const origin = req.headers.origin;
  return !origin || FRONTEND_ORIGINS.has(origin) || origin === requestOrigin(req);
}
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && isAllowedOrigin(req)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.setHeader("Access-Control-Allow-Credentials", "true");
  }
  if (req.method === "OPTIONS") {
    if (!isAllowedOrigin(req)) return res.sendStatus(403);
    return res.sendStatus(204);
  }
  next();
});


const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 30;
let rateLimitCleanupCounter = 0;
function rateLimit({ windowMs = RATE_LIMIT_WINDOW_MS, max = RATE_LIMIT_MAX } = {}) {
  // Shared PostgreSQL buckets survive API restarts and apply across instances.
  // Only a SHA-256 digest is stored, never the source IP itself.
  return async (req, res, next) => {
    if (!pool) return res.status(503).json({ error: "Защита запросов временно недоступна. Попробуй позже." });
    try {
      const source = String(req.ip || req.socket.remoteAddress || "unknown");
      const bucketKey = crypto.createHash("sha256")
        .update([req.method, req.baseUrl, req.path, source].join("|"))
        .digest("hex");
      const result = await pool.query(`
        INSERT INTO api_rate_limits(bucket_key, window_started_at, hits)
        VALUES($1, NOW(), 1)
        ON CONFLICT(bucket_key) DO UPDATE SET
          window_started_at = CASE
            WHEN api_rate_limits.window_started_at <= NOW() - ($2 * INTERVAL '1 millisecond')
            THEN NOW() ELSE api_rate_limits.window_started_at END,
          hits = CASE
            WHEN api_rate_limits.window_started_at <= NOW() - ($2 * INTERVAL '1 millisecond')
            THEN 1 ELSE api_rate_limits.hits + 1 END
        RETURNING hits,
          GREATEST(1, CEIL(EXTRACT(EPOCH FROM
            (window_started_at + ($2 * INTERVAL '1 millisecond') - NOW()))))::int AS retry_after
      `, [bucketKey, windowMs]);
      const row = result.rows[0];
      if (row.hits > max) {
        res.setHeader("Retry-After", String(row.retry_after));
        return res.status(429).json({ error: "Слишком много запросов. Подожди немного и повтори." });
      }
      rateLimitCleanupCounter += 1;
      if (rateLimitCleanupCounter >= 1000) {
        rateLimitCleanupCounter = 0;
        await pool.query("DELETE FROM api_rate_limits WHERE window_started_at < NOW() - INTERVAL '2 hours'").catch(() => {});
      }
      return next();
    } catch (error) {
      console.error("Rate limit storage failed:", error.message);
      return res.status(503).json({ error: "Не удалось проверить лимит запросов. Попробуй позже." });
    }
  };
}

const PORT = Number(process.env.PORT || 3000);
const SITE_URL = process.env.SITE_URL || "https://gde-pribyl-mp.onrender.com";


const MERCHANT_LOGIN = (process.env.ROBOKASSA_MERCHANT_LOGIN || "").trim();
const PASSWORD_1 = (process.env.ROBOKASSA_PASSWORD_1 || "").trim();
const PASSWORD_2 = (process.env.ROBOKASSA_PASSWORD_2 || "").trim();
const HASH_ALGORITHM = (process.env.ROBOKASSA_HASH || "MD5").trim().toLowerCase();
const TEST_MODE = process.env.ROBOKASSA_TEST_MODE === "true";
const DATABASE_URL = process.env.DATABASE_URL || "";
const ALLOWED_HASHES = new Set(["md5", "sha1", "sha256", "sha384", "sha512"]);

let plans = {};
try {
  plans = JSON.parse(process.env.PLAN_CONFIG_JSON || "{}");
} catch {
  console.error("PLAN_CONFIG_JSON is not valid JSON");
}

const pool = DATABASE_URL
  ? new Pool({
      connectionString: DATABASE_URL,
      ssl: process.env.PGSSLMODE === "disable" ? false : { rejectUnauthorized: false },
      max: 5,
      connectionTimeoutMillis: 5000
    })
  : null;

function digest(value) {
  return crypto.createHash(HASH_ALGORITHM).update(value, "utf8").digest("hex").toLowerCase();
}
function safeEqual(a, b) {
  const left = Buffer.from(String(a).toLowerCase());
  const right = Buffer.from(String(b).toLowerCase());
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}
function sortedShp(params) {
  return Object.keys(params)
    .filter((key) => key.toLowerCase().startsWith("shp_"))
    .sort((a, b) => a.localeCompare(b))
    .map((key) => `${key}=${params[key]}`);
}
function paymentSignature(amount, invoiceId, encodedReceipt, extraParams = {}) {
  const tail = sortedShp(extraParams);
  return digest([
    MERCHANT_LOGIN,
    amount,
    invoiceId,
    encodedReceipt,
    PASSWORD_1,
    ...tail
  ].join(":"));
}
function resultSignature(params) {
  const tail = sortedShp(params);
  return digest([
    params.OutSum,
    params.InvId,
    PASSWORD_2,
    ...tail
  ].join(":"));
}
function configReady() {
  const requiredPlans = ["pro", "business"];
  const plansReady = requiredPlans.every((code) => {
    const plan = plans[code];
    return plan && Number.isFinite(Number(plan.amount)) && Number(plan.amount) > 0 &&
      Number.isInteger(Number(plan.days)) && Number(plan.days) >= 1;
  });
  return Boolean(pool && MERCHANT_LOGIN && PASSWORD_1 && PASSWORD_2 &&
    ALLOWED_HASHES.has(HASH_ALGORITHM) && plansReady);
}

async function initDb() {
  if (!pool) throw new Error("DATABASE_URL is not configured");
  const client=await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock(73291428615001)");
    await client.query(`
    CREATE TABLE IF NOT EXISTS api_rate_limits (
      bucket_key TEXT PRIMARY KEY,
      window_started_at TIMESTAMPTZ NOT NULL,
      hits INTEGER NOT NULL CHECK (hits >= 1)
    );
    CREATE INDEX IF NOT EXISTS api_rate_limits_window_idx ON api_rate_limits(window_started_at);
    CREATE TABLE IF NOT EXISTS users (
      id BIGSERIAL PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      password_salt TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      email_verified BOOLEAN NOT NULL DEFAULT TRUE
    );
    ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT TRUE;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS phone TEXT;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_verified BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE users ALTER COLUMN email DROP NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS users_phone_unique_idx ON users(phone) WHERE phone IS NOT NULL;
    CREATE TABLE IF NOT EXISTS user_recovery_codes (
      user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      code_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (user_id, code_hash)
    );
    CREATE INDEX IF NOT EXISTS user_recovery_codes_user_idx ON user_recovery_codes(user_id);
    CREATE TABLE IF NOT EXISTS user_sessions (
      token_hash TEXT PRIMARY KEY,
      user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS user_sessions_user_idx ON user_sessions(user_id);
    CREATE TABLE IF NOT EXISTS user_products (
      user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      data JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS user_products_user_idx ON user_products(user_id);
    CREATE TABLE IF NOT EXISTS user_history (
      user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      data JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS user_history_user_idx ON user_history(user_id);
    CREATE TABLE IF NOT EXISTS user_data_tombstones (
      user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      record_id TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (user_id, record_id)
    );
    CREATE TABLE IF NOT EXISTS user_data_versions (
      user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      version BIGINT NOT NULL DEFAULT 0,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS payments (
      id BIGSERIAL PRIMARY KEY,
      plan_code TEXT NOT NULL,
      amount NUMERIC(12,2) NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      robokassa_invoice_id TEXT UNIQUE NOT NULL,
      customer_token TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      paid_at TIMESTAMPTZ
    );
    ALTER TABLE payments ADD COLUMN IF NOT EXISTS customer_token TEXT;
    ALTER TABLE payments ADD COLUMN IF NOT EXISTS user_id BIGINT REFERENCES users(id);
    CREATE INDEX IF NOT EXISTS payments_user_idx ON payments(user_id);
    CREATE INDEX IF NOT EXISTS payments_customer_token_idx ON payments(customer_token);
    CREATE TABLE IF NOT EXISTS subscriptions (
      id BIGSERIAL PRIMARY KEY,
      plan_code TEXT NOT NULL,
      starts_at TIMESTAMPTZ NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      payment_id BIGINT NOT NULL UNIQUE REFERENCES payments(id),
      user_id BIGINT REFERENCES users(id),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS user_id BIGINT REFERENCES users(id);
    CREATE INDEX IF NOT EXISTS subscriptions_user_expiry_idx ON subscriptions(user_id, expires_at DESC);
    CREATE TABLE IF NOT EXISTS tester_campaigns (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      code_hash TEXT NOT NULL,
      active BOOLEAN NOT NULL DEFAULT TRUE,
      max_uses INTEGER NOT NULL CHECK (max_uses BETWEEN 1 AND 500),
      duration_days INTEGER NOT NULL CHECK (duration_days BETWEEN 1 AND 60),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS tester_access (
      id BIGSERIAL PRIMARY KEY,
      user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      campaign_id INTEGER NOT NULL REFERENCES tester_campaigns(id) ON DELETE CASCADE,
      activated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMPTZ NOT NULL,
      revoked_at TIMESTAMPTZ,
      UNIQUE(user_id, campaign_id)
    );
    CREATE INDEX IF NOT EXISTS tester_access_expiry_idx ON tester_access(user_id, expires_at DESC);
    `);
  } finally {
    await client.query("SELECT pg_advisory_unlock(73291428615001)").catch(()=>{});
    client.release();
  }
}


function stableRecordSerialize(value) {
  if (Array.isArray(value)) return "[" + value.map(stableRecordSerialize).join(",") + "]";
  if (value && typeof value === "object") return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + stableRecordSerialize(value[key])).join(",") + "}";
  return JSON.stringify(value);
}
function legacyRecordId(value, namespace) {
  const input=namespace+":"+stableRecordSerialize(value);
  let hash=0xcbf29ce484222325n;
  for(let i=0;i<input.length;i++){hash^=BigInt(input.charCodeAt(i));hash=BigInt.asUintN(64,hash*0x100000001b3n);}
  return "legacy:"+hash.toString(16).padStart(16,"0");
}

const SESSION_COOKIE = "gpm_session";
const SESSION_DAYS = 30;
const hashToken = token => crypto.createHash("sha256").update(token).digest("hex");
function cookieValue(req,name) {
  const item=String(req.headers.cookie||"").split(";").map(x=>x.trim()).find(x=>x.startsWith(name+"="));
  if (!item) return "";
  try { return decodeURIComponent(item.slice(name.length+1)); } catch { return ""; }
}
function bearerToken(req) {
  const value=String(req.headers.authorization||"");
  const match=value.match(/^Bearer\s+([A-Za-z0-9_-]{32,128})$/i);
  return match?match[1]:"";
}
function sessionCookie(res,token) {
  res.cookie(SESSION_COOKIE,token,{httpOnly:true,secure:true,sameSite:"none",path:"/",maxAge:SESSION_DAYS*86400000});
}
function clearSession(res) {
  res.clearCookie(SESSION_COOKIE,{httpOnly:true,secure:true,sameSite:"none",path:"/"});
}
function sameOrigin(req,res,next) {
  if (!req.headers.origin || !isAllowedOrigin(req)) {
    return res.status(403).json({error:"Запрос отклонён: неверный источник."});
  }
  next();
}
function derivePassword(password,salt) {
  return new Promise((resolve,reject)=>crypto.scrypt(password,salt,64,{N:16384,r:8,p:1,maxmem:64*1024*1024},(err,key)=>err?reject(err):resolve(key.toString("hex"))));
}
async function createUserSession(userId, db = pool) {
  const token=crypto.randomBytes(32).toString("base64url");
  await db.query("INSERT INTO user_sessions(token_hash,user_id,expires_at) VALUES($1,$2,NOW()+INTERVAL '30 days')",[hashToken(token),userId]);
  return token;
}
function normalizePhone(value) {
  const raw=String(value||"").trim();
  if(!/^\+?[0-9 ()-]+$/.test(raw)) return "";
  const digits=raw.replace(/\D/g,"");
  return digits.length>=10&&digits.length<=15?digits:"";
}

// Owner access is disabled until OWNER_PHONE is explicitly configured in Render.
// Fail closed: an empty or invalid value never grants administrative privileges.
const OWNER_PHONE = normalizePhone(process.env.OWNER_PHONE);

async function requireUser(req,res,next) {
  if(!pool) return res.status(503).json({error:"База данных не настроена."});
  try {
    const token=bearerToken(req)||cookieValue(req,SESSION_COOKIE);
    if(!token||token.length>128) return res.status(401).json({error:"Войди в аккаунт, чтобы продолжить."});
    const result=await pool.query(`SELECT u.id,u.email,u.phone,u.phone_verified FROM user_sessions s JOIN users u ON u.id=s.user_id
      WHERE s.token_hash=$1 AND s.expires_at>NOW() LIMIT 1`,[hashToken(token)]);
    if(!result.rowCount) return res.status(401).json({error:"Сессия завершена. Войди снова."});
    req.user=result.rows[0]; next();
  } catch(error) {
    console.error("Session lookup failed:",error.message);
    res.status(500).json({error:"Не удалось проверить сессию."});
  }
}
async function accountPlan(userId) {
  const paid=await pool.query("SELECT plan_code,expires_at FROM subscriptions WHERE user_id=$1 AND expires_at>NOW() ORDER BY CASE plan_code WHEN 'business' THEN 2 WHEN 'pro' THEN 1 ELSE 0 END DESC,expires_at DESC LIMIT 1",[userId]);
  if(paid.rowCount) {
    const plan=normalizePlanCode(paid.rows[0].plan_code);
    return {plan,expiresAt:paid.rows[0].expires_at,limits:PLAN_ENTITLEMENTS[plan],tester:false};
  }
  const grant=await pool.query("SELECT expires_at FROM tester_access WHERE user_id=$1 AND revoked_at IS NULL AND expires_at>NOW() ORDER BY expires_at DESC LIMIT 1",[userId]);
  if(grant.rowCount) return {plan:"pro",expiresAt:grant.rows[0].expires_at,limits:PLAN_ENTITLEMENTS.pro,tester:true};
  return {plan:"free",expiresAt:null,limits:PLAN_ENTITLEMENTS.free,tester:false};
}
function validPassword(value) {
  return typeof value === "string" && value.length >= 10 && value.length <= 128;
}
function recoveryCodeHash(value) {
  const normalized = String(value || "").toUpperCase().replace(/[\s-]/g, "");
  return crypto.createHash("sha256").update(normalized, "utf8").digest("hex");
}
async function replaceRecoveryCodes(userId, db = pool) {
  const codes = Array.from({ length: 8 }, () => crypto.randomBytes(9).toString("base64url").toUpperCase());
  const hashes = codes.map(recoveryCodeHash);
  await db.query("DELETE FROM user_recovery_codes WHERE user_id=$1", [userId]);
  await db.query(
    "INSERT INTO user_recovery_codes(user_id,code_hash) SELECT $1,value FROM unnest($2::text[]) AS value",
    [userId, hashes]
  );
  return codes;
}
function authUserPayload(user) {
  const isOwner = Boolean(OWNER_PHONE && normalizePhone(user.phone) === OWNER_PHONE);
  return { id: user.id, email: user.email || null, phone: user.phone, phoneVerified: Boolean(user.phone_verified), role: isOwner ? "owner" : "user", isOwner };
}
function authValidationError(res, phone, password) {
  if (!phone) {
    res.status(400).json({ error: "Укажи корректный номер телефона: от 10 до 15 цифр, можно с +." });
    return true;
  }
  if (!validPassword(password)) {
    res.status(400).json({ error: "Пароль должен содержать от 10 до 128 символов." });
    return true;
  }
  return false;
}

app.post("/api/auth/register", rateLimit({ max: 5, windowMs: 600000 }), sameOrigin, async (req, res) => {
  const phone = normalizePhone(req.body?.phone);
  const password = req.body?.password;
  if (authValidationError(res, phone, password)) return;
  const salt = crypto.randomBytes(16).toString("hex");
  const passwordHash = await derivePassword(password, salt);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const created = await client.query(
      "INSERT INTO users(email,phone,phone_verified,password_salt,password_hash,email_verified) VALUES(NULL,$1,FALSE,$2,$3,TRUE) RETURNING id,email,phone,phone_verified",
      [phone, salt, passwordHash]
    );
    const user = created.rows[0];
    const recoveryCodes = await replaceRecoveryCodes(user.id, client);
    const sessionToken = await createUserSession(user.id, client);
    await client.query("COMMIT");
    sessionCookie(res, sessionToken);
    return res.status(201).json({
      user: authUserPayload(user),
      ...await accountPlan(user.id),
      recoveryCodes,
      sessionToken
    });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    if (error.code === "23505") return res.status(409).json({ error: "Аккаунт с таким номером уже существует. Войди или восстанови доступ по резервному коду." });
    console.error("Account registration failed:", error.message);
    return res.status(500).json({ error: "Не удалось создать аккаунт. Попробуй позже." });
  } finally {
    client.release();
  }
});

app.post("/api/auth/login", rateLimit({ max: 10, windowMs: 600000 }), sameOrigin, async (req, res) => {
  const phone = normalizePhone(req.body?.phone);
  const password = req.body?.password;
  if (!phone || !validPassword(password)) return res.status(400).json({ error: "Проверь номер телефона и пароль." });
  try {
    const found = await pool.query(
      "SELECT id,email,phone,phone_verified,password_salt,password_hash FROM users WHERE phone=$1 LIMIT 1",
      [phone]
    );
    if (!found.rowCount) {
      await derivePassword(password, "gpm-login-timing-salt");
      return res.status(401).json({ error: "Неверный номер телефона или пароль." });
    }
    const user = found.rows[0];
    const candidate = await derivePassword(password, user.password_salt);
    if (!safeEqual(candidate, user.password_hash)) {
      return res.status(401).json({ error: "Неверный номер телефона или пароль." });
    }
    const sessionToken = await createUserSession(user.id);
    sessionCookie(res, sessionToken);
    return res.json({ user: authUserPayload(user), ...await accountPlan(user.id), sessionToken });
  } catch (error) {
    console.error("Account login failed:", error.message);
    return res.status(500).json({ error: "Не удалось выполнить вход. Попробуй позже." });
  }
});

app.post("/api/auth/recover", rateLimit({ max: 5, windowMs: 600000 }), sameOrigin, async (req, res) => {
  const phone = normalizePhone(req.body?.phone);
  const recoveryCode = String(req.body?.recoveryCode || "");
  const newPassword = req.body?.newPassword;
  if (!phone || recoveryCode.length < 8 || recoveryCode.length > 32 || !validPassword(newPassword)) {
    return res.status(400).json({ error: "Проверь номер, резервный код и новый пароль (не менее 10 символов)." });
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const found = await client.query(
      "SELECT id,email,phone,phone_verified FROM users WHERE phone=$1 FOR UPDATE",
      [phone]
    );
    if (!found.rowCount) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Неверный номер или резервный код." });
    }
    const user = found.rows[0];
    const code = await client.query(
      "SELECT code_hash FROM user_recovery_codes WHERE user_id=$1 AND code_hash=$2 FOR UPDATE",
      [user.id, recoveryCodeHash(recoveryCode)]
    );
    if (!code.rowCount) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Неверный номер или резервный код." });
    }
    const salt = crypto.randomBytes(16).toString("hex");
    const passwordHash = await derivePassword(newPassword, salt);
    await client.query("UPDATE users SET password_salt=$1,password_hash=$2 WHERE id=$3", [salt, passwordHash, user.id]);
    const recoveryCodes = await replaceRecoveryCodes(user.id, client);
    await client.query("DELETE FROM user_sessions WHERE user_id=$1", [user.id]);
    const sessionToken = await createUserSession(user.id, client);
    await client.query("COMMIT");
    sessionCookie(res, sessionToken);
    return res.json({ user: authUserPayload(user), ...await accountPlan(user.id), recoveryCodes, sessionToken });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Account recovery failed:", error.message);
    return res.status(500).json({ error: "Не удалось восстановить доступ. Попробуй позже." });
  } finally {
    client.release();
  }
});

app.put("/api/auth/password", rateLimit({ max: 5, windowMs: 600000 }), requireUser, sameOrigin, async (req, res) => {
  const password = req.body?.password;
  if (!validPassword(password)) return res.status(400).json({ error: "Пароль должен содержать от 10 до 128 символов." });
  const client = await pool.connect();
  try {
    const salt = crypto.randomBytes(16).toString("hex");
    const passwordHash = await derivePassword(password, salt);
    await client.query("BEGIN");
    await client.query("UPDATE users SET password_salt=$1,password_hash=$2 WHERE id=$3", [salt, passwordHash, req.user.id]);
    const token = bearerToken(req) || cookieValue(req, SESSION_COOKIE);
    await client.query("DELETE FROM user_sessions WHERE user_id=$1 AND token_hash<>$2", [req.user.id, hashToken(token)]);
    const recoveryCodes = await replaceRecoveryCodes(req.user.id, client);
    await client.query("COMMIT");
    res.setHeader("Cache-Control", "no-store, private");
    return res.json({ saved: true, recoveryCodes });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Account password update failed:", error.message);
    return res.status(500).json({ error: "Не удалось обновить пароль." });
  } finally {
    client.release();
  }
});

app.post("/api/auth/recovery-codes", rateLimit({ max: 5, windowMs: 600000 }), requireUser, sameOrigin, async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const recoveryCodes = await replaceRecoveryCodes(req.user.id, client);
    await client.query("COMMIT");
    res.setHeader("Cache-Control", "no-store, private");
    return res.json({ recoveryCodes });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Recovery code rotation failed:", error.message);
    return res.status(500).json({ error: "Не удалось создать резервные коды." });
  } finally {
    client.release();
  }
});

app.put("/api/auth/phone", rateLimit({ max: 5, windowMs: 600000 }), requireUser, sameOrigin, async (req, res) => {
  const phone = normalizePhone(req.body?.phone);
  if (!phone) return res.status(400).json({ error: "Укажи корректный номер телефона: от 10 до 15 цифр." });
  try {
    const current = await pool.query("SELECT phone FROM users WHERE id=$1", [req.user.id]);
    if (current.rows[0]?.phone && current.rows[0].phone !== phone) {
      return res.status(409).json({ error: "Номер уже привязан. Его изменение без проверки владения номером отключено." });
    }
    const updated = await pool.query(
      "UPDATE users SET phone=$1,phone_verified=FALSE WHERE id=$2 AND (phone IS NULL OR phone=$1) RETURNING id,email,phone,phone_verified",
      [phone, req.user.id]
    );
    if (!updated.rowCount) return res.status(409).json({ error: "Не удалось привязать номер к этому аккаунту." });
    return res.json({ user: authUserPayload(updated.rows[0]) });
  } catch (error) {
    if (error.code === "23505") return res.status(409).json({ error: "Этот номер уже используется другим аккаунтом." });
    console.error("Account phone update failed:", error.message);
    return res.status(500).json({ error: "Не удалось сохранить номер телефона." });
  }
});

app.get("/api/auth/me",rateLimit({ max: 60 }),requireUser,async(req,res)=>{
  res.setHeader("Cache-Control","no-store, private");
  res.json({user:{...req.user,...authUserPayload(req.user)},...await accountPlan(req.user.id)});
});

// Temporary, token-protected logical backup. Remove BACKUP_EXPORT_TOKEN after export.
function quoteBackupIdentifier(value) {
  return '"' + String(value).replace(/"/g, '""') + '"';
}
app.get("/api/internal/backup/export/:token", async (req,res)=>{
  const expected=String(process.env.BACKUP_EXPORT_TOKEN||"");
  const supplied=String(req.params.token||"");
  if(expected.length<48 || supplied.length!==expected.length ||
     !crypto.timingSafeEqual(Buffer.from(expected),Buffer.from(supplied))) {
    return res.sendStatus(404);
  }
  if(!pool) return res.status(503).json({error:"Database is unavailable."});
  let client;
  try {
    client=await pool.connect();
    const exportedAt=new Date().toISOString();
    const stamp=exportedAt.replace(/[:.]/g,"-");
    res.status(200);
    res.setHeader("Content-Type","application/gzip");
    res.setHeader("Content-Disposition",'attachment; filename="gde-pribyl-mp-backup-'+stamp+'.jsonl.gz"');
    res.setHeader("Cache-Control","no-store, no-cache, private, max-age=0");
    res.setHeader("X-Content-Type-Options","nosniff");
    const backupStream=async function*(){
      let transactionOpen=false;
      try {
        await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        transactionOpen=true;
        const dbInfo=await client.query("SELECT current_database() AS database_name,current_setting('server_version') AS postgres_version");
        const tables=await client.query("SELECT c.oid::text AS oid,c.relname AS table_name FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p') ORDER BY c.relname");
        const sequences=await client.query("SELECT schemaname,sequencename,data_type,start_value,min_value,max_value,increment_by,cycle,cache_size,last_value FROM pg_sequences WHERE schemaname='public' ORDER BY sequencename");
        const backupHmac=crypto.createHmac("sha256",expected);
        const emitRawLine=(line)=>{
          backupHmac.update(line);
          return line;
        };
        const emitRecord=(record)=>emitRawLine(JSON.stringify(record)+"\\n");
        yield emitRecord({type:"manifest",format:"gde-pribyl-mp-logical-backup",version:1,exportedAt,database:dbInfo.rows[0],tableCount:tables.rowCount,sequenceCount:sequences.rowCount});
        for(const table of tables.rows) {
          const columns=await client.query("SELECT a.attname AS name,format_type(a.atttypid,a.atttypmod) AS data_type,a.attnotnull AS not_null,pg_get_expr(ad.adbin,ad.adrelid) AS column_default,a.attidentity AS identity_generation,a.attgenerated AS generated FROM pg_attribute a LEFT JOIN pg_attrdef ad ON ad.adrelid=a.attrelid AND ad.adnum=a.attnum WHERE a.attrelid=$1::oid AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum",[table.oid]);
          const constraints=await client.query("SELECT conname AS name,contype AS type,pg_get_constraintdef(oid,true) AS definition FROM pg_constraint WHERE conrelid=$1::oid ORDER BY conname",[table.oid]);
          const indexes=await client.query("SELECT i.indexname AS name,i.indexdef AS definition FROM pg_indexes i WHERE i.schemaname='public' AND i.tablename=$1 AND NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid=$2::oid AND c.conname=i.indexname) ORDER BY i.indexname",[table.table_name,table.oid]);
          const rows=await client.query("SELECT COUNT(*)::text AS row_count,COALESCE(json_agg(to_jsonb(t)::text)::text,'[]') AS rows FROM "+quoteBackupIdentifier(table.table_name)+" t");
          yield emitRawLine('{"type":"table","name":'+JSON.stringify(table.table_name)+',"columns":'+JSON.stringify(columns.rows)+',"constraints":'+JSON.stringify(constraints.rows)+',"indexes":'+JSON.stringify(indexes.rows)+',"rowCount":'+rows.rows[0].row_count+',"rows":'+rows.rows[0].rows+"}\\n");
        }
        yield emitRecord({type:"sequences",items:sequences.rows});
        const signature=backupHmac.digest("hex");
        await client.query("COMMIT");
        transactionOpen=false;
        yield JSON.stringify({type:"complete",exportedAt,tableCount:tables.rowCount,hmac:signature})+"\n";
      } catch(error) {
        if(transactionOpen) await client.query("ROLLBACK").catch(()=>{});
        throw error;
      } finally {
        if(transactionOpen) await client.query("ROLLBACK").catch(()=>{});
        client.release();
      }
    };
    await pipeline(Readable.from(backupStream()),createGzip({level:9}),res);
  } catch(error) {
    console.error("Protected database export failed:",error.message);
    if(!res.headersSent) return res.status(500).json({error:"Database export failed."});
    res.destroy(error);
  }
});

// Read-only owner dashboard summary. OWNER_OVERVIEW_SINCE resets displayed launch statistics without deleting customer or payment records.
app.get("/api/admin/overview",rateLimit({ max: 10, windowMs: 60000 }),requireUser,async(req,res)=>{
  const isOwner = Boolean(OWNER_PHONE && normalizePhone(req.user.phone) === OWNER_PHONE);
  if (!isOwner) return res.status(403).json({error:"Недостаточно прав."});
  try {
    const overviewSince = process.env.OWNER_OVERVIEW_SINCE || "1970-01-01T00:00:00.000Z";
    const [users,payments,subscriptions,planCounts] = await Promise.all([
      pool.query("SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE created_at>=NOW()-INTERVAL '30 days')::int AS new_last_30_days FROM users WHERE created_at >= $1::timestamptz",[overviewSince]),
      pool.query("SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE status='paid')::int AS paid, COUNT(*) FILTER (WHERE status='pending')::int AS pending, COALESCE(SUM(amount) FILTER (WHERE status='paid'),0)::numeric(14,2)::text AS revenue FROM payments WHERE created_at >= $1::timestamptz",[overviewSince]),
      pool.query("SELECT COUNT(*)::int AS active FROM subscriptions s JOIN payments p ON p.id=s.payment_id WHERE s.expires_at>NOW() AND p.created_at >= $1::timestamptz",[overviewSince]),
      pool.query("SELECT s.plan_code,COUNT(*)::int AS active FROM subscriptions s JOIN payments p ON p.id=s.payment_id WHERE s.expires_at>NOW() AND p.created_at >= $1::timestamptz GROUP BY s.plan_code ORDER BY s.plan_code",[overviewSince])
    ]);
    res.setHeader("Cache-Control","no-store, private");
    return res.json({
      role:"owner",
      users:{total:users.rows[0].total,newLast30Days:users.rows[0].new_last_30_days},
      payments:{total:payments.rows[0].total,paid:payments.rows[0].paid,pending:payments.rows[0].pending,revenue:payments.rows[0].revenue},
      activeSubscriptions:subscriptions.rows[0].active,
      subscriptionsByPlan:Object.fromEntries(planCounts.rows.map(row=>[row.plan_code,row.active]))
    });
  } catch(error) {
    console.error("Owner overview failed:",error.message);
    return res.status(500).json({error:"Не удалось загрузить сводку владельца."});
  }
});
app.post("/api/auth/logout",rateLimit({ max: 10 }),sameOrigin,async(req,res)=>{
  const token=bearerToken(req)||cookieValue(req,SESSION_COOKIE);
  if(pool&&token) await pool.query("DELETE FROM user_sessions WHERE token_hash=$1",[hashToken(token)]).catch(()=>{});
  clearSession(res);res.json({ok:true});
});
app.get("/api/account/data",rateLimit({ max: 60 }),requireUser,async(req,res)=>{
  let client;
  try {
    await pool.query("INSERT INTO user_data_versions(user_id,version) VALUES($1,0) ON CONFLICT(user_id) DO NOTHING",[req.user.id]);
    client=await pool.connect();
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    // A PostgreSQL transaction client must execute queries sequentially.
    const products=await client.query("SELECT data FROM user_products WHERE user_id=$1 ORDER BY created_at",[req.user.id]);
    const history=await client.query("SELECT data FROM user_history WHERE user_id=$1 ORDER BY created_at",[req.user.id]);
    const entitlement=await accountPlan(req.user.id);
    const version=await client.query("SELECT version FROM user_data_versions WHERE user_id=$1",[req.user.id]);
    const tombstones=await client.query("SELECT record_id FROM user_data_tombstones WHERE user_id=$1",[req.user.id]);
    const migrateLegacyRows=(rows,namespace)=>rows.map(row=>{
      const data=row.data;
      if(!data||typeof data!=="object"||Array.isArray(data)) throw new Error("Invalid stored account record");
      return data.id?data:{...data,id:legacyRecordId(data,namespace)};
    });
    const productRows=migrateLegacyRows(products.rows,"products");
    const historyRows=migrateLegacyRows(history.rows,"history");
    const deletedIds=tombstones.rows.map(row=>row.record_id);
    const deletedSet=new Set(deletedIds);
    const plan=entitlement;
    await client.query("COMMIT");
    res.setHeader("Cache-Control","no-store, private");
    res.json({products:productRows.filter(row=>!deletedSet.has(row.id)),history:historyRows.filter(row=>!deletedSet.has(row.id)),deletedIds,version:Number(version.rows[0].version),...plan});
  } catch(error) {
    if(client) await client.query("ROLLBACK").catch(()=>{});
    console.error("Account data read failed:",error.message);
    res.status(500).json({error:"Не удалось загрузить данные аккаунта."});
  } finally {
    client?.release();
  }
});
app.put("/api/account/data",rateLimit({ max: 20 }),requireUser,sameOrigin,async(req,res)=>{
  const products=req.body?.products,history=req.body?.history,expectedVersion=req.body?.expectedVersion,deletedIds=req.body?.deletedIds??[];
  if(!Array.isArray(products)||!Array.isArray(history)) return res.status(400).json({error:"Ожидаются массивы products и history."});
  if(!Number.isSafeInteger(expectedVersion)||expectedVersion<0) return res.status(400).json({error:"Ожидается корректная версия данных expectedVersion."});
  if(!Array.isArray(deletedIds)||deletedIds.length>50000||deletedIds.some(id=>typeof id!=="string"||id.length<1||id.length>128)) return res.status(400).json({error:"Некорректный список удалённых записей."});
  try {
    const plan=await accountPlan(req.user.id);
    if(!isWithinPlanLimits(plan.plan,products.length,history.length)) return res.status(403).json({error:"Лимит тарифа превышен.",plan:plan.plan,limits:plan.limits});
    if(Buffer.byteLength(JSON.stringify({products,history,deletedIds}),"utf8")>1800000) return res.status(413).json({error:"Размер данных превышает 1,8 МБ."});
    if([...products,...history].some(x=>!x||typeof x!=="object"||Array.isArray(x))) return res.status(400).json({error:"Некорректная запись данных."});
    const recordIds=new Set();
    for(const record of [...products,...history]) {
      const id=record.id;
      if(typeof id!=="string"||id.length<1||id.length>128||id.trim()!==id) {
        return res.status(400).json({error:"Каждая запись должна иметь корректный ID длиной от 1 до 128 символов."});
      }
      if(recordIds.has(id)) {
        return res.status(400).json({error:"Обнаружены записи с одинаковым ID. Данные не сохранены. Проверь локальные и облачные копии.",code:"DUPLICATE_RECORD_ID"});
      }
      recordIds.add(id);
    }
    const client=await pool.connect();
    let activeProducts=products,activeHistory=history;
    let conflictVersion=null,versionConflict=false;
    try {
      await client.query("BEGIN");
      await client.query("INSERT INTO user_data_versions(user_id,version) VALUES($1,0) ON CONFLICT(user_id) DO NOTHING",[req.user.id]);
      const current=await client.query("SELECT version FROM user_data_versions WHERE user_id=$1 FOR UPDATE",[req.user.id]);
      const currentVersion=Number(current.rows[0].version);
      if(currentVersion!==expectedVersion) {
        conflictVersion=currentVersion;
        versionConflict=true;
        await client.query("ROLLBACK");
      } else {
        if(deletedIds.length) await client.query("INSERT INTO user_data_tombstones(user_id,record_id) SELECT $1,value FROM jsonb_array_elements_text($2::jsonb) AS value ON CONFLICT(user_id,record_id) DO NOTHING",[req.user.id,JSON.stringify(deletedIds)]);
        const allDeleted=await client.query("SELECT record_id FROM user_data_tombstones WHERE user_id=$1",[req.user.id]);
        const deletedSet=new Set(allDeleted.rows.map(row=>row.record_id));
        activeProducts=products.filter(row=>!deletedSet.has(row.id));
        activeHistory=history.filter(row=>!deletedSet.has(row.id));
        await client.query("DELETE FROM user_products WHERE user_id=$1",[req.user.id]);
        await client.query("DELETE FROM user_history WHERE user_id=$1",[req.user.id]);
        if(activeProducts.length) await client.query("INSERT INTO user_products(user_id,data) SELECT $1,value FROM jsonb_array_elements($2::jsonb) AS value",[req.user.id,JSON.stringify(activeProducts)]);
        if(activeHistory.length) await client.query("INSERT INTO user_history(user_id,data) SELECT $1,value FROM jsonb_array_elements($2::jsonb) AS value",[req.user.id,JSON.stringify(activeHistory)]);
        const updated=await client.query("UPDATE user_data_versions SET version=version+1,updated_at=NOW() WHERE user_id=$1 RETURNING version",[req.user.id]);
        await client.query("COMMIT");
        conflictVersion=Number(updated.rows[0].version);
      }
    } catch(error) { await client.query("ROLLBACK").catch(()=>{});throw error; }
    finally { client.release(); }
    if(versionConflict) return res.status(409).json({error:"Данные изменились на другом устройстве. Загрузи актуальную версию и повтори синхронизацию.",code:"SYNC_VERSION_CONFLICT",currentVersion:conflictVersion});
    res.json({saved:true,version:conflictVersion,productCount:activeProducts.length,historyCount:activeHistory.length,deletedCount:deletedIds.length,plan:plan.plan,limits:plan.limits});
  } catch(error) {
    console.error("Account data save failed:",error.message);
    res.status(500).json({error:"Не удалось сохранить данные аккаунта."});
  }
});


app.get("/testers.js", (_req, res) => {
  res.setHeader("Cache-Control", "public, max-age=300");
  res.type("application/javascript").sendFile(path.join(ROOT_DIR, "public", "testers.js"));
});
app.get("/", (_req, res) => res.sendFile(path.join(ROOT_DIR, "index.html")));
app.get("/legal.html", (_req, res) => res.sendFile(path.join(ROOT_DIR, "legal.html")));

app.get("/health", async (_req, res) => {
  let databaseHealthy=false;
  if(pool) { try { await pool.query("SELECT 1"); databaseHealthy=true; } catch(error) { console.error("Health database check failed:",error.message); } }
  const healthy=Boolean(pool)&&databaseHealthy;
  res.setHeader("Cache-Control","no-store");
  res.status(healthy?200:503).json({
    ok: healthy, version: "1.0.0", accountsConfigured: Boolean(pool), serverSideQuotas: true,
    paymentsConfigured: configReady(), smsConfigured: false, passwordAuthConfigured: true, recoveryCodesConfigured: true, databaseConfigured: Boolean(pool), databaseHealthy,
    merchantConfigured: Boolean(MERCHANT_LOGIN), passwordsConfigured: Boolean(PASSWORD_1 && PASSWORD_2),
    plansConfigured: Object.keys(plans).length > 0, testMode: TEST_MODE, entitlements: PLAN_ENTITLEMENTS,
    planSummary: Object.fromEntries(Object.entries(plans).map(([code, plan]) => [code, { amount: Number(plan.amount), days: Number(plan.days), label: String(plan.label || code) }]))
  });
});

app.post("/api/payments/create", rateLimit({ max: 8 }), requireUser, sameOrigin, async (req, res) => {
  if (!configReady()) {
    return res.status(503).json({ error: "Платежи пока не настроены на сервере." });
  }
  const planCode = String(req.body?.plan || "");
  const email = req.user.email;
  const userId = req.user.id;
  const plan = plans[planCode];
  if (!plan || !Number.isFinite(Number(plan.amount)) || Number(plan.amount) <= 0 ||
      !Number.isInteger(Number(plan.days)) || Number(plan.days) < 1) {
    return res.status(400).json({ error: "Неизвестный или не настроенный тариф." });
  }

  const amount = Number(plan.amount).toFixed(2);
  const client = await pool.connect();
  try {
    const invoiceId = String(Date.now()) + String(crypto.randomInt(1000, 9999));
    await client.query(
      "INSERT INTO payments(plan_code, amount, status, robokassa_invoice_id, user_id) VALUES($1,$2,'pending',$3,$4)",
      [planCode, amount, invoiceId, userId]
    );

    const itemName = `Подписка Где прибыль МП ${String(plan.label || planCode).slice(0, 70)}`.slice(0, 128);
    const receiptJson = JSON.stringify({
      items: [{
        name: itemName,
        quantity: 1,
        sum: Number(amount),
        payment_object: "service",
        tax: "none"
      }]
    });
    // Robokassa expects Receipt in application/x-www-form-urlencoded form:
    // spaces must be encoded as "+" (not "%20"). Use the exact same value
    // both in the request and in SignatureValue.
    const encodedReceipt = new URLSearchParams({ receipt: receiptJson }).toString().slice("receipt=".length);
    const params = {
      MerchantLogin: MERCHANT_LOGIN,
      OutSum: amount,
      InvId: invoiceId,
      Description: `Подписка Где прибыль МП ${String(plan.label || planCode).slice(0, 80)}`,
      Receipt: encodedReceipt,
      Culture: "ru",
      Encoding: "utf-8",
      Shp_user: String(userId)
    };
    if (email) params.Email = email;
    if (TEST_MODE) params.IsTest = "1";
    params.SignatureValue = paymentSignature(amount, invoiceId, encodedReceipt, { Shp_user: String(userId) });

    res.json({
      paymentUrl: "https://auth.robokassa.ru/Merchant/Index.aspx",
      paymentParams: params
    });
  } catch (error) {
    console.error("Payment creation failed:", error.message);
    res.status(500).json({ error: "Не удалось создать платёж." });
  } finally {
    client.release();
  }
});

async function settleConfirmedPayment(invoiceId, userId, amount) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const found = await client.query(
      "SELECT * FROM payments WHERE robokassa_invoice_id=$1 FOR UPDATE",
      [invoiceId]
    );
    if (!found.rowCount) {
      await client.query("ROLLBACK");
      return { ok: false, status: 404, code: "UNKNOWN_INVOICE" };
    }
    const payment = found.rows[0];
    if (String(payment.user_id || "") !== userId) {
      await client.query("ROLLBACK");
      return { ok: false, status: 400, code: "USER_MISMATCH" };
    }
    if (Number(payment.amount).toFixed(2) !== Number(amount).toFixed(2)) {
      await client.query("ROLLBACK");
      return { ok: false, status: 400, code: "AMOUNT_MISMATCH" };
    }
    const plan = plans[payment.plan_code];
    if (!plan || !Number.isInteger(Number(plan.days)) || Number(plan.days) < 1) {
      await client.query("ROLLBACK");
      return { ok: false, status: 500, code: "PLAN_CONFIG_ERROR" };
    }

    // Reconcile payment and entitlement together. Repeated notifications repair
    // older paid records that may have no corresponding subscription row.
    await client.query(
      "UPDATE payments SET status='paid', paid_at=COALESCE(paid_at,NOW()) WHERE id=$1",
      [payment.id]
    );
    const ensured = await client.query(
      `INSERT INTO subscriptions(plan_code, starts_at, expires_at, payment_id, user_id)
       SELECT $1, start_at, start_at + ($2::int * INTERVAL '1 day'), $3, $4
       FROM (
         SELECT GREATEST(NOW(), COALESCE(MAX(s.expires_at), NOW())) AS start_at
         FROM subscriptions s WHERE s.user_id = $4
       ) active_period
       ON CONFLICT (payment_id) DO NOTHING
       RETURNING id`,
      [payment.plan_code, Number(plan.days), payment.id, Number(userId)]
    );
    await client.query("COMMIT");
    console.info("Robokassa entitlement reconciled", JSON.stringify({
      invoicePresent: true,
      paymentWasAlreadyPaid: payment.status === "paid",
      subscriptionCreated: ensured.rowCount === 1
    }));
    return { ok: true };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Robokassa payment settlement failed:", error.message);
    return { ok: false, status: 500, code: "PROCESSING_ERROR" };
  } finally {
    client.release();
  }
}

function validRobokassaFields(userId, invoiceId, amount) {
  return /^\d+$/.test(userId) && /^\d+$/.test(invoiceId) &&
    /^\d+(?:\.\d{1,6})?$/.test(amount);
}
function signedNotificationValid(params, secret) {
  const tail = sortedShp(params);
  const expected = digest([params.OutSum, params.InvId, secret, ...tail].join(":"));
  return Boolean(params.SignatureValue) && safeEqual(expected, params.SignatureValue);
}

async function handleResult(req, res) {
  if (!configReady()) return res.status(503).send("SERVICE_UNAVAILABLE");
  const params = { ...req.query, ...req.body };
  const invoiceId = String(params.InvId || "");
  const amount = String(params.OutSum || "");
  const signature = String(params.SignatureValue || "");
  const userId = String(params.Shp_user || "");
  console.info("Robokassa result received", JSON.stringify({
    method: req.method,
    invoicePresent: Boolean(invoiceId),
    userFieldPresent: Boolean(userId),
    signaturePresent: Boolean(signature)
  }));
  const fieldsValid = validRobokassaFields(userId, invoiceId, amount);
  const signatureValid = fieldsValid && signedNotificationValid(params, PASSWORD_2);
  if (!fieldsValid || !signatureValid) {
    console.warn("Robokassa result rejected", JSON.stringify({
      reason: !fieldsValid ? "invalid_fields" : "signature_mismatch",
      invoicePresent: Boolean(invoiceId),
      userFieldPresent: Boolean(userId),
      amountFormatValid: /^\d+(?:\.\d{1,6})?$/.test(amount),
      signaturePresent: Boolean(signature),
      signatureLength: signature.length,
      hashAlgorithm: HASH_ALGORITHM
    }));
    return res.status(400).send("BAD_SIGNATURE");
  }
  const settled = await settleConfirmedPayment(invoiceId, userId, amount);
  if (!settled.ok) return res.status(settled.status).send(settled.code);
  return res.type("text/plain").send(`OK${invoiceId}`);
}

async function handleSuccess(req, res) {
  const params = { ...req.query, ...req.body };
  const invoiceId = String(params.InvId || "");
  const amount = String(params.OutSum || "");
  const userId = String(params.Shp_user || "");
  const signature = String(params.SignatureValue || "");
  const fieldsValid = validRobokassaFields(userId, invoiceId, amount);
  const signatureValid = fieldsValid && signedNotificationValid(params, PASSWORD_1);
  if (!signatureValid) {
    console.warn("Robokassa success redirect not used for activation", JSON.stringify({
      reason: !fieldsValid ? "invalid_fields" : "signature_mismatch",
      invoicePresent: Boolean(invoiceId),
      userFieldPresent: Boolean(userId),
      signaturePresent: Boolean(signature)
    }));
    return res.redirect(`${SITE_URL}/?payment=verification_failed`);
  }
  const settled = await settleConfirmedPayment(invoiceId, userId, amount);
  if (!settled.ok) {
    console.warn("Robokassa success redirect settlement failed:", settled.code);
    return res.redirect(`${SITE_URL}/?payment=verification_failed`);
  }
  return res.redirect(`${SITE_URL}/?payment=return`);
}

app.post("/api/robokassa/result", handleResult);
app.get("/api/robokassa/result", handleResult);
app.get("/payment/success", handleSuccess);
app.post("/payment/success", handleSuccess);
app.get("/payment/fail", (_req, res) => res.redirect(`${SITE_URL}/?payment=failed`));

app.get("/api/subscription/status", rateLimit({ max: 60 }), requireUser, async (req, res) => {
  res.setHeader("Cache-Control", "no-store, private");
  try {
    const plan = await accountPlan(req.user.id);
    res.json({ subscription: plan.plan === "free" ? null : { plan_code: plan.plan, expires_at: plan.expiresAt }, ...plan });
  } catch (error) {
    console.error("Subscription lookup failed:", error.message);
    res.status(500).json({ error: "Не удалось получить статус подписки." });
  }
});

registerTesterRoutes({ app, pool, requireUser, normalizePhone, ownerPhone: OWNER_PHONE, rateLimit, sameOrigin });

async function verifyDbRoundTrip() {
  const client=await pool.connect();
  const marker=crypto.randomUUID();
  try {
    await client.query("BEGIN");
    const created=await client.query("INSERT INTO users(email,password_salt,password_hash) VALUES($1,$2,$3) RETURNING id",["health-"+marker+"@invalid.local","health-check","health-check"]);
    const userId=created.rows[0].id;
    const token=crypto.randomBytes(32).toString("base64url");
    await client.query("INSERT INTO user_sessions(token_hash,user_id,expires_at) VALUES($1,$2,NOW()+INTERVAL '1 minute')",[hashToken(token),userId]);
    await client.query("INSERT INTO user_products(user_id,data) VALUES($1,$2::jsonb)",[userId,JSON.stringify({id:marker,name:"health-check"})]);
    await client.query("INSERT INTO user_history(user_id,data) VALUES($1,$2::jsonb)",[userId,JSON.stringify({id:marker,profit:1})]);
    const result=await client.query("SELECT u.email,s.token_hash,p.data AS product,h.data AS history FROM users u JOIN user_sessions s ON s.user_id=u.id JOIN user_products p ON p.user_id=u.id JOIN user_history h ON h.user_id=u.id WHERE u.id=$1",[userId]);
    if(result.rowCount!==1 || result.rows[0].product.id!==marker || result.rows[0].history.id!==marker || result.rows[0].token_hash!==hashToken(token)) throw new Error("PostgreSQL read/write round-trip returned unexpected data");
    await client.query("ROLLBACK");
  } catch(error) { await client.query("ROLLBACK").catch(()=>{}); throw error; }
  finally { client.release(); }
}
async function startServer() {
  try {
    // Do not open the HTTP port until every required database table exists and the DB round-trip check passes.
    await initDb();
    await verifyDbRoundTrip();
    console.log("PostgreSQL read/write smoke test passed (transaction rolled back)");
    app.listen(PORT, () => {
      console.log(`Где прибыль МП API 1.0.0 listening on ${PORT}`);
      console.log("Payment configuration:", JSON.stringify({
        databaseConfigured: Boolean(pool),
        authMode: "phone-password-recovery-codes",
        merchantConfigured: Boolean(MERCHANT_LOGIN),
        passwordsConfigured: Boolean(PASSWORD_1 && PASSWORD_2),
        backupExportConfigured: String(process.env.BACKUP_EXPORT_TOKEN || "").length >= 48,
        plansConfigured: Object.keys(plans).length > 0,
        planCodes: Object.keys(plans),
        testMode: TEST_MODE,
        hashAlgorithm: HASH_ALGORITHM
      }));
    });
  } catch (error) {
    console.error("Database initialization failed:", error.message);
    process.exit(1);
  }
}
startServer();
