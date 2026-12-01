(() => {
  const api = location.hostname === "gde-pribyl-mp.onrender.com" ? "https://gde-pribyl-mp-api.onrender.com" : "";
  const token = () => localStorage.getItem("gpm_auth_token") || "";
  const request = async (path, options = {}) => {
    const response = await fetch(api + path, {
      ...options,
      credentials: "include",
      cache: "no-store",
      headers: { ...(options.body ? { "Content-Type": "application/json" } : {}), ...(token() ? { Authorization: "Bearer " + token() } : {}), ...(options.headers || {}) }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Ошибка запроса.");
    return data;
  };
  const el = (tag, attrs = {}, text = "") => {
    const node = document.createElement(tag);
    Object.entries(attrs).forEach(([key, value]) => { if (key === "className") node.className = value; else node.setAttribute(key, value); });
    if (text) node.textContent = text;
    return node;
  };
  const date = value => value ? new Date(value).toLocaleString("ru-RU") : "—";
  const styles = el("style");
  styles.textContent = `
    .testerBox{margin:14px 0;padding:16px;border:1px solid #dce8e1;border-radius:12px;background:#f7fbf8}
    .testerBox h3{margin:0 0 8px;font-size:16px}.testerBox p{font-size:13px;color:#667789;margin:6px 0 12px}
    .testerControls{display:flex;gap:8px;flex-wrap:wrap;align-items:center}.testerControls input{max-width:180px}
    .testerCode{font-size:18px;font-weight:800;letter-spacing:.08em;padding:12px;background:#fff;border:1px dashed #168653;border-radius:9px;overflow-wrap:anywhere}
    .testerTableWrap{overflow-x:auto;margin-top:12px}.testerTable{width:100%;border-collapse:collapse;font-size:12px;min-width:620px}
    .testerTable th,.testerTable td{padding:9px 7px;text-align:left;border-bottom:1px solid #e1e8ed}
    .testerTable button{padding:7px 9px;font-size:12px;margin:2px}.testerMuted{color:#667789;font-size:12px}
  `;
  document.head.append(styles);

  async function init() {
    // DOMContentLoaded and the delayed-login retry can fire together.
    // Allow only one request/initializer and never insert a second panel.
    if (!token() || window.__gpmTesterInitRunning || document.getElementById("testerActivation")) return;
    window.__gpmTesterInitRunning = true;
    let me;
    try { me = await request("/api/auth/me"); }
    catch { window.__gpmTesterInitRunning = false; return; }
    const account = document.getElementById("accountPanel");
    if (!account) { window.__gpmTesterInitRunning = false; return; }

    const activation = el("section", { className: "panel testerBox", id: "testerActivation" });
    activation.append(el("h3", {}, "Доступ для тестировщиков"));
    if (me.tester) {
      activation.append(el("p", {}, "Тестовый доступ Pro активен до " + date(me.expiresAt) + ". После окончания аккаунт автоматически перейдёт на Free."));
    } else if (me.plan === "pro" || me.plan === "business") {
      activation.append(el("p", {}, "На аккаунте уже действует платный тариф. Тестовое приглашение не требуется."));
    } else {
      activation.append(el("p", {}, "Если ты получил пригласительный код лично от команды «Где прибыль МП», введи его здесь. Один код можно активировать один раз на аккаунт."));
      const controls = el("div", { className: "testerControls" });
      const input = el("input", { type: "text", maxlength: "40", placeholder: "Код приглашения", autocomplete: "off", "aria-label": "Код приглашения" });
      const button = el("button", { type: "button" }, "Активировать Pro на 14 дней");
      const status = el("span", { className: "testerMuted", role: "status" });
      button.addEventListener("click", async () => {
        button.disabled = true; status.textContent = "Проверяем код…";
        try {
          const result = await request("/api/testers/activate", { method: "POST", body: JSON.stringify({ code: input.value.trim() }) });
          status.textContent = "Готово. Pro активен до " + date(result.expiresAt) + ".";
          setTimeout(() => location.reload(), 900);
        } catch (error) { status.textContent = error.message; }
        finally { button.disabled = false; }
      });
      controls.append(input, button); activation.append(controls, status);
    }
    account.insertAdjacentElement("afterend", activation);
    window.__gpmTesterInitRunning = false;

    if (!me.user?.isOwner) return;
    const owner = document.getElementById("ownerPanel");
    if (!owner) return;
    const panel = el("div", { className: "testerBox", id: "testerAdmin" });
    panel.append(el("h3", {}, "Управление тестировщиками"));
    panel.append(el("p", {}, "Создавай единый пригласительный код, отслеживай активации, продлевай или отключай доступ отдельным пользователям. Сам код хранится только в виде хеша и показывается один раз при создании."));
    const controls = el("div", { className: "testerControls" });
    const limit = el("input", { type: "number", min: "1", max: "500", value: "30", "aria-label": "Лимит активаций" });
    const duration = el("input", { type: "number", min: "1", max: "60", value: "14", "aria-label": "Длительность теста в днях" });
    const create = el("button", { type: "button" }, "Создать / заменить код");
    const toggle = el("button", { type: "button", className: "secondary" }, "Закрыть набор");
    controls.append(el("span", {}, "Лимит"), limit, el("span", {}, "Дней"), duration, create, toggle);
    panel.append(controls);
    const codeOutput = el("div", { className: "testerCode", hidden: "" });
    const copy = el("button", { type: "button", className: "secondary" }, "Скопировать код");
    copy.hidden = true;
    const status = el("p", { className: "testerMuted", role: "status" });
    const stats = el("div", { className: "ownerGrid" });
    const tableWrap = el("div", { className: "testerTableWrap" });
    panel.append(codeOutput, copy, status, stats, tableWrap);
    owner.append(panel);

    let campaignActive = false;
    async function refresh() {
      const data = await request("/api/admin/testers");
      campaignActive = Boolean(data.campaign?.active);
      toggle.textContent = campaignActive ? "Закрыть набор" : "Открыть набор";
      toggle.disabled = !data.campaign;
      stats.replaceChildren();
      [["Всего приглашено", data.stats.total], ["Активных", data.stats.active], ["Истекли", data.stats.expired], ["Отключены", data.stats.revoked], ["Свободных мест", data.campaign?.remaining ?? "—"], ["Лимит", data.campaign?.maxUses ?? "—"]].forEach(([label, value]) => {
        const metric = el("div", { className: "ownerMetric" }); metric.append(el("span", {}, label), el("strong", {}, String(value))); stats.append(metric);
      });
      tableWrap.replaceChildren();
      if (!data.testers.length) { tableWrap.append(el("p", { className: "testerMuted" }, "Пока никто не активировал приглашение.")); return; }
      const table = el("table", { className: "testerTable" });
      const head = el("tr"); ["Телефон","Активирован","Доступ до","Последний вход","Статус","Действия"].forEach(x => head.append(el("th", {}, x)));
      const thead = el("thead"); thead.append(head); table.append(thead);
      const body = el("tbody");
      data.testers.forEach(user => {
        const row = el("tr");
        const active = !user.revoked_at && new Date(user.expires_at).getTime() > Date.now();
        [user.phone || ("ID " + user.user_id), date(user.activated_at), date(user.expires_at), date(user.last_login), user.revoked_at ? "Отключён" : active ? "Активен" : "Истёк"].forEach(x => row.append(el("td", {}, String(x))));
        const actions = el("td");
        const extend = el("button", { type: "button", className: "secondary" }, "+7 дней");
        extend.addEventListener("click", async () => { try { await request("/api/admin/testers/" + encodeURIComponent(user.user_id), { method: "PATCH", body: JSON.stringify({ action: "extend", days: 7 }) }); status.textContent = "Доступ продлён на 7 дней."; await refresh(); } catch (e) { status.textContent = e.message; } });
        const revoke = el("button", { type: "button", className: "secondary" }, "Отключить");
        revoke.disabled = Boolean(user.revoked_at);
        revoke.addEventListener("click", async () => { if (!confirm("Отключить тестовый доступ этому пользователю?")) return; try { await request("/api/admin/testers/" + encodeURIComponent(user.user_id), { method: "PATCH", body: JSON.stringify({ action: "revoke" }) }); status.textContent = "Доступ отключён."; await refresh(); } catch (e) { status.textContent = e.message; } });
        actions.append(extend, revoke); row.append(actions); body.append(row);
      });
      table.append(body); tableWrap.append(table);
    }
    create.addEventListener("click", async () => {
      create.disabled = true; status.textContent = "Создаём приглашение…";
      try {
        const data = await request("/api/admin/testers/campaign", { method: "POST", body: JSON.stringify({ maxUses: Number(limit.value), durationDays: Number(duration.value), active: true }) });
        codeOutput.hidden = false; codeOutput.textContent = data.code; copy.hidden = false;
        status.textContent = "Новый код создан. Предыдущий код больше не действует; уже активированные доступы сохранены.";
        await refresh();
      } catch (e) { status.textContent = e.message; }
      finally { create.disabled = false; }
    });
    copy.addEventListener("click", async () => { try { await navigator.clipboard.writeText(codeOutput.textContent); status.textContent = "Код скопирован. Отправляй его лично."; } catch { status.textContent = "Не удалось скопировать. Выдели код вручную."; } });
    toggle.addEventListener("click", async () => {
      toggle.disabled = true;
      try { await request("/api/admin/testers/campaign", { method: "PATCH", body: JSON.stringify({ active: !campaignActive }) }); status.textContent = campaignActive ? "Набор закрыт. Новые активации запрещены." : "Набор открыт."; await refresh(); }
      catch (e) { status.textContent = e.message; }
      finally { toggle.disabled = false; }
    });
    try { await refresh(); } catch (e) { status.textContent = e.message; }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, { once: true });
  else init();
  let attempts = 0;
  const authRetry = setInterval(() => {
    attempts += 1;
    if (document.getElementById("testerActivation") || attempts >= 120) { clearInterval(authRetry); return; }
    init();
  }, 1500);
})();