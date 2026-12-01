import crypto from "node:crypto";

const hashCode = (value) => crypto.createHash("sha256")
  .update(String(value || "").toUpperCase().replace(/[^A-Z0-9]/g, ""), "utf8")
  .digest("hex");

const makeCode = () => {
  const part = crypto.randomBytes(7).toString("base64url").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10);
  return "GPM-TEST-" + part;
};

export function registerTesterRoutes({ app, pool, requireUser, normalizePhone, ownerPhone, rateLimit, sameOrigin }) {
  const ownerOnly = (req, res, next) => {
    if (!ownerPhone || normalizePhone(req.user?.phone) !== ownerPhone) {
      return res.status(403).json({ error: "Недостаточно прав." });
    }
    next();
  };

  app.post("/api/testers/activate", rateLimit({ max: 5, windowMs: 60000 }), requireUser, sameOrigin, async (req, res) => {
    const code = String(req.body?.code || "").trim();
    if (code.length < 6 || code.length > 40) return res.status(400).json({ error: "Проверь пригласительный код." });
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const campaign = await client.query("SELECT * FROM tester_campaigns WHERE id=1 FOR UPDATE");
      if (!campaign.rowCount || !campaign.rows[0].active || !campaign.rows[0].code_hash ||
          campaign.rows[0].code_hash !== hashCode(code)) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: "Код недействителен или набор тестировщиков закрыт." });
      }
      const existing = await client.query("SELECT id,expires_at,revoked_at FROM tester_access WHERE user_id=$1 AND campaign_id=1 FOR UPDATE", [req.user.id]);
      if (existing.rowCount) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "Этот аккаунт уже использовал приглашение. Повторная активация невозможна." });
      }
      const used = await client.query("SELECT COUNT(*)::int AS count FROM tester_access WHERE campaign_id=1");
      if (used.rows[0].count >= campaign.rows[0].max_uses) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "Все места для тестирования уже заняты." });
      }
      const grant = await client.query(
        "INSERT INTO tester_access(user_id,campaign_id,activated_at,expires_at) VALUES($1,1,NOW(),NOW()+($2::int * INTERVAL '1 day')) RETURNING activated_at,expires_at",
        [req.user.id, campaign.rows[0].duration_days]
      );
      await client.query("COMMIT");
      res.setHeader("Cache-Control", "no-store, private");
      return res.status(201).json({ ok: true, plan: "pro", tester: true, activatedAt: grant.rows[0].activated_at, expiresAt: grant.rows[0].expires_at });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      console.error("Tester activation failed:", error.message);
      return res.status(500).json({ error: "Не удалось активировать тестовый доступ." });
    } finally { client.release(); }
  });

  app.get("/api/admin/testers", rateLimit({ max: 20, windowMs: 60000 }), requireUser, ownerOnly, async (_req, res) => {
    try {
      const [campaign, testers] = await Promise.all([
        pool.query("SELECT active,max_uses,duration_days,created_at,updated_at FROM tester_campaigns WHERE id=1"),
        pool.query(`
          SELECT ta.user_id::text AS user_id,u.phone,ta.activated_at,ta.expires_at,ta.revoked_at,
            (SELECT MAX(s.created_at) FROM user_sessions s WHERE s.user_id=u.id) AS last_login
          FROM tester_access ta JOIN users u ON u.id=ta.user_id
          WHERE ta.campaign_id=1 ORDER BY ta.activated_at DESC
        `)
      ]);
      const row = campaign.rows[0] || null;
      const used = testers.rowCount;
      const now = Date.now();
      const active = testers.rows.filter(x => !x.revoked_at && new Date(x.expires_at).getTime() > now).length;
      res.setHeader("Cache-Control", "no-store, private");
      return res.json({
        campaign: row ? { active: row.active, maxUses: row.max_uses, durationDays: row.duration_days, used, remaining: Math.max(0, row.max_uses - used), createdAt: row.created_at, updatedAt: row.updated_at } : null,
        stats: { total: used, active, expired: testers.rows.filter(x => !x.revoked_at && new Date(x.expires_at).getTime() <= now).length, revoked: testers.rows.filter(x => Boolean(x.revoked_at)).length },
        testers: testers.rows
      });
    } catch (error) {
      console.error("Tester dashboard failed:", error.message);
      return res.status(500).json({ error: "Не удалось загрузить список тестировщиков." });
    }
  });

  app.post("/api/admin/testers/campaign", rateLimit({ max: 5, windowMs: 60000 }), requireUser, ownerOnly, sameOrigin, async (req, res) => {
    const maxUses = Number(req.body?.maxUses ?? 30);
    const durationDays = Number(req.body?.durationDays ?? 14);
    const active = req.body?.active !== false;
    if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 500 || !Number.isInteger(durationDays) || durationDays < 1 || durationDays > 60) {
      return res.status(400).json({ error: "Лимит должен быть от 1 до 500, срок от 1 до 60 дней." });
    }
    const code = makeCode();
    try {
      await pool.query(`
        INSERT INTO tester_campaigns(id,code_hash,active,max_uses,duration_days,created_at,updated_at)
        VALUES(1,$1,$2,$3,$4,NOW(),NOW())
        ON CONFLICT(id) DO UPDATE SET code_hash=EXCLUDED.code_hash,active=EXCLUDED.active,
          max_uses=EXCLUDED.max_uses,duration_days=EXCLUDED.duration_days,updated_at=NOW()
      `, [hashCode(code), active, maxUses, durationDays]);
      return res.status(201).json({ ok: true, code, active, maxUses, durationDays, note: "Код показывается только сейчас. Скопируй и отправляй его лично тестировщикам." });
    } catch (error) {
      console.error("Tester campaign update failed:", error.message);
      return res.status(500).json({ error: "Не удалось создать приглашение." });
    }
  });

  app.patch("/api/admin/testers/campaign", rateLimit({ max: 10, windowMs: 60000 }), requireUser, ownerOnly, sameOrigin, async (req, res) => {
    const active = req.body?.active;
    if (typeof active !== "boolean") return res.status(400).json({ error: "Укажи active: true или false." });
    const result = await pool.query("UPDATE tester_campaigns SET active=$1,updated_at=NOW() WHERE id=1 RETURNING active", [active]);
    if (!result.rowCount) return res.status(404).json({ error: "Пригласительная кампания ещё не создана." });
    return res.json({ ok: true, active: result.rows[0].active });
  });

  app.patch("/api/admin/testers/:userId", rateLimit({ max: 20, windowMs: 60000 }), requireUser, ownerOnly, sameOrigin, async (req, res) => {
    const userId = String(req.params.userId || "");
    const action = req.body?.action;
    if (!/^\d+$/.test(userId) || !["revoke", "extend"].includes(action)) return res.status(400).json({ error: "Некорректное действие." });
    if (action === "revoke") {
      const result = await pool.query("UPDATE tester_access SET revoked_at=NOW() WHERE user_id=$1 AND campaign_id=1 AND revoked_at IS NULL RETURNING user_id", [userId]);
      if (!result.rowCount) return res.status(404).json({ error: "Активный тестовый доступ не найден." });
      return res.json({ ok: true, revoked: true });
    }
    const days = Number(req.body?.days ?? 7);
    if (!Number.isInteger(days) || days < 1 || days > 30) return res.status(400).json({ error: "Продление должно быть от 1 до 30 дней." });
    const result = await pool.query(
      "UPDATE tester_access SET expires_at=GREATEST(expires_at,NOW())+($2::int * INTERVAL '1 day'),revoked_at=NULL WHERE user_id=$1 AND campaign_id=1 RETURNING expires_at",
      [userId, days]
    );
    if (!result.rowCount) return res.status(404).json({ error: "Тестировщик не найден." });
    return res.json({ ok: true, expiresAt: result.rows[0].expires_at });
  });
}
