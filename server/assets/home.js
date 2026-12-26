// The site: a bottom menu with home in the middle (where the money went, the portfolio, fixed
// charges), the capital market on the right and spending on the left (months compared, items to
// check, every transaction in an editable table). A settings bubble holds people, keys and sign out.
// All figures come from the server; nothing here is made up.
"use strict";
const $ = (i) => document.getElementById(i);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const svg = (n) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${CAT_ICONS[n] || CAT_ICONS.tag || ""}</svg>`;
// Ledger amounts are agorot; portfolio amounts are shekels.
const nis = (a) => "₪" + Math.abs(Math.round(a / 100)).toLocaleString("en-US");
const nisS = (s) => "₪" + Math.abs(Math.round(s)).toLocaleString("en-US");
const sg = (v, f = nis) => v == null ? "<bdi>אין</bdi>" : `<bdi dir="ltr" class="${v < 0 ? "down" : "up"}">${v < 0 ? "−" : "+"}${f(v)}</bdi>`;
const pcS = (p) => p == null ? "" : `${p < 0 ? "−" : "+"}${Math.abs(p).toFixed(2)}%`;
const share = (a, t) => { if (!t) return "0%"; const p = (a / t) * 100; return p > 0 && p < 1 ? "<1%" : Math.round(p) + "%"; };
const MONTHS = ["ינואר", "פברואר", "מרץ", "אפריל", "מאי", "יוני", "יולי", "אוגוסט", "ספטמבר", "אוקטובר", "נובמבר", "דצמבר"];
const SHORT = ["ינו׳", "פבר׳", "מרץ", "אפר׳", "מאי", "יוני", "יולי", "אוג׳", "ספט׳", "אוק׳", "נוב׳", "דצמ׳"];
const mName = (m) => MONTHS[Number(m.slice(5, 7)) - 1];
const dm = (d) => `${Number(d.slice(8, 10))}.${Number(d.slice(5, 7))}`;
const dmy = (d) => `${dm(d)}.${d.slice(0, 4)}`;
const prevOf = (m) => { const y = +m.slice(0, 4), n = +m.slice(5, 7); return n === 1 ? `${y - 1}-12` : `${y}-${String(n - 1).padStart(2, "0")}`; };
const nextOf = (m) => { const y = +m.slice(0, 4), n = +m.slice(5, 7); return n === 12 ? `${y + 1}-01` : `${y}-${String(n + 1).padStart(2, "0")}`; };
const daysAgo = (n) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

// ---------- sign-in and data ----------
// People sign in with an email and a password (the browser keeps the session). A personal key saved
// here by an older version still works once, to make the account.
const stored = () => localStorage.getItem("finance_key") || sessionStorage.getItem("finance_key") || "";
const forgetKey = () => { localStorage.removeItem("finance_key"); sessionStorage.removeItem("finance_key"); KEY = ""; };
let KEY = "";
// The demo: the same site over invented data, read from /demo/api. Edits stay in this page only.
const DEMO = location.pathname === "/demo";
const DEMO_EDITS = new Map(), DEMO_PAYEE = new Map();
function demoWrite(path, b) {
  if (path === "/api/rows/edit") {
    const e = { ...(DEMO_EDITS.get(b.key) || {}) };
    for (const f of ["payee", "category", "date", "notes"]) if (b[f] !== undefined) e[f] = b[f];
    if (b.amount !== undefined) e.amount = Math.round(b.amount * 100);
    DEMO_EDITS.set(b.key, e);
    return { demo: true };
  }
  if (path === "/api/rows/merchant-category") { DEMO_PAYEE.set(b.payee, b.category); return { demo: true }; }
  if (path === "/api/rows/revert") { DEMO_EDITS.delete(b.key); return { demo: true }; }
  throw new Error("בדמו אי אפשר לשמור את זה");
}
function demoRows(r) {
  const looks = new Map((r.rows || []).map((x) => [x.category, x]));
  const look = (c) => { const x = looks.get(c); return x ? { group: x.group, groupName: x.groupName, color: x.color, icon: x.icon } : {}; };
  return { ...r, rows: (r.rows || []).map((x) => {
    let y = x;
    if (DEMO_PAYEE.has(x.payee)) y = { ...y, category: DEMO_PAYEE.get(x.payee), ...look(DEMO_PAYEE.get(x.payee)) };
    const e = DEMO_EDITS.get(x.key);
    if (e) y = { ...y, ...e, ...(e.category ? look(e.category) : {}), original: { payee: x.payee, category: x.category, amount: x.amount, date: x.date, notes: x.notes } };
    return y;
  }) };
}
async function call(path, opts = {}) {
  const method = (opts.method || "GET").toUpperCase();
  if (DEMO && method !== "GET") return demoWrite(path, opts.body ? JSON.parse(opts.body) : {});
  const headers = opts.body ? { "content-type": "application/json" } : {};
  if (KEY && !DEMO) headers.authorization = "Bearer " + KEY;
  const res = await fetch(DEMO ? "/demo" + path : path, { ...opts, headers, credentials: "same-origin" });
  const body = await res.json().catch(() => ({}));
  if (res.status === 401) throw Object.assign(new Error(KEY ? "המפתח לא מוכר, פג או בוטל" : "צריך להיכנס"), { auth: true });
  if (res.status === 403) throw Object.assign(new Error(body.error || "אין הרשאה לזה"), { forbidden: true });
  if (res.status === 429) throw new Error("יותר מדי ניסיונות. אפשר לנסות שוב בעוד כמה דקות");
  if (!res.ok) throw new Error(he(body.error) || "שגיאה " + res.status);
  return DEMO && path.startsWith("/api/rows") ? demoRows(body) : body;
}
const post = (path, body) => call(path, { method: "POST", body: JSON.stringify(body) });
// The accounts' own routes answer in their own shape; errors come back as a plain message.
async function auth(path, body, key) {
  const res = await fetch(path, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json", ...(key ? { authorization: "Bearer " + key } : {}) }, body: JSON.stringify(body || {}) });
  const j = await res.json().catch(() => ({}));
  if (res.status === 429) throw new Error("יותר מדי ניסיונות. אפשר לנסות שוב בעוד כמה דקות");
  if (!res.ok) throw Object.assign(new Error(he(j.error || j.message) || "שגיאה " + res.status), { status: res.status });
  return j;
}
function showLogin(message) {
  $("app").classList.add("hide"); $("login").classList.remove("hide");
  $("err").textContent = message || "";
  fetch("/api/site").then((r) => r.json()).then((x) => {
    $("demoBox").classList.toggle("hide", !x.demo);
    // Nobody has an account yet: open on making the first one, with nothing to sign in to.
    for (const id of ["lf", "first", "forgot"]) $(id).classList.toggle("hide", !!x.fresh);
    $("freshNote").classList.toggle("hide", !x.fresh);
    if (x.fresh) $("claim").classList.remove("hide");
  }).catch(() => {});
  setTimeout(() => $("em").focus(), 50);
}
// Sign in with email and password.
$("lf").addEventListener("submit", async (e) => {
  e.preventDefault();
  const email = $("em").value.trim(), password = $("pw").value;
  if (!email || !password) return ($("err").textContent = "צריך מייל וסיסמה");
  $("go").disabled = true;
  try { await auth("/api/auth/sign-in/email", { email, password }); $("pw").value = ""; forgetKey(); start(""); }
  catch (er) { $("err").textContent = er.status === 401 ? "המייל או הסיסמה לא נכונים" : er.message; }
  finally { $("go").disabled = false; }
});
// First time: a personal key (or the server's first setup code) makes the person's account, once.
$("first").addEventListener("click", () => { $("claim").classList.toggle("hide"); if (!$("claim").classList.contains("hide")) $("key").focus(); });
async function claim(key, email, password, errEl) {
  errEl.textContent = "";
  if (!key) return (errEl.textContent = "חסר קוד הקמה או מפתח");
  if (!email) return (errEl.textContent = "חסר מייל");
  if (password.length < 10) return (errEl.textContent = "הסיסמה צריכה לפחות 10 תווים");
  try { await auth("/api/account/claim", { email, password }, key); forgetKey(); shut(); start(""); }
  catch (er) { errEl.textContent = er.status === 401 ? "הקוד לא מוכר בשרת הזה. כדאי להעתיק אותו שוב, בלי רווחים" : er.message; }
}
$("mk").addEventListener("click", () => claim($("key").value.trim(), $("cem").value.trim(), $("cpw").value, $("cerr")));
$("demoGo").addEventListener("click", () => { location.href = "/demo"; });

const S = { oddOpen: false, tab: "home", month: "", sel: [], seg: "sum", acc: "", g: "", q: "", sort: "date", rng: 1, off: new Set(), pfErr: "" };
const TR = new Map(); // month → tracking
let PF = null, MON = null, ME = null, CATS = null, ROWS = null, ADMIN = null, current = "";
const can = (s) => !!ME && ME.scopes.includes(s);

async function tracking(m) {
  if (!TR.has(m || "")) {
    const d = await call("/api/tracking" + (m ? "?month=" + m : ""));
    TR.set(d.month, d);
    if (!m) { TR.set("", d); current = d.month; }
  }
  return TR.get(m || "");
}
const T = () => TR.get(S.month);
async function loadPortfolio(force) {
  if (PF && !force) return PF;
  try { PF = await call("/api/portfolio?range=1y"); S.pfErr = ""; }
  catch (e) { S.pfErr = e.message; PF = null; }
  return PF;
}
async function loadMonths(force) { if (!MON || force) MON = await call("/api/months?months=6"); return MON; }
async function loadRows(more) {
  const p = new URLSearchParams({ month: S.month, sort: S.sort, dir: "desc", limit: "200", offset: more && ROWS ? String(ROWS.rows.length) : "0" });
  if (S.acc) p.set("account", S.acc);
  if (S.g) p.set("group", S.g);
  if (S.q) p.set("q", S.q);
  const r = await call("/api/rows?" + p);
  ROWS = more && ROWS ? { ...r, rows: ROWS.rows.concat(r.rows) } : r;
  return ROWS;
}
async function start(key) {
  KEY = key;
  $("login").classList.add("hide"); $("app").classList.remove("hide");
  $("v").innerHTML = `<p class="empty">טוען…</p>`;
  try {
    const [me, t] = await Promise.all([call("/api/whoami"), tracking("")]);
    ME = me; S.month = t.month;
    draw(true);
    initGlass();
    if (me.needsAccount && KEY) accountSheet();
    loadPortfolio().then(() => { if (S.tab === "home") refreshCard("pfc", pfCard); else if (S.tab === "market") draw(); });
  } catch (e) {
    if (DEMO) $("v").innerHTML = `<p class="empty">הדמו לא זמין כרגע. <a href="/">לדף הכניסה</a></p>`;
    else if (e.auth || e.forbidden) { forgetKey(); showLogin(key ? e.message : ""); }
    else $("v").innerHTML = `<p class="empty">לא הצלחתי לטעון את הנתונים: ${esc(e.message)}</p>`;
  }
}
// Signed in with an older version's saved key: make the account now (the key opens it once).
function accountSheet() {
  show("כניסה עם מייל וסיסמה", `<p>מעכשיו כל אחד נכנס לאתר עם מייל וסיסמה משלו. המפתח השמור במכשיר הזה פותח את החשבון שלך פעם אחת, עם אותם נתונים ואותן הרשאות.</p>
    <label>מייל<input id="aem" type="email" autocomplete="username" dir="ltr"></label><label>סיסמה חדשה (לפחות 10 תווים)<input id="apw" type="password" autocomplete="new-password" dir="ltr"></label>
    <button class="go" id="amk">יצירת החשבון</button><p class="err" id="aerr" role="alert"></p><p class="note">סוכנים שמחוברים עם המפתח הזה ממשיכים לעבוד עד שתחליף להם מפתח משלהם בהגדרות.</p><button class="more" id="x2">אחר כך</button>`);
}

// ---------- shared pieces ----------
const topBar = (t) => `<div class="top"><h1>${t}</h1><button class="gear" id="gear" aria-label="הגדרות">${svg("settings-2")}</button></div>`;
const cmp = (diff, what) => Math.abs(diff) < 100 ? `כמו ${what}` : `${nis(diff)} ${diff > 0 ? "יותר" : "פחות"} ${what}`;
const monthDone = (t) => t.upTo === `${t.month}-${String(t.daysInMonth).padStart(2, "0")}`;
function partialLine(t) {
  if (!t.partial || !t.missing || !t.missing.length) return "";
  return `<p class="note">הסכום חלקי: חסרות קניות בכרטיס ${t.missing.map((m) => `מ־${dm(m.last)} (${esc(m.source)})`).join(" ו")}</p>`;
}
const fixedCount = (t) => t.fixed.items.filter((i) => i.charged).length;
function fixedCard(t) {
  const left = t.fixed.expected - t.fixed.charged;
  return `<button class="card" id="fx"><span class="hd"><h2>חיובים קבועים</h2>${svg("chevron-left")}</span><span class="big">${nis(t.fixed.charged)}</span><span class="mut" style="display:block">${fixedCount(t)} חיובים שחוזרים כל חודש${left > 100 ? `, ועוד ${nis(left)} צפויים החודש` : ""}</span></button>`;
}
function txRow(t) {
  const sub = `${t.date ? dm(t.date) : "צפוי"}${t.account ? ", " + esc(accName(t.account)) : ""}`;
  return `<button class="li" ${t.key ? `data-e="${esc(t.key)}"` : ""}><span class="nm">${esc(t.payee)}<small>${sub}</small></span><bdi>${nis(t.amount)}</bdi>${t.key && can("categorize") ? svg("pencil") : ""}</button>`;
}
const accName = (a) => String(a || "").replace(/^פירוט /, "");
// Money put into investments and changed to foreign currency: one quiet row, apart from spending.
function investCard(t) {
  const v = t.invested;
  if (!v || (!v.putIn && !v.cameBack && !v.lastMonth)) return "";
  const head = v.amount < 0 ? `חזר מהשקעות ${nis(-v.amount)}` : nis(v.amount);
  return `<button class="card quiet" id="inv"><span class="hd"><h2>הושקע החודש</h2>${svg("chevron-left")}</span><span class="mut" style="display:block">${head} · בחודש הקודם ${nis(v.lastMonth)}</span></button>`;
}
function investSheet() {
  const v = T().invested;
  const rows = (c) => c.transactions.map((x) => txRow({ ...x, amount: Math.abs(x.amount), payee: x.amount < 0 ? x.payee + " (חזר)" : x.payee })).join("");
  show("הושקע החודש", `<p class="note">המספר הוא נטו: מה שהועבר להשקעות ולמט״ח (${nis(v.putIn)}) פחות מה שחזר מהן (${nis(v.cameBack)}). הכסף הזה נשאר שלך, ולכן הוא לא נספר בהוצאות וגם מה שחוזר לא נספר כהכנסה.</p>` + (v.categories.length ? v.categories.map((c) => `<h3>${esc(c.name)} · ${nis(c.amount)}</h3>` + rows(c)).join("") : `<p class="note">אין החודש העברות להשקעות או המרות.</p>`));
}

// ---------- home ----------
function ring(t) {
  const gs = t.groups.filter((g) => g.amount > 0), T0 = t.total, L = 2 * Math.PI * 86, on = (g) => S.sel.includes(g);
  if (!gs.length) return `<p class="empty">אין הוצאות שוטפות ב${mName(t.month)}</p>`;
  let at = 0;
  const arcs = gs.map((g) => { const w = (g.amount / T0) * L, o = at; at += w; return `<circle data-g="${g.id}" cx="100" cy="100" r="86" stroke="${g.color}" stroke-width="${on(g.id) ? 24 : 19}" opacity="${S.sel.length && !on(g.id) ? 0.2 : 1}" stroke-dasharray="${Math.max(1, w - 2)} ${L}" stroke-dashoffset="${-o}"></circle>`; }).join("");
  const picked = gs.filter((g) => on(g.id)), v = picked.length ? picked.reduce((a, g) => a + g.amount, 0) : T0;
  const compare = t.lastMonthSameDays ? cmp(t.thisMonthToCompare - t.lastMonthSameDays, "מ" + mName(prevOf(t.month)) + (monthDone(t) ? "" : ", עד אותו יום")) : "";
  const mid = `<div class="mid"><span>${picked.length === 1 ? esc(picked[0].name) : picked.length ? picked.length + " קטגוריות" : "הוצאתם ב" + mName(t.month)}</span><strong>${nis(v)}</strong><span>${picked.length ? share(v, T0) + " מההוצאות" : compare}</span></div>`;
  const order = picked.length ? [...picked, ...gs.filter((g) => !on(g.id))] : gs;
  const bars = order.map((g) => `<button class="bar" data-g="${g.id}" aria-pressed="${on(g.id)}" style="--k:${g.color}"><span><span class="dot">${svg(g.icon)}</span><span class="nm">${esc(g.name)} <small>${share(g.amount, T0)}</small></span><span class="am">${nis(g.amount)}</span></span><span class="track"><i style="width:${(g.amount / gs[0].amount) * 100}%"></i></span></button>`).join("");
  const list = picked.length ? picked.flatMap((g) => g.transactions).sort((a, b) => (a.date < b.date ? 1 : -1)).map(txRow).join("") + `<button class="more" id="clr">כל הקטגוריות</button>` : "";
  return `<div class="ring"><svg viewBox="0 0 200 200" aria-hidden="true">${arcs}</svg>${mid}</div>${bars}${list}`;
}
const rgin = (t) => `<div class="hd"><h2>לאן הלך הכסף</h2><span>${monthDone(t) ? mName(t.month) : "עד " + dm(t.upTo)}</span></div>${ring(t)}${partialLine(t)}`;
function rg(focusSel) {
  const s = $("rg"); if (!s) return draw();
  s.className = "card calm" + (S.sel.length ? " pick" : "");
  s.innerHTML = rgin(T());
  if (focusSel) s.querySelector(focusSel)?.focus({ preventScroll: true });
}
function pfCard() {
  const head = `<span class="hd"><h2>תיק ההשקעות</h2>${svg("chevron-left")}</span>`;
  if (!PF) return `<button class="card" id="pfc" data-t="market">${head}<span class="mut">${S.pfErr ? "לא הצלחתי לטעון: " + esc(S.pfErr) : "טוען…"}</span></button>`;
  if (!PF.available) return `<button class="card" id="pfc" data-t="market">${head}<span class="mut">${esc(PF.reason || "אין נתוני השקעות")}</span></button>`;
  return `<button class="card" id="pfc" data-t="market">${head}<span class="big">${nisS(PF.value)}</span><span class="mut" style="display:block">היום ${sg(PF.dailyChange, nisS)}, מאז הקנייה ${sg(PF.gain, nisS)}</span>${plot(pts(92), [], true)}</button>`;
}
function refreshCard(id, fn) { const el = $(id); if (el) { el.outerHTML = fn(); $(id)?.classList.add("calm"); } }

// ---------- market ----------
const RANGES = [["חודש", 31, "בחודש האחרון"], ["3 חודשים", 92, "ב־3 החודשים האחרונים"], ["שנה", 366, "בשנה האחרונה"]];
const pts = (days) => (PF && PF.chart ? PF.chart.filter((p) => p.value > 0 && p.date >= daysAgo(days)) : []);
// The indexes in a fixed order, so TA-125 ends up leftmost in the right-to-left row.
function benches() {
  const all = (PF && PF.benchmarks) || [];
  const pick = (re) => all.find((b) => re.test(b.name + " " + b.symbol));
  return [["nq", /נאסד|ndx|nasdaq/i, "var(--l-nq)"], ["sp", /s&p|gspc|sp500/i, "var(--l-sp)"], ["ta", /125/, "var(--l-ta)"]]
    .map(([id, re, color]) => { const b = pick(re); return b ? { ...b, id, color } : null; }).filter(Boolean);
}
// An index line from the day the chart starts: the portfolio's value that day in index units, then
// the same money in and out on the same days. A day with no index level stays a gap.
function benchLine(b, ps) {
  const lv = new Map((b.levels || []).map((x) => [x.date, x.level]));
  const s = ps[0], l0 = s && lv.get(s.date);
  if (!l0) return ps.map(() => null);
  let units = s.value / l0, fi = 0;
  const fl = (b.flows || []).filter((f) => f.date > s.date);
  return ps.map((p) => {
    while (fi < fl.length && fl[fi].date <= p.date) { const L = fl[fi].level || lv.get(p.date); if (L) units += fl[fi].amount / L; fi++; }
    const L = lv.get(p.date);
    return L ? units * L : null;
  });
}
// Return over the window: the market change over the value at the start plus half the money put in
// or taken out during it; an index, its level at the end over its level at the start.
function pfReturn(ps) {
  if (ps.length < 2) return null;
  const a = ps[0], z = ps.at(-1), base = a.value + (z.invested - a.invested) / 2;
  return base > 0 ? ((z.gain - a.gain) / base) * 100 : null;
}
function idxReturn(b, ps) {
  if (!b.available || ps.length < 2) return null;
  const lv = (b.levels || []).filter((x) => x.level && x.date >= ps[0].date && x.date <= ps.at(-1).date);
  if (lv.length < 2 || lv[0].date > ps[Math.min(5, ps.length - 1)].date) return null; // history missing at the start
  return (lv.at(-1).level / lv[0].level - 1) * 100;
}
function plot(ps, lines, mini) {
  if (ps.length < 2) return `<p class="note">אין מספיק נתונים לטווח הזה</p>`;
  const vals = ps.map((p) => p.value), all = vals.concat(...lines.map((l) => l.vals.filter((v) => v != null)));
  const lo = Math.min(...all), hi = Math.max(...all), h = mini ? 70 : 190, n = ps.length;
  const X = (i) => ((i / (n - 1)) * 340).toFixed(1), Y = (v) => (8 + ((hi - v) / (hi - lo || 1)) * (h - 16)).toFixed(1);
  const P = (a) => a.map((v, i) => (v == null ? "" : `${i && a[i - 1] != null ? "L" : "M"}${X(i)} ${Y(v)}`)).join("");
  const lab = mini ? "" : `<text x="340" y="${h + 18}" text-anchor="start" direction="rtl">${dm(ps.at(-1).date)}</text><text x="0" y="${h + 18}" text-anchor="end" direction="rtl">${dm(ps[0].date)}</text>`;
  return `<svg class="plot" viewBox="0 0 340 ${mini ? h : h + 22}" role="img" aria-label="שווי התיק לאורך זמן"><path class="ar" d="${P(vals)}L340 ${h}L0 ${h}Z" fill="var(--l-pf)" opacity=".13"/>${lines.map((l) => `<path class="ln" pathLength="1" d="${P(l.vals)}" fill="none" stroke="${l.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`).join("")}<path class="ln" pathLength="1" d="${P(vals)}" fill="none" stroke="var(--l-pf)" stroke-width="3.5" stroke-linejoin="round" stroke-linecap="round"/>${lab}</svg>`;
}
const pctCell = (v) => v == null ? `<b class="mut">אין</b><small>אין היסטוריה</small>` : `<b class="${v < 0 ? "down" : "up"}"><bdi dir="ltr">${v < 0 ? "−" : "+"}${Math.abs(v).toFixed(1)}%</bdi></b>`;
function vsInner() {
  const [, days, words] = RANGES[S.rng], ps = pts(days), bs = benches();
  const lines = bs.filter((b) => b.available && !S.off.has(b.id)).map((b) => ({ color: b.color, vals: benchLine(b, ps) }));
  const cells = `<div style="--k:var(--l-pf)"><span><i></i>התיק שלי</span>${pctCell(pfReturn(ps))}</div>` + bs.map((b) => `<button data-ix="${b.id}" aria-pressed="${!S.off.has(b.id)}" style="--k:${b.color}" ${b.available ? "" : "disabled"}><span><i></i>${esc(b.name)}</span>${pctCell(idxReturn(b, ps))}</button>`).join("");
  const missing = bs.filter((b) => !b.available).map((b) => b.name);
  return `<div class="hd"><h2>התיק מול השוק</h2><span>תשואה ${words}</span></div><div class="perf">${cells}</div>${plot(ps, lines, false)}<div class="seg" style="margin:10px 0 0">${RANGES.map((r, i) => `<button data-r="${i}" aria-pressed="${S.rng === i}">${r[0]}</button>`).join("")}</div>
    <p class="note">קו של מדד מראה כמה היה שווה אותו כסף אילו הושקע במדד באותם ימים. התשואה של התיק: שינוי השוק בתקופה מול השווי בתחילתה ועוד חצי מהכסף שנכנס בה.${missing.length ? ` אין נתונים עבור ${esc(missing.join(", "))}.` : ""}</p>`;
}
function vs(focusSel) { const s = $("vs"); if (!s) return draw(); s.innerHTML = vsInner(); s.querySelector(focusSel)?.focus({ preventScroll: true }); }
const HCOL = ["#2f6df0", "#8f63ea", "#0f9d8f", "#c2578a", "#b5721a", "#3a8bd8", "#5f9c49", "#cc55a4", "#7d8799", "#a0765f"];
const initials = (n) => { const w = String(n).replace(/[^\p{L}\p{N} ]/gu, " ").trim().split(/\s+/); return (w.length > 1 ? w[0][0] + w[1][0] : (w[0] || "?").slice(0, 2)).toUpperCase(); };
function whenText() {
  const ms = PF.markets || [];
  const t = ms.map((m) => (m.oldestPriceTime ? new Date(m.oldestPriceTime) : null)).filter(Boolean).sort((a, b) => a - b)[0];
  if (t) return `נכון ל־${t.getDate()}.${t.getMonth() + 1}, ${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`;
  return PF.pricesAsOf ? `נכון ל־${dm(PF.pricesAsOf)}` : "";
}
const chg = (v, p) => v == null ? "אין" : `${sg(v, nisS)} <bdi dir="ltr" class="${v < 0 ? "down" : "up"}">(${pcS(p)})</bdi>`;
function market() {
  if (!PF) return topBar("שוק ההון") + `<p class="empty">${S.pfErr ? "לא הצלחתי לטעון: " + esc(S.pfErr) : "טוען…"}</p>`;
  if (!PF.available) return topBar("שוק ההון") + `<p class="empty">${esc(PF.reason || "אין נתוני השקעות")}</p>`;
  const hs = [...PF.holdings].filter((h) => h.quantity > 0).sort((a, b) => b.value - a.value);
  if (!hs.length) return topBar("שוק ההון") + `<section class="card"><div class="hd"><h2>עוד אין השקעות</h2></div><p class="mut">כשיירשמו קניות של ניירות ערך (מהחיבור, או מדוח של בית ההשקעות), כאן יופיעו שווי התיק, השינוי היומי וההשוואה למדדים.</p></section>`;
  const pc = (p) => `<bdi dir="ltr">${p == null ? "אין" : pcS(p)}</bdi>`;
  return topBar("שוק ההון") + `<section class="card"><div class="hd"><h2>שווי התיק</h2><span>${whenText()}</span></div><p class="big">${nisS(PF.value)}</p>
    <div class="hero"><div><span>שינוי יומי</span><b>${chg(PF.dailyChange, PF.dailyChangePercent)}</b></div><div><span>שינוי מקנייה</span><b>${chg(PF.gain, PF.gainPercent)}</b></div></div>
    ${PF.dailyChangeLeavesOut && PF.dailyChangeLeavesOut.length ? `<p class="note">השינוי היומי בלי ${esc(PF.dailyChangeLeavesOut.join(", "))}, שאין להם מחיר סגירה קודם.</p>` : ""}</section>
    <section class="card" id="vs">${vsInner()}</section>
    <section class="card"><div class="hd"><h2>האחזקות שלי</h2></div>${hs.map((h, i) => `<div class="hold" style="--k:${HCOL[i % HCOL.length]}"><span class="lg" aria-hidden="true">${esc(initials(h.name))}</span><span class="nm">${esc(h.name)}<small>${Math.round(h.allocation)}% מהתיק</small></span><span class="r">${nisS(h.value)}<small class="${(h.dailyChangePercent ?? 0) < 0 ? "down" : "up"}">היום ${pc(h.dailyChangePercent)}</small><small class="${(h.gainPercent ?? 0) < 0 ? "down" : "up"}">מקנייה ${pc(h.gainPercent)}</small></span></div>`).join("")}</section>
    <p class="foot">מידע בלבד, לא ייעוץ.</p>`;
}

// ---------- spending ----------
function oddItems(t) {
  const none = t.groups.find((g) => g.id === "none"), nod = t.groups.find((g) => g.id === "nodetail");
  return [...(nod ? nod.transactions.map((x) => ({ ...x, why: "חסר פירוט של הכרטיס" })) : []), ...(none ? none.transactions.map((x) => ({ ...x, why: "חסרה קטגוריה" })) : [])];
}
function odd(t) {
  const o = oddItems(t);
  if (!o.length) return "";
  const total = o.reduce((a, x) => a + x.amount, 0);
  // Collapsed to one row by default; a tap opens the list in place and a second tap closes it.
  const head = `<button class="hd oddt" id="oddt" aria-expanded="${S.oddOpen}"><h2>${o.length === 1 ? "חיוב אחד לבירור" : o.length + " חיובים לבירור"}</h2><span>${nis(total)}${svg("chevron-left")}</span></button>`;
  if (!S.oddOpen) return `<section class="card oddc shut">${head}</section>`;
  return `<section class="card oddc">${head}${o.sort((a, b) => b.amount - a.amount).map((x) => `<button class="li" ${x.key ? `data-e="${esc(x.key)}"` : 'data-nd="1"'}><span class="nm">${esc(x.payee)}<small>${x.date ? dm(x.date) + ", " : ""}${x.why}</small></span><bdi>${nis(x.amount)}</bdi>${x.key && can("categorize") ? svg("pencil") : svg("chevron-left")}</button>`).join("")}</section>`;
}
const monthNav = (t) => `<div class="month"><button data-m="-1" aria-label="חודש קודם" ${t.month > t.firstMonth ? "" : "disabled"}>${svg("chevron-right")}</button><b>${mName(t.month)} ${t.month.slice(0, 4)}</b><button data-m="1" aria-label="חודש הבא" ${t.month < current ? "" : "disabled"}>${svg("chevron-left")}</button></div>`;
function summary(t) {
  const prev = TR.get(prevOf(t.month));
  const ms = MON ? MON.months : [];
  const mx = Math.max(1, ...ms.map((m) => m.expenses));
  const compare = t.lastMonthSameDays ? cmp(t.thisMonthToCompare - t.lastMonthSameDays, "מ" + mName(prevOf(t.month)) + (monthDone(t) ? "" : ", עד אותו יום")) : "";
  const gs = t.groups.filter((g) => g.amount > 0);
  const was = (id) => (prev ? (prev.groups.find((g) => g.id === id) || { amount: 0 }).amount : 0);
  const big = Math.max(1, ...gs.flatMap((g) => [g.amount, was(g.id)]));
  return `<section class="card">${monthNav(t)}<p class="big" style="text-align:center;margin-top:4px">${nis(t.monthTotal)}</p><p class="mut" style="text-align:center">${compare ? "בהוצאות השוטפות: " + compare : ""}</p>
    ${ms.length ? `<div class="cols">${ms.map((m) => `<button data-mm="${m.month}" aria-pressed="${m.month === t.month}" aria-label="${mName(m.month)}, ${nis(m.expenses)}"><b style="font-weight:inherit">${(m.expenses / 100000).toFixed(1)}K</b><span style="height:${(m.expenses / mx) * 100}%"></span>${SHORT[+m.month.slice(5, 7) - 1]}</button>`).join("")}</div>` : ""}${partialLine(t)}</section>
    <section class="card"><div class="hd"><h2>${prev ? mName(t.month) + " מול " + mName(prev.month) : mName(t.month)}</h2></div>${gs.map((g) => { const w = was(g.id); return `<button class="bar" data-gg="${g.id}" style="--k:${g.color}"><span><span class="dot">${svg(g.icon)}</span><span class="nm">${esc(g.name)}</span><span class="am">${nis(g.amount)}${prev ? ` <small>היה ${nis(w)}</small>` : ""}</span></span><span class="track"><i style="width:${(g.amount / big) * 100}%"></i></span>${prev ? `<span class="track was"><i style="width:${(w / big) * 100}%"></i></span>` : ""}</button>`; }).join("")}</section>${fixedCard(t)}${investCard(t)}`;
}
function tbody() {
  if (!ROWS) return `<tr><td colspan="3" class="mut">טוען…</td></tr>`;
  if (!ROWS.rows.length) return `<tr><td colspan="3" class="mut">לא נמצאו תנועות</td></tr>`;
  return ROWS.rows.map((r) => `<tr data-e="${esc(r.key)}" tabindex="0"><td class="d">${dm(r.date)}</td><td>${esc(r.payee)}${r.original ? ' <span class="ed">נערך</span>' : ""}${r.group === "none" ? ' <span class="ed">לבירור</span>' : ""}<br><span class="gp" style="--k:${r.color || "var(--mute)"}"><i></i>${esc(r.category || "ללא קטגוריה")}, ${esc(accName(r.account))}</span></td><td class="a">${r.amount > 0 ? sg(r.amount) : nis(r.amount)}</td></tr>`).join("") + (ROWS.rows.length < ROWS.total ? `<tr><td colspan="3"><button class="more" id="moreRows">עוד ${ROWS.total - ROWS.rows.length} תנועות</button></td></tr>` : "");
}
const countText = () => (ROWS ? `${ROWS.total} תנועות` : "");
function raw(t) {
  const accs = ROWS ? ROWS.facets.accounts : [];
  const gName = S.g && ROWS ? (ROWS.facets.groups.find((g) => g.id === S.g) || {}).name || S.g : S.g;
  return `<section class="card" style="padding:10px 12px">${monthNav(t)}</section><div class="find">${svg("search")}<input id="q" type="search" value="${esc(S.q)}" placeholder="חיפוש בית עסק, קטגוריה או הערה" aria-label="חיפוש"></div>
    <div class="chips"><button data-a="" aria-pressed="${!S.acc}">הכול</button>${accs.map((a) => `<button data-a="${esc(a)}" aria-pressed="${S.acc === a}">${esc(accName(a))}</button>`).join("")}${S.g ? `<button id="clrg" aria-pressed="true">${esc(gName)} ✕</button>` : ""}</div>
    <section class="card t"><p class="mut" id="cnt" style="padding:8px 4px 0">${countText()}</p><table><thead><tr><th><button data-by="date" aria-pressed="${S.sort === "date"}">תאריך${S.sort === "date" ? " ↓" : ""}</button></th><th>פירוט</th><th class="a"><button data-by="amount" aria-pressed="${S.sort === "amount"}">סכום${S.sort === "amount" ? " ↓" : ""}</button></th></tr></thead><tbody id="tb">${tbody()}</tbody></table></section>`;
}
function spend() {
  const t = T();
  if (t.empty) return topBar("הוצאות") + startCard();
  return topBar("הוצאות") + odd(t) + `<div class="seg"><button data-s="sum" aria-pressed="${S.seg === "sum"}">סיכום</button><button data-s="raw" aria-pressed="${S.seg === "raw"}">כל התנועות</button></div>` + (S.seg === "raw" ? raw(t) : summary(t));
}

// ---------- drawing ----------
// No file uploaded yet: what to do first, instead of a page of zeros.
function startCard() {
  if (!can("import")) return `<section class="card"><div class="hd"><h2>עוד אין כאן נתונים</h2></div><p class="mut">אחרי שמי שמנהל את הנתונים יעלה קבצים, כאן יופיע לאן הלך הכסף.</p></section>`;
  return `<section class="card"><div class="hd"><h2>מתחילים כאן</h2></div><ol class="steps"><li>נכנסים לאתר של הבנק ושל חברת האשראי, ומורידים את התנועות של החודשים האחרונים לקובץ Excel או CSV.</li><li>מעלים את הקבצים כאן. אף סיסמה של הבנק לא נכנסת לאתר הזה.</li><li>חוזרים לדף הזה, ורואים לאן הלך הכסף.</li></ol><a class="go" href="/upload">העלאת הקובץ הראשון</a>${can("admin") ? `<p class="note">אחר כך, בהגדרות למעלה: הזמנה של עוד אדם, ומפתח לסוכן או לאפליקציה.</p>` : ""}</section>`;
}
const V = {
  home: () => { const t = T(); if (t.empty) return topBar("הכסף שלנו") + startCard() + (PF && PF.available && PF.value > 0 ? pfCard() : ""); return topBar("הכסף שלנו") + `<section class="card${S.sel.length ? " pick" : ""}" id="rg">${rgin(t)}</section>${pfCard()}${fixedCard(t)}${DEMO ? "" : `<p class="foot">${can("import") ? `<a href="/upload">העלאת קבצים</a> · ` : ""}<a href="/full">המסך המפורט</a></p>`}`; },
  market,
  spend,
};
const NAV = [["market", "שוק ההון", "trending-up"], ["home", "בית", "house"], ["spend", "הוצאות", "receipt"]];
function draw(up) {
  $("v").className = S.tab === "market" ? "still" : "";
  $("v").innerHTML = V[S.tab]();
  $("n").innerHTML = NAV.map(([t, n, i]) => `<button data-t="${t}" class="${t === "home" ? "home" : ""}" ${S.tab === t ? 'aria-current="page"' : ""}>${svg(i)}${n}</button>`).join("");
  if (up) scrollTo(0, 0);
}
// Before showing a screen, fetch what it needs (the month, the month before, the months row, rows).
async function prepare() {
  const jobs = [tracking(S.month)];
  if (S.tab === "spend") {
    jobs.push(tracking(prevOf(S.month)).catch(() => null), loadMonths().catch(() => null));
    if (S.seg === "raw") jobs.push(loadRows());
  }
  if (S.tab === "market") jobs.push(loadPortfolio());
  await Promise.all(jobs);
}
async function go(up) {
  try { await prepare(); } catch (e) { $("v").innerHTML = topBar("") + `<p class="empty">לא הצלחתי לטעון: ${esc(e.message)}</p>`; return; }
  draw(up);
}

// ---------- sheets ----------
let y = 0, last = null;
const isOpen = () => document.documentElement.classList.contains("open");
function show(title, html) {
  $("st").textContent = title; $("in").innerHTML = html; $("in").scrollTop = 0;
  if (isOpen()) return;
  last = document.activeElement; y = scrollY;
  document.body.style.top = -y + "px"; document.body.classList.add("lock");
  document.documentElement.classList.add("open");
  $("app").inert = true;
  $("x").focus({ preventScroll: true });
}
function shut() {
  if (!isOpen()) return;
  document.documentElement.classList.remove("open"); document.body.classList.remove("lock"); document.body.style.top = "";
  $("app").inert = false; scrollTo(0, y); $("sheet").style.transform = "";
  last?.focus?.({ preventScroll: true });
}
function fixedSheet() {
  const t = T(), byG = new Map();
  for (const it of t.fixed.items) { if (!byG.has(it.groupName)) byG.set(it.groupName, []); byG.get(it.groupName).push(it); }
  show("חיובים קבועים", `<p class="note">חיוב שחוזר 3 חודשים ברצף נחשב קבוע, בכל קטגוריה.${monthDone(t) ? "" : " חיוב שעוד לא ירד החודש מסומן צפוי."}</p>` + [...byG.entries()].map(([g, its]) => `<h3>${esc(g)}</h3>` + its.map((i) => txRow({ ...i, date: i.charged ? i.date : null })).join("")).join(""));
}
function noDetailSheet() {
  const t = T();
  show("חיוב כרטיס בלי פירוט", `<p>בדף הבנק יש תשלום לחברת האשראי, אבל קובץ הפירוט של הכרטיס לאותה תקופה עוד לא הועלה, אז לא ידוע על מה הכסף הלך.</p>${t.missing && t.missing.length ? `<p class="note">חסר פירוט ${t.missing.map((m) => `של ${esc(m.source)} מ־${dm(m.last)}`).join(" ו")}.</p>` : ""}<p class="note">כשמעלים את הקובץ, התשלום בבנק מתחבר לחיובים של הכרטיס, והם נספרים פעם אחת.</p><a class="go" href="/upload" style="display:grid;place-items:center;text-decoration:none">העלאת קבצים</a>`);
}
// ----- editing one transaction -----
let editing = null;
async function findRow(key) {
  if (ROWS) { const r = ROWS.rows.find((x) => x.key === key); if (r) return r; }
  const t = T(), hit = oddItems(t).concat(...t.groups.map((g) => g.transactions), t.fixed.items).find((x) => x.key === key);
  const month = hit && hit.date ? hit.date.slice(0, 7) : S.month;
  const r = await call(`/api/rows?month=${month}&limit=500`);
  return r.rows.find((x) => x.key === key) || null;
}
async function edit(key) {
  const r = await findRow(key).catch(() => null);
  if (!r) return show("עריכת תנועה", `<p class="note">לא מצאתי את התנועה הזו.</p>`);
  editing = r;
  // The list is read each time, so a page left open never offers a category that was renamed or merged.
  CATS = await call("/api/categories").catch(() => CATS || { spending: [], income: [] });
  const cats = r.amount > 0 ? CATS.income.concat(CATS.spending) : CATS.spending.concat(CATS.income);
  const ro = !can("categorize"), o = r.original, dis = ro ? "disabled" : "";
  const NAMES = { payee: "שם", category: "קטגוריה", amount: "סכום", date: "תאריך", notes: "הערה" };
  const origText = o ? Object.entries(o).map(([k, v]) => `${NAMES[k]}: ${k === "amount" ? nis(v) : k === "date" ? dmy(v) : esc(v || "ריק")}`).join(", ") : "";
  show("עריכת תנועה", `<label>שם<input id="fn" value="${esc(r.payee)}" ${dis}></label>
    <label>קטגוריה<select id="fg" ${dis}>${r.category ? "" : '<option value="">ללא קטגוריה</option>'}${cats.map((c) => `<option ${c === r.category ? "selected" : ""}>${esc(c)}</option>`).join("")}</select></label>
    <div class="two"><label>סכום בשקלים<input id="fa" type="number" inputmode="decimal" step="0.01" min="0" value="${Math.abs(r.amount) / 100}" ${dis}></label><label>תאריך<input id="fd" type="date" value="${r.date}" ${dis}></label></div>
    <label>הערה<input id="fo" value="${esc(r.notes || "")}" ${dis}></label>
    <p class="note">${esc(accName(r.account))}${r.chargeDate && r.chargeDate !== r.date ? `, ירד מהחשבון ב־${dmy(r.chargeDate)}` : ""}</p>
    ${ro ? `<p class="note">למפתח הזה יש הרשאת צפייה בלבד.</p>` : `${r.wallet ? `<p class="note">תשלום בארנק (ביט או PayBox) הולך כל פעם למישהו אחר, אז שינוי כאן חל רק על התנועה הזו.</p>` : `<label class="ck"><input type="checkbox" id="fall">לשנות קטגוריה לכל החיובים מ${esc((o && o.payee) || r.payee)}</label>`}<button class="go" id="save">שמירה</button><p class="err" id="ferr" role="alert"></p>`}
    ${o && !ro ? `<button class="more" id="undo">חזרה למקור מהקובץ (${origText})</button>` : ""}`);
}
async function refreshAfterEdit() {
  TR.clear(); ROWS = null; MON = null;
  await prepare().catch(() => {});
  draw();
}
async function save() {
  const r = editing, b = { key: r.key };
  const n = $("fn").value.trim(), c = $("fg").value, a = Number($("fa").value), d = $("fd").value, note = $("fo").value.trim();
  if (!n) return ($("ferr").textContent = "צריך שם");
  if (!(a > 0)) return ($("ferr").textContent = "צריך סכום גדול מאפס");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return ($("ferr").textContent = "צריך תאריך");
  const signed = (r.amount < 0 ? -1 : 1) * Math.round(a * 100);
  if (n !== r.payee) b.payee = n;
  if (c && c !== r.category) b.category = c;
  if (signed !== r.amount) b.amount = signed / 100;
  if (d !== r.date) b.date = d;
  if (note !== (r.notes || "")) b.notes = note;
  const all = !r.wallet && $("fall") && $("fall").checked && c;
  $("save").disabled = true;
  try {
    let res = null;
    if (Object.keys(b).length > 1) res = await post("/api/rows/edit", b);
    if (all) await post("/api/rows/merchant-category", { payee: (r.original && r.original.payee) || r.payee, category: c });
    shut();
    await refreshAfterEdit();
    const msg = DEMO ? `<p>נשמר רק בדפדפן הזה, כי זה דמו. הסיכומים בדמו לא משתנים, ובסגירת הדף הכל חוזר להתחלה.</p>` : all ? null : savedNote(res, (r.original && r.original.payee) || r.payee);
    if (msg) show("נשמר", `${msg}<button class="go" id="x2">סגירה</button>`);
  } catch (e) { $("ferr").textContent = e.message; $("save").disabled = false; }
}
// After a category change on one row: say plainly that only this row changed, and what later imports get.
function savedNote(res, payee) {
  if (!res || !res.merchant) return null;
  const others = res.merchant ? res.merchant.otherRows : 0, l = res.learned;
  if (!others && !l) return null;
  return `<p>רק התנועה הזו השתנתה.${others ? ` ${others === 1 ? "תנועה אחת אחרת" : `${others} תנועות אחרות`} של ${esc(payee)} נשארו בקטגוריה שהייתה להן.` : ""}</p>` +
    (l ? `<p class="note">תנועות חדשות של ${esc(l.payee)} שיגיעו בקבצים הבאים ייכנסו ל${esc(l.category)}, הקטגוריה של רוב התנועות האחרונות שלו.</p>` : "");
}
async function undo() {
  try { await post("/api/rows/revert", { key: editing.key }); shut(); await refreshAfterEdit(); }
  catch (e) { const el = $("ferr"); if (el) el.textContent = e.message; }
}
// ----- settings: people, keys, sign out -----
const LEVELS = {
  person: [["view", "צפייה בלבד", ["read"]], ["edit", "צפייה ועריכה", ["read", "categorize", "import"]], ["full", "ניהול מלא", ["read", "import", "reports", "categorize", "investments", "admin"]]],
  connection: [["view", "צפייה בלבד", ["read"]], ["edit", "צפייה ועריכה", ["read", "import", "reports", "categorize"]], ["upload", "העלאה בלבד", ["import"]]],
};
function levelOf(scopes) {
  if (scopes.includes("admin")) return "ניהול מלא";
  if (scopes.includes("read") && (scopes.includes("categorize") || scopes.includes("import"))) return "צפייה ועריכה";
  if (scopes.includes("read")) return "צפייה בלבד";
  if (scopes.length === 1 && scopes[0] === "import") return "העלאה בלבד";
  return scopes.join(", ");
}
const kindOf = (k) => k.kind || (k.source !== "variable" && k.scopes.includes("admin") ? "person" : "connection");
const active = () => (ADMIN ? ADMIN.keys.filter((k) => !k.revokedAt && !(k.expiresAt && k.expiresAt < new Date().toISOString())) : []);
const usedText = (k) => (k.lastUsedAt ? `בשימוש אחרון ${dmy(k.lastUsedAt.slice(0, 10))}` : "עוד לא נעשה בו שימוש");
// A person's own keys for their own AI or app: never more than their own permission, never admin.
let OWN = null;
function ownLevels() {
  const mine = new Set(ME.scopes);
  return LEVELS.connection.map(([v, l, sc]) => [v, l, sc.filter((s) => mine.has(s))]).filter(([v, , sc], i, all) => sc.length && (v === "view" || sc.length > all[0][2].length) && (v !== "upload" || !mine.has("read")));
}
const ownList = () => (OWN || []).map((k) => `<button class="li" data-ok="${esc(k.name)}">${svg("key-round")}<span class="nm">${esc(k.name)}<small>${levelOf(k.scopes)}, ${usedText(k)}</small></span>${svg("chevron-left")}</button>`).join("");
function ownKeySheet(name) {
  const k = (OWN || []).find((x) => x.name === name);
  if (!k) return settings();
  show(k.name, `<p>${levelOf(k.scopes)}</p><p class="note">${usedText(k)}. נוצר ב־${dmy(k.createdAt.slice(0, 10))}. ${k.expiresAt ? `פג ב־${dmy(k.expiresAt.slice(0, 10))}. ` : ""}המפתח עובד רק כל עוד יש לך גישה.</p><button class="li danger" data-orv="${esc(k.name)}">${svg("trash-2")}<span class="nm">הסרת המפתח</span></button><button class="more" id="bk">חזרה להגדרות</button>`);
}
const MCP_URL = () => location.origin + "/mcp";
// An address that means "this computer" is no use to anyone else: said before it is sent.
const LOCAL = /^(localhost|127\.|\[?::1)/.test(location.hostname);
const localNote = (what) => (LOCAL ? `<div class="warnbox">${what} רק במחשב הזה, כי לשרת עוד אין כתובת שמגיעים אליה מבחוץ. איך נותנים לו כתובת https: במדריך ההתקנה, docs/self-hosting.md.</div>` : "");
const connectHelp = () => `${localNote("הכתובת עובדת")}<p class="note">כתובת החיבור:</p><div class="key" id="mcpUrl">${esc(MCP_URL())}</div><button class="more" id="copyMcp">העתקת הכתובת</button><p class="note">בטופס החיבור של ה־AI או האפליקציה: מדביקים את הכתובת, בשיטת הכניסה בוחרים מפתח API שנשלח כ־Authorization: Bearer, ומדביקים את המפתח.</p>`;
// Spaces: other households on this server, for its owner. Only their name, size and state show here.
let SPACES = null;
const size = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const spaceState = (s) => (!s.ready ? (s.inviteOpen ? `ממתין שיפתחו את ההזמנה, עד ${dmy(s.inviteExpiresAt.slice(0, 10))}` : "ההזמנה פגה") : s.disabled ? "כבוי" : `פעיל, ${size(s.bytes)}`);
const spaceList = () => `<h3>מרחבים נפרדים בשרת</h3><p class="note">אנשים עם נתונים משלהם, בלי גישה לנתונים כאן. מכאן רואים רק שם, גודל ומצב.</p>` +
  (SPACES || []).map((s) => `<button class="li" data-sp="${esc(s.id)}">${svg("house")}<span class="nm">${esc(s.name)}<small>${spaceState(s)}</small></span>${svg("chevron-left")}</button>`).join("") +
  `<button class="li" id="spAdd">${svg("plus")}<span class="nm">הזמנת אדם למרחב חדש</span></button>`;
function spaceSheet(id) {
  const s = (SPACES || []).find((x) => x.id === id);
  if (!s) return settings();
  show(s.name, `<p>${spaceState(s)}</p><p class="note">נוצר ב־${dmy(s.createdAt.slice(0, 10))}. הנתונים שלו נפרדים, ואין לך דרך לראות אותם מכאן.</p>
    ${s.ready ? "" : `<button class="li" data-spre="${esc(s.id)}">${svg("refresh-cw")}<span class="nm">קישור הזמנה חדש<small>הקישור הקודם יפסיק לעבוד</small></span></button>`}
    ${s.ready ? `<button class="li" data-spoff="${esc(s.id)}" data-v="${s.disabled ? "0" : "1"}">${svg(s.disabled ? "play" : "pause")}<span class="nm">${s.disabled ? "הפעלה מחדש" : "כיבוי זמני"}<small>${s.disabled ? "המפתחות והחיבורים שלו יחזרו לעבוד" : "המפתחות והחיבורים שלו יפסיקו לעבוד עד שתפעיל שוב"}</small></span></button>` : ""}
    <button class="li danger" data-sprm="${esc(s.id)}">${svg("trash-2")}<span class="nm">${s.ready ? "הסרת המרחב" : "ביטול ההזמנה"}</span></button>
    <button class="more" id="bk">חזרה להגדרות</button>`);
}
const inviteShown = (name, r) => show("ההזמנה מוכנה", `<p>שלחו ל${esc(name)} את הקישור הזה. הוא עובד פעם אחת, עד ${dmy(r.expiresAt.slice(0, 10))}, ומוצג כאן פעם אחת בלבד.</p>${localNote("הקישור ייפתח")}<div class="key" id="newKey">${esc(r.link)}</div><button class="go" id="copy">העתקת הקישור</button>
  <p class="note">כשהקישור נפתח, נוצר עבורו מרחב חדש וריק, ובו בוחרים מייל וסיסמה ומנהלים אותו לבד. הדף אומר לו גם בכנות שהקבצים נשמרים בשרת הזה.</p><button class="more" id="bk">חזרה להגדרות</button>`);
// The server's version; for its owner, a newer release when one is out (the page link only if it is on GitHub).
function serverLine(s) {
  if (!s) return "";
  const n = s.newerVersion;
  const page = n && /^https:\/\/github\.com\//.test(n.releasePage || "") ? n.releasePage : null;
  if (n) return `<p class="note">יצאה גרסה חדשה של השרת, ${esc(n.version)} (כאן רצה ${esc(s.version)}). ${page ? `<a href="${esc(page)}" target="_blank" rel="noopener noreferrer">מה חדש</a>. ` : ""}לפני עדכון השרת שומר עותק של הנתונים, ואפשר לחזור לגרסה הקודמת.</p>`;
  return `<p class="note">גרסת השרת ${esc(s.version)}${s.updates === "updates by itself" ? ", מתעדכן לבד" : ""}.</p>`;
}
// People sign in with their own account; agents get connection keys of their own, view-only to start.
let PEOPLE = null, DEMO_ON = null;
const ago = (iso) => dmy(iso.slice(0, 10));
const personLine = (p) => p.email ? esc(p.email) : p.inviteExpiresAt ? `הוזמן, הקישור בתוקף עד ${ago(p.inviteExpiresAt)}` : "עוד בלי חשבון";
const keysOnMcp = () => (PEOPLE ? PEOPLE.people.filter((p) => p.keyOnMcpAt) : []);
function keysBanner() {
  if (!PEOPLE || PEOPLE.personKeys !== "allowed") return "";
  const on = keysOnMcp();
  return `<div class="warnbox"><b>מפתחות אישיים עדיין עובדים כמפתחות.</b> ${on.length ? `סוכנים מתחברים עכשיו עם המפתח האישי של ${on.map((p) => esc(p.name)).join(", ")}. כדאי לתת לכל סוכן מפתח חיבור משלו (למטה), ואז לכבות.` : "אף סוכן לא השתמש במפתח אישי לאחרונה, אז אפשר לכבות."}</div><button class="li" id="pkOff">${svg("shield")}<span class="nm">לכבות מפתחות אישיים<small>אנשים ממשיכים להיכנס עם המייל והסיסמה. סוכן שמחובר עם מפתח אישי יפסיק לעבוד</small></span></button>`;
}
const accountPart = () => `<h3>החשבון</h3><div class="li">${svg("users")}<span class="nm">${esc(ME.name)}<small>${ME.account ? esc(ME.account.email) + ", " : ""}${levelOf(ME.scopes)}</small></span></div>
  ${ME.signedIn ? `<button class="li" id="pwCh">${svg("key-round")}<span class="nm">שינוי הסיסמה</span></button>` : ME.needsAccount ? `<button class="li" id="accMk">${svg("key-round")}<span class="nm">יצירת חשבון עם מייל וסיסמה</span></button>` : ""}
  <button class="li" id="out">${svg("log-out")}<span class="nm">התנתקות מהמכשיר הזה</span></button>`;
async function settings() {
  if (DEMO) return show("הגדרות", `<p>זה דמו עם נתונים בדויים. השינויים נשמרים רק בדפדפן הזה ונעלמים כשסוגרים את הדף.</p><button class="go" id="toLogin">לדף הכניסה</button>`);
  if (can("admin")) {
    [ADMIN, PEOPLE] = await Promise.all([call("/api/admin/keys").catch(() => null), call("/api/admin/people").catch(() => null)]);
  }
  const SRV = ADMIN ? await call("/api/server-status").catch(() => null) : null;
  SPACES = ME.canManageSpaces ? (await call("/api/spaces").catch(() => ({ spaces: [] }))).spaces : null;
  DEMO_ON = ME.canManageSpaces ? (await call("/api/admin/demo").catch(() => ({ demo: null }))).demo : null;
  OWN = !ADMIN && ME.canMakeOwnKeys ? (await call("/api/me/keys").catch(() => ({ keys: [] }))).keys : null;
  const people = () => (PEOPLE ? PEOPLE.people : []).map((p) => `<button class="li" data-pp="${esc(p.name)}">${svg("users")}<span class="nm">${esc(p.name)}${p.name === ME.name ? " (את/ה)" : ""}<small>${levelOf(p.scopes)}, ${personLine(p)}${p.keyOnMcpAt ? ", סוכן מתחבר עם המפתח האישי" : ""}</small></span>${svg("chevron-left")}</button>`).join("");
  const conns = () => active().filter((k) => kindOf(k) === "connection").map((k) => `<button class="li" data-k="${esc(k.name)}">${svg("key-round")}<span class="nm">${esc(k.name)}<small>${levelOf(k.scopes)}, ${usedText(k)}</small></span>${svg("chevron-left")}</button>`).join("");
  show("הגדרות", ADMIN ? `<h3>מי רואה את הדשבורד</h3>${people()}<button class="li" data-add="person">${svg("plus")}<span class="nm">הזמנת אדם<small>מקבל קישור, ובוחר בו מייל וסיסמה</small></span></button>
      <h3>מפתחות לסוכנים ולאפליקציות</h3>${keysBanner()}${conns()}<button class="li" data-add="connection">${svg("plus")}<span class="nm">מפתח חדש<small>מתחיל בצפייה בלבד. אף מפתח לא מנהל אנשים או מפתחות</small></span></button>
      ${SPACES ? spaceList() : ""}${DEMO_ON === null ? "" : `<h3>דמו בדף הכניסה</h3><button class="li" id="demoSw" data-v="${DEMO_ON ? "0" : "1"}">${svg(DEMO_ON ? "pause" : "play")}<span class="nm">${DEMO_ON ? "פעיל" : "כבוי"}<small>${DEMO_ON ? "כל מי שפותח את האתר יכול לנסות את האתר עם נתונים בדויים. לא נשמר כלום בשרת" : "כפתור הדמו לא מוצג בדף הכניסה"}</small></span></button>`}
      ${accountPart()}${serverLine(SRV)}`
    : (OWN ? `<h3>המפתחות שלי לחיבורים</h3><p class="note">לחיבור ה־AI או האפליקציה שלך. מפתח כזה לא יכול יותר מההרשאה שלך, ומפסיק לעבוד יחד עם הגישה שלך.</p>${ownList()}<button class="li" data-add="own">${svg("plus")}<span class="nm">מפתח חדש</span></button>` : "") +
      accountPart() + `<p class="note">הזמנת אנשים פתוחה רק עם הרשאת ניהול מלא.</p>`);
}
function personSheet(name) {
  const p = (PEOPLE ? PEOPLE.people : []).find((x) => x.name === name);
  if (!p) return settings();
  const self = p.name === ME.name;
  show(p.name, `<p>${levelOf(p.scopes)}</p><p class="note">${personLine(p)}. ${p.lastUsedAt ? `נכנס לאחרונה ב־${ago(p.lastUsedAt)}` : ""}</p>
    ${p.keyOnMcpAt ? `<p class="note">סוכן התחבר עם המפתח האישי של ${esc(p.name)} ב־${ago(p.keyOnMcpAt)}. כדאי לתת לו מפתח חיבור משלו.</p>` : ""}
    ${p.email ? `<button class="li" data-rl="${esc(p.name)}">${svg("refresh-cw")}<span class="nm">קישור לבחירת סיסמה חדשה<small>עובד פעם אחת, יממה. מעבירים אותו ל${esc(p.name)}</small></span></button>`
      : `<button class="li" data-ri="${esc(p.name)}">${svg("refresh-cw")}<span class="nm">קישור הזמנה חדש<small>הקישור הקודם יפסיק לעבוד</small></span></button>`}
    ${self ? "" : `<button class="li danger" data-rv="${esc(p.name)}">${svg("trash-2")}<span class="nm">הסרת הגישה<small>החשבון והחיבורים שלו מפסיקים מיד</small></span></button>`}
    <button class="more" id="bk">חזרה להגדרות</button>`);
}
const linkShown = (title, text, r) => show(title, `<p>${text}</p>${localNote("הקישור ייפתח")}<div class="key" id="newKey">${esc(r.link)}</div><button class="go" id="copy">העתקת הקישור</button><button class="more" id="bk">חזרה להגדרות</button>`);
function keySheet(name) {
  const k = active().find((x) => x.name === name);
  if (!k) return settings();
  show(k.name, `<p>${levelOf(k.scopes)}</p><p class="note">${usedText(k)}. נוצר ב־${dmy(k.createdAt.slice(0, 10))}${k.expiresAt ? `, פג ב־${dmy(k.expiresAt.slice(0, 10))}` : ""}.</p>
    <button class="li danger" data-rv="${esc(k.name)}">${svg("trash-2")}<span class="nm">הסרת המפתח<small>הסוכן או האפליקציה מפסיקים לעבוד מיד</small></span></button>
    <button class="more" id="bk">חזרה להגדרות</button>`);
}
const levelsFor = (kind) => (kind === "own" ? ownLevels() : LEVELS[kind]);
const addSheet = (kind) => show(kind === "person" ? "הזמנת אדם" : "מפתח חדש", `<label>שם<input id="an" maxlength="40" ${kind === "person" ? "" : 'placeholder="למשל ה־AI שלי"'}></label><label>הרשאה<select id="ar">${levelsFor(kind).map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select></label>${kind === "person" ? "" : `<label>תוקף<select id="ax"><option value="365">שנה</option><option value="90">90 יום</option><option value="">בלי תפוגה</option></select></label>`}<button class="go" data-mk="${kind}">${kind === "person" ? "יצירת קישור הזמנה" : "יצירה"}</button><p class="err" id="aerr" role="alert"></p><button class="more" id="bk">חזרה להגדרות</button>`);
async function makeKey(kind) {
  const name = $("an").value.trim(); if (!name) return $("an").focus();
  const level = levelsFor(kind).find((l) => l[0] === $("ar").value);
  try {
    if (kind === "person") {
      const r = await post("/api/admin/people/invite", { name, scopes: level[2] });
      return linkShown("ההזמנה מוכנה", `שלחו ל${esc(name)} את הקישור. הוא עובד פעם אחת, עד ${dmy(r.expiresAt.slice(0, 10))}. בקישור בוחרים מייל וסיסמה, ומאז נכנסים איתם.`, r);
    }
    const expiresInDays = Number($("ax").value) || null;
    const r = kind === "own" ? await post("/api/me/keys", { name, scopes: level[2], expiresInDays }) : await post("/api/admin/keys", { name, scopes: level[2], kind, expiresInDays });
    show("מוכן", `<p>המפתח של ${esc(name)} מוצג פעם אחת בלבד. מדביקים אותו בחיבור של הסוכן או האפליקציה.${expiresInDays ? ` הוא תקף ל${expiresInDays === 365 ? "שנה" : `־${expiresInDays} יום`}.` : ""}</p><div class="key" id="newKey">${esc(r.key)}</div><button class="go" id="copy">העתקת המפתח</button>${connectHelp()}<button class="more" id="bk">חזרה להגדרות</button>`);
  } catch (e) { $("aerr").textContent = e.message; }
}
const pwSheet = () => show("שינוי הסיסמה", `<label>הסיסמה הנוכחית<input id="pw0" type="password" autocomplete="current-password" dir="ltr"></label><label>סיסמה חדשה (לפחות 10 תווים)<input id="pw1" type="password" autocomplete="new-password" dir="ltr"></label><button class="go" id="pwGo">שמירה</button><p class="err" id="aerr" role="alert"></p><p class="note">אחרי השינוי, מכשירים אחרים שמחוברים לחשבון יתנתקו.</p><button class="more" id="bk">חזרה להגדרות</button>`);

// ---------- events ----------
document.addEventListener("click", async (e) => {
  const b = e.target.closest("button,[data-g],[data-e],#veil,a");
  if (!b) { if (S.sel.length && S.tab === "home" && !e.target.closest("#sheet") && !isOpen()) { S.sel = []; rg(); } return; }
  if (b.tagName === "A") return;
  const d = b.dataset, i = b.id;
  if (d.t) { S.tab = d.t; S.g = ""; S.sel = []; go(true); }
  else if (d.g) { const g = d.g; S.sel = S.sel.includes(g) ? S.sel.filter((x) => x !== g) : [...S.sel, g]; rg(b.tagName === "BUTTON" ? `.bar[data-g="${g}"]` : ""); }
  else if (d.gg) { S.g = d.gg; S.seg = "raw"; ROWS = null; go(true); }
  else if (d.e) edit(d.e);
  else if (d.nd) noDetailSheet();
  else if (d.s) { S.seg = d.s; S.g = ""; go(true); }
  else if (d.m) { if (b.disabled) return; S.month = d.m === "1" ? nextOf(S.month) : prevOf(S.month); S.sel = []; ROWS = null; go(); }
  else if (d.mm) { S.month = d.mm; ROWS = null; go(); }
  else if (d.a !== undefined) { S.acc = d.a; await loadRows().catch(() => {}); draw(); }
  else if (d.by) { S.sort = d.by; await loadRows().catch(() => {}); draw(); }
  else if (d.ix) { S.off.has(d.ix) ? S.off.delete(d.ix) : S.off.add(d.ix); vs(`[data-ix="${d.ix}"]`); }
  else if (d.r) { S.rng = +d.r; vs(`[data-r="${d.r}"]`); }
  else if (d.add) addSheet(d.add);
  else if (d.ok) ownKeySheet(d.ok);
  else if (d.orv) { await call(`/api/me/keys/${encodeURIComponent(d.orv)}`, { method: "DELETE" }).catch(() => {}); settings(); }
  else if (d.mk) makeKey(d.mk);
  else if (d.sp) spaceSheet(d.sp);
  else if (i === "spAdd") show("מרחב חדש לאדם אחר", `<p class="note">לאדם שרוצה נתונים משלו, נפרדים לגמרי מהנתונים כאן (למשל בן משפחה עם חשבונות משלו). מי שצריך לראות את הנתונים כאן מקבל במקום זה הזמנה ב"הזמנת אדם".</p><label>שם המרחב<input id="spn" maxlength="40" placeholder="למשל השם שלו"></label><button class="go" id="spMk">יצירת קישור הזמנה</button><p class="err" id="aerr" role="alert"></p><button class="more" id="bk">חזרה להגדרות</button>`);
  else if (i === "spMk") { const n = $("spn").value.trim(); if (!n) return $("spn").focus(); try { const r = await post("/api/spaces/invite", { name: n }); inviteShown(n, r); } catch (er) { $("aerr").textContent = er.message; } }
  else if (d.spre) { try { const r = await post(`/api/spaces/${encodeURIComponent(d.spre)}/reinvite`, {}); inviteShown((SPACES.find((s) => s.id === d.spre) || {}).name || "", r); } catch { settings(); } }
  else if (d.spoff) { await post(`/api/spaces/${encodeURIComponent(d.spoff)}/disabled`, { disabled: d.v === "1" }).catch(() => {}); await settings(); spaceSheet(d.spoff); }
  else if (d.sprm) show("להסיר את המרחב?", `<p>המפתחות והחיבורים של ${esc((SPACES.find((s) => s.id === d.sprm) || {}).name || "")} יפסיקו לעבוד מיד. התיקייה שלו נשמרת בצד בשרת (removed-spaces) ואפשר להחזיר אותה ידנית.</p><button class="go" data-sprmy="${esc(d.sprm)}" style="background:var(--down)">הסרה</button><button class="more" data-sp="${esc(d.sprm)}">ביטול</button>`);
  else if (d.sprmy) { await call(`/api/spaces/${encodeURIComponent(d.sprmy)}`, { method: "DELETE" }).catch(() => {}); settings(); }
  else if (d.k) keySheet(d.k);
  else if (d.pp) personSheet(d.pp);
  else if (d.rl) { try { linkShown("קישור לסיסמה חדשה", `מעבירים את הקישור ל${esc(d.rl)}. הוא עובד פעם אחת, במשך יממה. אחרי שבוחרים בו סיסמה, הסיסמה הישנה מפסיקה לעבוד.`, await post(`/api/admin/people/${encodeURIComponent(d.rl)}/reset-link`, {})); } catch (er) { show("לא הצליח", `<p>${esc(er.message)}</p><button class="more" id="bk">חזרה</button>`); } }
  else if (d.ri) { try { const r = await post(`/api/admin/people/${encodeURIComponent(d.ri)}/reinvite`, {}); linkShown("קישור הזמנה חדש", `שלחו ל${esc(d.ri)} את הקישור. הוא עובד פעם אחת, עד ${dmy(r.expiresAt.slice(0, 10))}.`, r); } catch (er) { show("לא הצליח", `<p>${esc(er.message)}</p><button class="more" id="bk">חזרה</button>`); } }
  else if (i === "pkOff") show("לכבות מפתחות אישיים?", `<p>אנשים ממשיכים להיכנס לאתר עם המייל והסיסמה. סוכן או סקריפט שמחובר עם מפתח אישי של מישהו יפסיק לעבוד מיד${keysOnMcp().length ? `, כולל מה שמחובר עכשיו עם המפתח של ${keysOnMcp().map((p) => esc(p.name)).join(", ")}` : ""}. מפתחות חיבור וחיבורים שאושרו מהאתר ממשיכים לעבוד.</p><button class="go" id="pkOffY">כיבוי</button><button class="more" id="bk">ביטול</button>`);
  else if (i === "pkOffY") { await post("/api/admin/person-keys", { allowed: false }).catch(() => {}); settings(); }
  else if (i === "demoSw") { await post("/api/admin/demo", { on: d.v === "1" }).catch(() => {}); settings(); }
  else if (i === "toLogin") location.href = "/";
  else if (i === "pwCh") pwSheet();
  else if (i === "pwGo") { const a = $("pw0").value, n = $("pw1").value; if (n.length < 10) { $("aerr").textContent = "סיסמה של 10 תווים לפחות"; return; } try { await auth("/api/auth/change-password", { currentPassword: a, newPassword: n, revokeOtherSessions: true }); show("נשמר", `<p>הסיסמה החדשה בתוקף.</p><button class="more" id="bk">חזרה להגדרות</button>`); } catch (er) { $("aerr").textContent = er.status === 400 || er.status === 401 ? "הסיסמה הנוכחית לא נכונה" : er.message; } }
  else if (i === "accMk") accountSheet();
  else if (i === "amk") claim(KEY, $("aem").value.trim(), $("apw").value, $("aerr"));
  else if (d.rv) show("להסיר את הגישה?", `<p>${esc(d.rv)} כבר לא יוכל להיכנס, וגם מה שמחובר דרכו יפסיק. אי אפשר לבטל את זה, אבל אפשר להזמין שוב.</p><button class="go" data-rvy="${esc(d.rv)}" style="background:var(--down)">הסרת הגישה</button><button class="more" id="bk">ביטול</button>`);
  else if (d.rvy) { await call(`/api/admin/keys/${encodeURIComponent(d.rvy)}`, { method: "DELETE" }).catch(() => {}); settings(); }
  else if (i === "clr") { S.sel = []; rg(); }
  else if (i === "clrg") { S.g = ""; await loadRows().catch(() => {}); draw(); }
  else if (i === "moreRows") { await loadRows(true).catch(() => {}); $("tb").innerHTML = tbody(); }
  else if (i === "gear" || i === "bk") settings();
  else if (i === "out") show("להתנתק?", `<p class="note">כדי להיכנס שוב צריך את המייל והסיסמה.</p><button class="go" id="outy">התנתקות</button><button class="more" id="bk">ביטול</button>`);
  else if (i === "outy") { await auth("/api/auth/sign-out", {}).catch(() => {}); forgetKey(); shut(); $("key").value = ""; showLogin(""); }
  else if (i === "copy" || i === "copyMcp") { try { await navigator.clipboard.writeText($(i === "copy" ? "newKey" : "mcpUrl").textContent); b.textContent = "הועתק"; } catch { b.textContent = "אפשר לסמן ולהעתיק"; } }
  else if (i === "save") save();
  else if (i === "undo") undo();
  else if (i === "fx") fixedSheet();
  else if (i === "oddt") { S.oddOpen = !S.oddOpen; const t = T(); const el = b.closest(".oddc"); if (el) el.outerHTML = odd(t); }
  else if (i === "inv") investSheet();
  else if (i === "x" || i === "x2" || i === "veil") shut();
});
let qt = null;
document.addEventListener("input", (e) => {
  if (e.target.id !== "q") return;
  clearTimeout(qt);
  qt = setTimeout(async () => { S.q = e.target.value.trim(); await loadRows().catch(() => {}); $("tb").innerHTML = tbody(); $("cnt").textContent = countText(); }, 250);
});
addEventListener("keydown", (e) => { if (e.key === "Escape") shut(); else if (e.key === "Enter" && e.target.matches?.("tr[data-e]")) edit(e.target.dataset.e); });
// A sheet closes by dragging it down from its top edge only.
let y0 = null;
const grab = $("grab"), sheet = $("sheet");
grab.onpointerdown = (e) => { if (e.target.closest("button")) return; y0 = e.clientY; grab.setPointerCapture(e.pointerId); sheet.style.transition = "none"; };
grab.onpointermove = (e) => { if (y0 !== null) sheet.style.transform = `translateY(${Math.max(0, e.clientY - y0)}px)`; };
grab.onpointerup = grab.onpointercancel = (e) => { if (y0 === null) return; const m = e.clientY - y0; y0 = null; sheet.style.transition = ""; sheet.style.transform = ""; if (m > 90) shut(); };

// ---------- pull to refresh ----------
(() => {
  const ind = document.createElement("div");
  ind.id = "ptr"; ind.setAttribute("aria-hidden", "true"); ind.innerHTML = svg("refresh-cw");
  document.body.appendChild(ind);
  let s0 = null, dy = 0, busy = false;
  const pull = (d) => { ind.style.transform = `translate(-50%,${d - 50}px) rotate(${d * 4}deg)`; ind.style.opacity = String(Math.min(1, d / 50)); };
  const reset = () => { ind.classList.remove("spin"); ind.style.transition = "transform .25s, opacity .25s"; pull(0); setTimeout(() => (ind.style.transition = ""), 260); };
  const ready = () => !busy && !isOpen() && window.scrollY <= 0 && KEY && !$("app").classList.contains("hide");
  addEventListener("touchstart", (e) => { s0 = ready() && e.touches.length === 1 ? e.touches[0].clientY : null; dy = 0; }, { passive: true });
  addEventListener("touchmove", (e) => { if (s0 === null) return; dy = e.touches[0].clientY - s0; if (dy <= 0 || scrollY > 0) { pull(0); return; } pull(Math.min(90, dy * 0.5)); if (dy > 8 && e.cancelable) e.preventDefault(); }, { passive: false });
  addEventListener("touchend", async () => {
    if (s0 === null) return; s0 = null;
    if (dy * 0.5 < 60) { reset(); return; }
    busy = true; pull(60); ind.classList.add("spin");
    try { const v = await fetch("/version", { cache: "no-store" }).then((r) => r.json()).catch(() => ({})); if (v.home && PAGE_VERSION && v.home !== PAGE_VERSION) return location.reload(); TR.clear(); ROWS = null; MON = null; CATS = null; await Promise.all([prepare(), loadPortfolio(true)]); draw(); } catch { /* keep what is on screen */ } finally { busy = false; reset(); }
  });
})();

// ---------- the glass menu ----------
// The menu's refraction is a web component that draws with WebGL. Without WebGL, when the person
// asked for less transparency or motion, or when the script fails or is slow, the menu keeps a plain
// blurred surface instead (the "noglass" class).
function initGlass() {
  const lg = document.querySelector("nav liquid-glass");
  if (!lg || initGlass.done) return;
  initGlass.done = true;
  const plain = () => { document.documentElement.classList.add("noglass"); lg.remove(); };
  if (reduced || matchMedia("(prefers-reduced-transparency: reduce)").matches || matchMedia("(prefers-contrast: more)").matches) return plain();
  try { const c = document.createElement("canvas"); if (!c.getContext("webgl")) return plain(); } catch { return plain(); }
  addEventListener("error", (e) => { if (String(e.filename || "").includes("/glass.js")) plain(); });
  addEventListener("unhandledrejection", (e) => { if (String((e.reason && e.reason.stack) || "").includes("/glass.js")) plain(); });
  import("/glass.js").catch(plain);
  setTimeout(() => { if (!customElements.get("liquid-glass")) plain(); }, 5000);
}

// A page left open keeps its old code until reloaded: when it comes back and the server has a newer page, load it.
const PAGE_VERSION = (document.querySelector('meta[name="app-version"]') || {}).content || "";
document.addEventListener("visibilitychange", async () => {
  if (document.visibilityState !== "visible" || !PAGE_VERSION || isOpen()) return;
  try { const v = await fetch("/version", { cache: "no-store" }).then((r) => r.json()); if (v.home && v.home !== PAGE_VERSION) location.reload(); } catch { /* offline */ }
});

if (DEMO) { document.body.classList.add("demo"); $("demoBar").classList.remove("hide"); start(""); }
else start(stored());
