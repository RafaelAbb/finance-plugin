import { APP_HEAD, EXTRA_CSS, FORM_CSS, PAGE_UX_CSS, PAGE_UX_JS, PAGE_UX_START, templateCss } from "./dashboard-page.js";
// Key management page for keys with the admin scope. Holds no data itself; it calls /api/admin/keys.

export const KEYS_HTML = `<!doctype html>
<html lang="he" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<meta name="theme-color" content="#0b0f1a">
<title>מפתחות · הכסף שלנו</title>
${APP_HEAD}
<style>${templateCss()}
${EXTRA_CSS}
${FORM_CSS}
${PAGE_UX_CSS}
</style>
</head>
<body>
<main class="narrow">
  <header>
    <h1>מפתחות גישה</h1>
    <a class="back" href="/">→ חזרה לדאשבורד</a>
  </header>
  <p class="intro">מפתח לכל אדם או סוכן, עם ההרשאות שהוא צריך בלבד. המפתח מוצג פעם אחת כשנוצר, והשרת שומר רק טביעה שלו.</p>
  <section class="panel">
    <label class="f" for="key">המפתח שלך (עם הרשאת ניהול)</label>
    <input id="key" type="password" autocomplete="off" placeholder="fin_...">
    <div class="check"><input id="remember" type="checkbox"><label for="remember">לזכור את המפתח בדפדפן הזה</label></div>
    <button class="btn" id="load" type="button">הצגת המפתחות</button>
    <div style="margin-top:12px"><button id="clear" type="button" class="ghost">ניקוי המפתח השמור</button></div>
    <div id="msg" class="meta" style="margin-top:10px"></div>
  </section>
  <div id="main" hidden>
    <section class="panel" style="--glow: rgba(52,211,153,.22)">
      <h2>מפתח חדש</h2>
      <label class="f" for="name">שם (למשל שם הסוכן, או של מי שמשתמש בו)</label>
      <input id="name" type="text" maxlength="40">
      <label class="f">הרשאות</label>
      <div id="scopes"></div>
      <label class="f" for="exp">תוקף</label>
      <select id="exp">
        <option value="90">90 יום</option>
        <option value="365" selected>שנה</option>
        <option value="">בלי תפוגה</option>
      </select>
      <button class="btn" id="create" type="button">יצירה</button>
      <div id="newkey"></div>
    </section>
    <section class="panel" style="--glow: rgba(167,139,250,.24)">
      <h2>מפתחות קיימים</h2>
      <ul class="items" id="list"></ul>
    </section>
  </div>
</main>
<script src="/keys.js"></script>
</body>
</html>`;

export const KEYS_JS = `${PAGE_UX_JS}
${PAGE_UX_START}
(() => {
  const $ = (id) => document.getElementById(id);
  const saved = localStorage.getItem("finance_key");
  if (saved) { $("key").value = saved; $("remember").checked = true; }
  const LABELS = { read: "קריאה", import: "העלאת קבצים", reports: "כתיבת דוחות", categorize: "שינוי קטגוריות", investments: "רישום השקעות", admin: "ניהול מפתחות" };
  const day = (iso) => iso ? new Date(iso).toLocaleDateString("he-IL") : "";
  const when = (iso) => iso ? new Date(iso).toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short" }) : "לא נעשה שימוש";
  const msg = (text, bad) => { $("msg").textContent = text; $("msg").className = bad ? "err" : ""; };
  async function api(method, path, body) {
    const res = await fetch(path, {
      method,
      headers: Object.assign({ authorization: "Bearer " + $("key").value.trim() }, body ? { "content-type": "application/json" } : {}),
      body: body ? JSON.stringify(body) : undefined,
    });
    const r = await res.json().catch(() => ({}));
    if (res.status === 401) throw new Error("המפתח לא מוכר, פג או בוטל");
    if (res.status === 403) {
      const me = await fetch("/api/whoami", { headers: { authorization: "Bearer " + $("key").value.trim() } }).then((r) => r.json()).catch(() => ({}));
      throw new Error("המפתח שבשדה הוא של " + (me.name || "מפתח אחר") + ", ואין לו הרשאת ניהול. צריך להדביק את המפתח האישי שלך, שיש לו הרשאת ניהול.");
    }
    if (res.status === 429) throw new Error("יותר מדי ניסיונות. אפשר לנסות שוב בעוד כמה דקות");
    if (!res.ok) throw new Error(r.error || String(res.status));
    return r;
  }
  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; }
  function chips(scopes) {
    const span = document.createElement("span");
    for (const s of scopes) { const c = document.createElement("span"); c.className = "tag"; c.textContent = LABELS[s] || s; span.append(c); }
    return span;
  }
  async function load() {
    if ($("remember").checked) localStorage.setItem("finance_key", $("key").value.trim()); else localStorage.removeItem("finance_key");
    try {
      const r = await api("GET", "/api/admin/keys");
      const me = await api("GET", "/api/whoami");
      msg("מחובר בתור " + me.name);
      $("main").hidden = false;
      const box = $("scopes");
      if (!box.childElementCount) {
        for (const s of r.scopes) {
          const row = document.createElement("div"); row.className = "check";
          const cb = document.createElement("input"); cb.type = "checkbox"; cb.value = s.scope; cb.id = "sc-" + s.scope; cb.checked = s.scope === "read";
          const lb = document.createElement("label"); lb.htmlFor = cb.id; lb.textContent = (LABELS[s.scope] || s.scope) + " · " + s.description;
          row.append(cb, lb); box.append(row);
        }
      }
      const list = $("list"); list.textContent = "";
      for (const k of r.keys) {
        const li = document.createElement("li");
        const off = !!k.revokedAt || (k.expiresAt && Date.parse(k.expiresAt) <= Date.now());
        if (off) li.className = "off";
        const head = document.createElement("div");
        const b = document.createElement("strong"); b.textContent = k.name; head.append(b);
        if (k.prefix) { const p = document.createElement("span"); p.className = "meta"; p.textContent = "  " + k.prefix + "…"; head.append(p); }
        li.append(head, chips(k.scopes));
        const meta = document.createElement("div"); meta.className = "meta";
        meta.textContent = [
          k.source === "variable" ? "ממשתנה סביבה" : (k.createdBy ? "נוצר על ידי " + k.createdBy : "נוצר בשרת"),
          "נוצר " + day(k.createdAt),
          k.expiresAt ? "תוקף עד " + day(k.expiresAt) : "בלי תפוגה",
          "שימוש אחרון: " + when(k.lastUsedAt),
          k.revokedAt ? "בוטל " + day(k.revokedAt) : "",
        ].filter(Boolean).join(" · ");
        li.append(meta);
        if (!k.revokedAt) {
          const btn = document.createElement("button"); btn.className = "danger"; btn.type = "button"; btn.textContent = "ביטול";
          btn.style.marginTop = "8px";
          btn.addEventListener("click", async () => {
            if (!(await UX.ask("לבטל את המפתח " + k.name + "? מי שמשתמש בו יאבד גישה מיד.", "ביטול המפתח", true))) return;
            try { await api("DELETE", "/api/admin/keys/" + encodeURIComponent(k.name)); load(); } catch (e) { msg("לא בוטל: " + e.message, true); }
          });
          li.append(btn);
        }
        list.append(li);
      }
    } catch (e) { $("main").hidden = true; msg(e.message, true); }
  }
  $("load").addEventListener("click", load);
  $("clear").addEventListener("click", () => { localStorage.removeItem("finance_key"); $("key").value = ""; $("remember").checked = false; $("main").hidden = true; msg("המפתח השמור נמחק מהדפדפן. אפשר להדביק מפתח אחר."); });
  $("create").addEventListener("click", async () => {
    const scopes = [...document.querySelectorAll("#scopes input:checked")].map((c) => c.value);
    const exp = $("exp").value;
    const out = $("newkey"); out.textContent = "";
    try {
      const r = await api("POST", "/api/admin/keys", { name: $("name").value.trim(), scopes, expiresInDays: exp ? Number(exp) : null });
      const box = document.createElement("div"); box.className = "once";
      const t = document.createElement("div"); t.textContent = "המפתח של " + r.name + ". הוא מוצג רק עכשיו, אז כדאי להעתיק אותו מיד:";
      const code = document.createElement("code"); code.textContent = r.key;
      const copy = document.createElement("button"); copy.type = "button"; copy.className = "ghost"; copy.textContent = "העתקה";
      copy.style.marginTop = "8px";
      copy.addEventListener("click", () => navigator.clipboard.writeText(r.key).then(() => { copy.textContent = "הועתק"; }));
      box.append(t, code, document.createElement("br"), copy);
      out.append(box);
      $("name").value = "";
      load();
    } catch (e) { const d = document.createElement("div"); d.className = "err"; d.textContent = "לא נוצר: " + e.message; out.append(d); }
  });
  if (saved) load();
})();`;
