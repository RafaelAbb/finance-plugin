(() => {
"use strict";
// ---------- helpers ----------
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fmt = (n) => Math.abs(Math.round(n)).toLocaleString("he-IL");
const ils = (agorot) => (agorot < 0 ? "−" : "") + "₪" + fmt(agorot / 100); // ledger money is in agorot
const ilsS = (shekels) => (shekels < 0 ? "−" : "") + "₪" + fmt(shekels); // investments are in shekels
const sign = (agorot) => (agorot > 0 ? "+" : agorot < 0 ? "−" : "") + "₪" + fmt(agorot / 100);
const signS = (shekels) => (shekels > 0 ? "+" : shekels < 0 ? "−" : "") + "₪" + fmt(shekels);
const pct = (v) => (v == null ? "—" : (v > 0 ? "+" : "") + Number(v).toFixed(1) + "%");
// Dates as people write them: 1.1 for day and month, 1.1.2027 with the year.
const dm = (d) => (d ? Number(d.slice(8, 10)) + "." + Number(d.slice(5, 7)) : "");
const dmy = (d) => (d ? dm(d) + "." + d.slice(0, 4) : "");
const my = (m) => (m ? Number(m.slice(5, 7)) + "." + m.slice(0, 4) : "");
const C = ["var(--blue)", "var(--violet)", "var(--amber)", "var(--teal)", "var(--pink)", "var(--muted)"];
// Each category's fixed colour and icon, kept by the server (GET /api/category-styles). Until the
// map loads, and for a name it doesn't have, a stable colour from the same palette.
let CS = { styles: {}, palette: ["#2563eb", "#65a30d", "#c026d3", "#0d9488", "#7c3aed", "#16a34a", "#db2777", "#0891b2"] };
const csHash = (t) => { let h = 2166136261; for (const ch of String(t)) h = Math.imul(h ^ ch.codePointAt(0), 16777619) >>> 0; return h; };
const catColor = (cat) => (CS.styles[cat] && CS.styles[cat].color) || CS.palette[csHash(cat) % CS.palette.length];
const catIconName = (cat) => (CS.styles[cat] && CS.styles[cat].icon) || "tag";
// A round badge: the category's colour behind a white icon; the name always goes beside it.
const catIcon = (cat, size = 28) => `<span class="cico" style="--c:${catColor(cat)};width:${size}px;height:${size}px" aria-hidden="true"><svg viewBox="0 0 24 24" width="${Math.round(size * 0.58)}" height="${Math.round(size * 0.58)}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${(typeof CAT_ICONS !== "undefined" && CAT_ICONS[catIconName(cat)]) || ""}</svg></span>`;
const html = (s) => { const t = document.createElement("template"); t.innerHTML = s.trim(); return t.content.firstChild; };
const safeLink = (u) => (/^https:\/\/[^\s"'<>]+$/.test(String(u || "")) ? String(u) : null);
// Server reasons are written for connected tools (in English); the page shows its own Hebrew text.
const heReason = (r, fallback) => (r && /[\u0590-\u05FF]/.test(r) ? r : fallback);
const daysBetween = (a, b) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 864e5);
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
function countUp(n, to, f, ms = 1000) {
  if (reduced) { n.textContent = f(to); return; }
  const s = performance.now();
  const st = (t) => { const k = Math.min(1, (t - s) / ms), e = 1 - Math.pow(1 - k, 3); n.textContent = f(to * e); if (k < 1) requestAnimationFrame(st); };
  requestAnimationFrame(st);
}
function line(vals, W = 300, H = 70, pad = 6) {
  if (vals.length < 2) vals = [vals[0] ?? 0, vals[0] ?? 0];
  const lo = Math.min(...vals), hi = Math.max(...vals), sp = hi - lo || 1;
  return vals.map((v, i) => [pad + (i * (W - 2 * pad)) / (vals.length - 1), H - pad - ((v - lo) / sp) * (H - 2 * pad)]);
}
const path = (xy) => xy.map(([x, y], i) => (i ? "L" : "M") + x.toFixed(1) + " " + y.toFixed(1)).join(" ");
function md(text) {
  return esc(text)
    .split("\n")
    .map((l) => l
      .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
      .replace(/_(.+?)_/g, "<i>$1</i>")
      .replace(/\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g, (m, t, u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${t}</a>`)
      .replace(/^- (.*)$/, "• $1"))
    .join("<br>");
}

// ---------- sign-in and data ----------
const stored = () => localStorage.getItem("finance_key") || sessionStorage.getItem("finance_key") || "";
let KEY = "";
let ME = { name: "", scopes: [] };
async function call(path, opts = {}) {
  // A signed-in account (the browser's session) or, from an older version, a saved key.
  const res = await fetch(path, { ...opts, credentials: "same-origin", headers: { ...(KEY ? { authorization: "Bearer " + KEY } : {}), ...(opts.body ? { "content-type": "application/json" } : {}) } });
  const body = await res.json().catch(() => ({}));
  if (res.status === 401) throw Object.assign(new Error("המפתח לא מוכר, פג או בוטל"), { auth: true });
  if (res.status === 403) throw Object.assign(new Error(body.error || "למפתח הזה אין הרשאה"), { forbidden: true });
  if (res.status === 429) throw Object.assign(new Error("יותר מדי ניסיונות. אפשר לנסות שוב בעוד כמה דקות"), { auth: true });
  if (!res.ok) throw new Error(body.error || "שגיאה " + res.status);
  return body;
}
function showLogin(message) {
  $("#app").classList.add("hide"); $("#nav").classList.add("hide"); $("#login").classList.remove("hide");
  $("#err").textContent = message || "";
  setTimeout(() => $("#key").focus(), 50);
}
async function start(key) {
  KEY = key;
  $("#login").classList.add("hide"); $("#app").classList.remove("hide"); $("#nav").classList.remove("hide");
  try {
    const [me, D, cs] = await Promise.all([call("/api/whoami"), call("/api/overview"), call("/api/category-styles").catch(() => null)]);
    if (cs && cs.styles) CS = cs;
    ME = me;
    $("#cards").textContent = "";
    render(D);
  } catch (e) {
    // People sign in on the main page, with their email and password.
    if (e.auth || e.forbidden) { localStorage.removeItem("finance_key"); sessionStorage.removeItem("finance_key"); location.href = "/"; }
    else $("#cards").innerHTML = `<article class="card empty" style="opacity:1;transform:none">לא הצלחתי לטעון את הנתונים: ${esc(e.message)}</article>`;
  }
}
$("#go").addEventListener("click", () => {
  const key = $("#key").value.trim();
  if (!key) return showLogin("צריך להדביק מפתח");
  ($("#remember").checked ? localStorage : sessionStorage).setItem("finance_key", key);
  start(key);
});
$("#key").addEventListener("keydown", (e) => { if (e.key === "Enter") $("#go").click(); });

// ---------- explanations ----------
const INFO = {
  pace: "כמה מהתקציב החודשי כבר יצא. הקו הדק מראה כמה מהחודש עבר. אם החלק שיצא מהתקציב קטן מהחלק של החודש שעבר, אתם בקצב טוב. אם הוא גדול ממנו, אתם מוציאים מהר מהתקציב.",
  save: "כמה מההכנסות נשאר אחרי ההוצאות, מתחילת החודש. באמצע החודש המספר יכול להטעות אם המשכורת או חיוב הכרטיס עוד לא הגיעו, ולכן החודש המלא האחרון מוצג לידו. קניית ניירות ערך והעברות בין חשבונות לא נחשבות הוצאה.",
  worth: "כל הכסף בחשבונות ועוד שווי ההשקעות. המספר הוא השינוי מול לפני שבוע. הטבעת מתמלאת לפי מספר השבועות מתוך 8 האחרונים שבהם השווי עלה: טבעת מלאה = עלה בכל 8 השבועות.",
  ahead: "תחזית ליתרת הבנק מהיום ועד 30 יום קדימה, מהיתרה ביום האחרון שיש לו נתונים: החיובים הקבועים מהבנק, חיובי האשראי הצפויים (השורות הידועות בפירוט, או הממוצע כשהפירוט עוד לא שלם) והכנסות שהגיעו בכל אחד משלושת החודשים האחרונים. הכנסה פחות קבועה מוצגת בנפרד ולא נכנסת ליתרה.",
  spend: "מתחילת החודש, מול אותם ימים בחודש שעבר, כדי שההשוואה תהיה הוגנת באמצע החודש. קניות בכרטיס נספרות לפי יום הקנייה.",
  remainder: "חלק מחיובי הכרטיס שקובץ האשראי לא מפרט. הוא נספר כהוצאה כדי שהסכום יתאים למה שירד מהבנק.",
  pace: "הקו המלא הוא ההוצאות המשתנות מתחילת החודש, יום אחרי יום. הקו המקווקו הוא קצב אחיד שמגיע לתקציב ההוצאות המשתנות ביום האחרון של החודש. חיובים קבועים (הוראות קבע, משכנתא, הלוואה, מנויים ותשלומים) לא נכנסים לקו, כי הם יורדים בבת אחת ביום ידוע ולא אומרים כלום על הקצב. הם מוצגים בנפרד ומורדים מהתקציב. כשחסרים קבצי כרטיס, הקו נמוך מהאמת והסכום שנשאר גבוה מהאמת.",
  breakdown: "הוצאות או הכנסות לפי קטגוריה בתקופה שבוחרים. הקשה על קטגוריה או על חודש מסננת את כל המספרים, הגרפים והרשימה. הממוצע לחודש מחושב רק על חודשים מלאים, וחודש שחסר בו קובץ כרטיס לא נכנס אליו. קטגוריה שרוב הסכום שלה מחודש אחד מסומנת כחד־פעמית.",
  flow: "הכנסות פחות הוצאות. החזרים מקטינים הוצאה ולא נספרים כהכנסה. החודש הנוכחי הוא מתחילת החודש.",
  inv: "שינוי השוק בשבוע, בלי כסף שהופקד או נמשך, ובלי קפיצה של מחיר שהוזן ידנית אחרי זמן רב בלי עדכון (היא מוצגת בנפרד). מידע בלבד, לא ייעוץ השקעות.",
  news: "ידיעות על ניירות שבתיק, עם מקור ותאריך. מידע בלבד, לא המלצה.",
  goals: "ההתקדמות מחושבת מהיתרה בחשבון, משווי ההשקעות או מהשווי הנקי שמשויכים ליעד.",
  rec: "חיוב שחוזר לפחות 3 פעמים באותו בית עסק ובמרווח קבוע. התייקרות = עלייה של יותר מ-5% מהחיוב הקודם. תשלומים בכרטיס מוצגים בנפרד עם מה שנשאר.",
  ins: "לפי קובץ הר הביטוח האחרון שהועלה. הקובץ מכסה רק את מי שהוריד אותו, ולכן ייתכנו תשלומי ביטוח נוספים מחוץ לו. כפילות אפשרית = אותו סוג כיסוי מיותר ממקור אחד. סיכום בלבד, לא ייעוץ ביטוחי.",
  rent: "שכר הדירה מקטגוריית ההכנסה של הדירה. ההוצאות והתשואה נטו מוצגות רק אחרי שידוע אילו הוצאות שייכות לדירה ומה שוויה.",
  weekly: "הדוח שהשרת בונה אחרי כל העלאה שבועית, או שסוכן מחובר כתב.",
};
const explain = (k) => `<div class="explain">${esc(INFO[k] || "")}</div>`;

// ---------- page ----------
let D = null;
let delay = 0;
const SHEETS = {};

function card(id, tabs, inner, info, extra = "") {
  const c = html(`<article class="card ${extra}" data-tab="${tabs}" data-open="${id}" style="animation-delay:${delay}ms">${inner}</article>`);
  delay += 60;
  if (info) c.querySelector(".top")?.insertAdjacentHTML("beforeend", `<span class="info" data-info="${info}" role="button" aria-label="הסבר">i</span>`);
  $("#cards").appendChild(c);
  return c;
}
function ring(id, frac, color, tick, value, label) {
  const R = 36, L = 2 * Math.PI * R;
  const b = html(`<div class="ringbox" data-open="${id}" role="button"><svg viewBox="0 0 84 84" aria-hidden="true"><circle class="ring-bg" cx="42" cy="42" r="${R}"/>
   <circle class="ring-fg" cx="42" cy="42" r="${R}" stroke="${color}" stroke-dasharray="${L}" stroke-dashoffset="${L}" transform="rotate(-90 42 42)"/>
   ${tick != null ? `<line x1="42" y1="2" x2="42" y2="12" stroke="var(--text)" stroke-width="2" transform="rotate(${tick * 360} 42 42)" opacity=".75"/>` : ""}</svg>
   <div class="v">${value}</div><div class="l">${label}</div></div>`);
  $("#rings").appendChild(b);
  setTimeout(() => (b.querySelector(".ring-fg").style.strokeDashoffset = L * (1 - Math.max(0, Math.min(1, frac || 0)))), 150);
}
const emptyCard = (id, tabs, title, text) =>
  card(id, tabs, `<div class="top"><span>${esc(title)}</span></div><div class="sub" style="margin-top:6px">${esc(text)}</div>`, null, "empty");

function render(data) {
  D = data;
  delay = 0;
  $("#rings").textContent = ""; $("#alerts").textContent = ""; $("#cards").textContent = "";
  const asOf = D.dataUpTo || D.asOf;
  const today = new Date().toISOString().slice(0, 10);
  const stale = D.dataUpTo ? daysBetween(D.dataUpTo, today) > 8 : true;
  // A card statement that stops before the month's last day of data makes the month's spending partial.
  const cov = D.coverage || { missing: [], sources: [], completeUpTo: D.dataUpTo };
  const partial = cov.missing.length > 0;
  const gapNote = partial ? "חסרות קניות בכרטיס: " + cov.missing.map((m) => `${m.account} אחרי ${dm(m.last)}`).join(", ") : "";
  const fullMonths = (D.months || []).filter((m) => !m.partial && (!cov.completeUpTo || m.month + "-28" <= cov.completeUpTo));
  const lastFull = fullMonths.at(-1);
  $("#fresh").textContent = !D.dataUpTo ? "אין נתונים" : partial && cov.completeUpTo ? "נתונים מלאים עד " + dm(cov.completeUpTo) : "נתונים עד " + dm(D.dataUpTo);
  $("#fresh").classList.toggle("stale", stale || partial);
  $("#fresh").setAttribute("data-open", "method");

  const ive = D.incomeVsExpenses, cat = D.expensesByCategory, bud = D.budget;
  const month = asOf.slice(0, 7);
  const mDays = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0)).getUTCDate();
  const monthFrac = Number(asOf.slice(8, 10)) / mDays, monthPct = Math.round(monthFrac * 100);
  const spentPct = bud && bud.budgetTotal ? Math.round((bud.spentTotal / bud.budgetTotal) * 100) : null;
  const vsPrev = cat.totalPrevious > 0 ? ((cat.totalCurrent - cat.totalPrevious) / cat.totalPrevious) * 100 : null;
  const fc = D.forecast;

  // Takeaway: the first rule that matches.
  let take;
  if (stale) take = `הנתונים עד ${esc(dm(D.dataUpTo) || "—")}. העלו את הקבצים של השבוע כדי לעדכן.`;
  else if (partial) take = `הקניות בכרטיס ידועות רק עד <b>${dm(cov.completeUpTo)}</b>, ולכן ההוצאות של החודש חלקיות. העלו את קבצי הכרטיסים כדי לראות את החודש.`;
  else if (fc && fc.lowest && fc.lowest.balance < 0) take = `לפי החיובים הצפויים, היתרה עלולה לרדת מתחת לאפס ב-<b>${dm(fc.lowest.date)}</b>.`;
  else if (spentPct != null && spentPct - monthPct >= 10) take = `הוצאתם <b>${spentPct}%</b> מהתקציב, ועברו רק ${monthPct}% מהחודש.`;
  else if (vsPrev != null) take = `הוצאתם <b>${Math.abs(vsPrev).toFixed(0)}% ${vsPrev < 0 ? "פחות" : "יותר"}</b> מאותם ימים בחודש שעבר, ועברו ${monthPct}% מהחודש.`;
  else take = `עברו ${monthPct}% מהחודש.`;
  $("#takeaway").innerHTML = take;

  // Rings.
  if (partial) ring("pace", 0, "var(--muted)", monthFrac, "חלקי", "חסר פירוט כרטיס");
  else if (spentPct != null) ring("pace", bud.spentTotal / bud.budgetTotal, spentPct <= monthPct ? "var(--green)" : "var(--amber)", monthFrac, spentPct + "%", "מהתקציב");
  else ring("pace", 0, "var(--muted)", monthFrac, "—", "אין תקציב");
  // With a partial month the rate would be far too high, so the last complete month stands in.
  const saveBase = partial ? lastFull : ive;
  const saveRate = saveBase && saveBase.income > 0 ? (saveBase.income - saveBase.expenses) / saveBase.income : null;
  ring("save", saveRate != null ? saveRate / 0.5 : 0, saveRate != null && saveRate >= 0 ? "var(--teal)" : "var(--red)", null,
    saveRate != null ? Math.round(saveRate * 100) + "%" : "—", partial ? (lastFull ? `חיסכון ב-${my(lastFull.month)}, החודש המלא האחרון` : "אין חודש מלא") : "חיסכון מתחילת החודש");
  const nw = D.netWorthWeeks || [];
  const deltas = nw.slice(1).map((p, i) => p.total - nw[i].total);
  const up = deltas.filter((x) => x > 0).length;
  ring("worth", deltas.length ? up / deltas.length : 0, "var(--violet)", null, deltas.length ? sign(deltas.at(-1)) : "—", `שווי השבוע · ${up}/${deltas.length} שבועות בעלייה`);

  // Alerts strip.
  const chips = [];
  for (const a of D.alerts || []) chips.push({ cls: a.severity === "high" ? "red" : "", id: "alert", key: a.key, text: a.title });
  if (partial) chips.unshift({ cls: "red", id: "method", text: "חסרים קבצי כרטיס" });
  if (stale) chips.unshift({ cls: "red", id: "method", text: "הנתונים ישנים" });
  for (const c of chips.slice(0, 12)) $("#alerts").appendChild(html(`<div class="alert ${c.cls}" data-open="${c.id}" ${c.key ? `data-key="${esc(c.key)}"` : ""}>${esc(c.text)}</div>`));

  // 30 days ahead.
  if (fc && fc.points && fc.points.length) {
    const vals = fc.points.map((p) => p.balance);
    const xy = line(vals, 300, 64);
    const low = fc.points.findIndex((p) => p.date === fc.lowest.date);
    card("ahead", "home ahead", `<div class="top"><span>30 הימים הבאים</span></div>
      <div class="big ${fc.lowest.balance < 0 ? "neg" : ""}">${ils(fc.lowest.balance)}</div>
      <div class="sub">היתרה הנמוכה הצפויה בבנק, ב-${dm(fc.lowest.date)}</div>
      <svg viewBox="0 0 300 64" style="width:100%;margin-top:8px" aria-hidden="true"><path class="draw" d="${path(xy)}" fill="none" stroke="var(--blue)" stroke-width="2.5" stroke-linecap="round"/>
      ${low >= 0 ? `<circle cx="${xy[low][0]}" cy="${xy[low][1]}" r="4.5" fill="var(--red)"/>` : ""}</svg>
      ${fc.upcoming.slice(0, 3).map((u) => `<div class="next"><span>${dm(u.date)} · ${esc(u.payee)}</span><span class="${u.amount > 0 ? "pos" : ""}">${sign(u.amount)}</span></div>`).join("")}`, "ahead");
  }

  // Spending this month.
  {
    const rows = cat.rows.filter((r) => r.current > 0);
    const tot = rows.reduce((a, r) => a + r.current, 0) || 1;
    const c = card("spend", "home money", `<div class="top"><span>הוצאות החודש</span></div>
      <div class="big" id="spendBig">₪0</div>
      <div class="sub">${partial ? `<span class="warn">חלקי. ${esc(gapNote)}</span>` : `מתחילת החודש · ${vsPrev != null ? `<span class="${vsPrev <= 0 ? "pos" : "neg"}">${pct(vsPrev)}</span> מול אותם ימים בחודש שעבר` : ""}`}${bud && bud.budgetTotal ? ` · תקציב ${ils(bud.budgetTotal)}` : ""}</div>
      <div class="stack">${rows.map((r) => `<span data-w="${(r.current / tot) * 100}" style="background:${catColor(r.category)}" title="${esc(r.category)}"></span>`).join("")}</div>
      <div class="legend">${rows.slice(0, 4).map((r) => `<div><span class="lg-c">${catIcon(r.category, 20)}${esc(r.category)}</span><span>${ils(r.current)}</span></div>`).join("")}</div>`, "spend");
    countUp(c.querySelector("#spendBig"), cat.totalCurrent, ils);
    setTimeout(() => c.querySelectorAll(".stack span").forEach((s) => (s.style.width = s.dataset.w + "%")), 250);
  }

  // Spending pace: flexible spending day by day against an even pace to the month's flexible budget.
  card("pace", "home money", `<div class="top"><span>קצב הוצאות</span></div><div id="paceMini"><div class="skeleton"></div></div>`, "pace");
  paceMonth = null;
  loadPace().then((p) => { const el = $("#paceMini"); if (el) el.innerHTML = paceMini(p); });

  // Cash flow.
  {
    const ms = (D.months || []).slice(-6);
    const full = (D.months || []).filter((m) => !m.partial).slice(-6);
    const avg = full.length ? full.reduce((a, m) => a + m.net, 0) / full.length : 0;
    const flowNet = partial && lastFull ? lastFull.net : ive.net;
    card("flow", "money", `<div class="top"><span>תזרים</span></div><div class="big ${flowNet >= 0 ? "pos" : "neg"}">${sign(flowNet)}</div>
      <div class="sub">${partial && lastFull ? `נשאר ב-${my(lastFull.month)}, החודש המלא האחרון. החודש הנוכחי חלקי` : "נשאר מתחילת החודש"} · ממוצע ${full.length} חודשים מלאים ${sign(avg)}</div>${flowBars(ms, 88)}`, "flow");
  }

  // Where the money goes: a small donut that opens the full breakdown.
  card("breakdown", "money home", `<div class="top"><span>לאן הולך הכסף</span></div><div id="bdMini"><div class="skeleton"></div></div>`, "breakdown");
  bdState = { kind: "spending", period: null, from: "", to: "", cats: [], month: "", q: "", sort: "date-desc", limit: 10, legendAll: false };
  loadBreakdown().then((d) => {
    const el = $("#bdMini");
    if (!el || !d || d.error) { if (el) el.innerHTML = `<div class="sub">${esc((d && d.error) || "")}</div>`; return; }
    const lbl = PERIODS.find((p) => p[0] === d.period)[1];
    el.innerHTML = `<div style="display:flex;align-items:center;gap:12px">${donut(d.rows, d.total, 110, ils(d.total), lbl)}<div class="legend" style="grid-template-columns:1fr;flex:1">${d.rows.slice(0, 4).map((r) => `<div><span class="lg-c">${catIcon(r.category, 20)}${esc(r.category)}</span><span>${Math.round(r.share)}%</span></div>`).join("")}</div></div>
      <div class="sub">${d.completeMonths.length ? `ממוצע לחודש ${ils(d.monthlyAverage || 0)}` : d.baseline.monthlyAverage != null ? `ממוצע 6 חודשים ${ils(d.baseline.monthlyAverage)}` : ""}</div>`;
  });

  // Net worth.
  {
    const pts = D.netWorth.points || [];
    if (pts.length > 1) {
      const tv = pts.map((p) => p.total), iv = pts.map((p) => p.investments);
      const lo = Math.min(0, ...iv), hi = Math.max(...tv), W = 300, H = 80;
      const X = (i) => 6 + (i * (W - 12)) / (tv.length - 1), Y = (v) => H - 4 - ((v - lo) / (hi - lo || 1)) * (H - 10);
      const top = tv.map((v, i) => [X(i), Y(v)]), inv = iv.map((v, i) => [X(i), Y(v)]);
      const area = (a) => path(a) + ` L ${X(a.length - 1)} ${H} L ${X(0)} ${H} Z`;
      const steps = (D.priceSteps || []).filter((s) => s.date >= pts[0].date);
      const stepMarks = steps.map((s) => {
        const i = pts.findIndex((p) => p.date >= s.date);
        return i >= 0 ? `<circle cx="${X(i)}" cy="${Y(tv[i])}" r="4" fill="var(--amber)"/>` : "";
      }).join("");
      const prev = pts.length > 1 ? tv[tv.length - 1] - tv[tv.length - 2] : 0;
      card("worth", "home wealth", `<div class="top"><span>שווי נקי</span></div><div class="big" id="nwBig">₪0</div>
        <div class="sub"><span class="${prev >= 0 ? "pos" : "neg"}">${sign(prev)}</span> מסוף החודש שעבר · <span class="${tv.at(-1) - tv[0] >= 0 ? "pos" : "neg"}">${sign(tv.at(-1) - tv[0])}</span> ב-${pts.length - 1} חודשים</div>
        <svg viewBox="0 0 ${W} ${H}" style="width:100%;margin-top:8px" aria-hidden="true"><defs><linearGradient id="gv" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--violet)" stop-opacity=".5"/><stop offset="1" stop-color="var(--violet)" stop-opacity="0"/></linearGradient></defs>
        <path d="${area(top)}" fill="url(#gv)"/><path d="${area(inv)}" fill="var(--teal)" opacity=".25"/><path class="draw" d="${path(top)}" fill="none" stroke="var(--violet)" stroke-width="2.5"/>${stepMarks}</svg>
        <div class="sub"><span class="dot" style="background:var(--violet)"></span>סה״כ <span class="dot" style="background:var(--teal);margin-inline-start:10px"></span>מתוכו השקעות${steps.length ? ` <span class="dot" style="background:var(--amber);margin-inline-start:10px"></span>עדכון מחיר ידני, לא עליית שוק` : ""}</div>`, "worth");
      countUp($("#nwBig"), tv.at(-1), ils);
    }
  }

  // Investments.
  {
    const inv = D.investments || {};
    const pf = D.portfolio || {};
    if (inv.available) {
      const ch = (pf.chart || []).slice(-56).filter((_, i, a) => (a.length - 1 - i) % 7 === 0).map((p) => p.value);
      const s = line(ch.length > 1 ? ch : [inv.valueWeekAgo, inv.valueNow], 300, 40);
      const g = inv.gainWeek || 0;
      card("inv", "wealth home", `<div class="top"><span>השקעות</span></div><div class="big" id="invBig">₪0</div>
        <div class="sub"><span class="${g >= 0 ? "pos" : "neg"}">${g >= 0 ? "▲" : "▼"} ${signS(g)} (${pct(inv.gainWeekPct)})</span> שינוי שוק השבוע${pf.holdings ? ` · ${pf.holdings.length} אחזקות` : ""}
        ${inv.priceCatchUp ? `<br><span class="warn">בלי ${ilsS(inv.priceCatchUp)} של עדכון מחיר ידני ישן</span>` : ""}
        ${pf.pricesAsOf ? `<br>המחירים נכונים ל-${(() => { const t = (pf.markets || []).map((m) => m.oldestPriceTime).filter(Boolean).sort()[0]; return t ? esc(fmtTime(t)) : dmy(pf.oldestPriceDate || pf.pricesAsOf); })()}${pf.fx && pf.fx.usd ? ` · דולר ${pf.fx.usd}${pf.fx.date ? ` (${esc(pf.fx.source)}, ${dmy(pf.fx.date)})` : ""}` : ""}` : ""}</div>
        <svg viewBox="0 0 300 40" style="width:100%;margin-top:8px" aria-hidden="true"><path class="draw" d="${path(s)}" fill="none" stroke="var(--green)" stroke-width="2.5"/></svg>`, "inv");
      countUp($("#invBig"), inv.valueNow, ilsS);
    } else emptyCard("inv", "wealth", "השקעות", heReason(inv.reason, "אין עדיין נתוני השקעות. הם מגיעים ממערכת ההשקעות של השרת."));
  }

  // Weekly report.
  if (D.latestWeekly) {
    card("weekly", "home ahead", `<div class="top"><span>הדוח השבועי</span></div><div class="sub" style="margin-top:6px">${esc(D.latestWeekly.title)} · נשמר ${dm(D.latestWeekly.createdAt.slice(0, 10))}</div>`, "weekly");
  }

  // Goals.
  if (D.goals && D.goals.available) {
    card("goals", "ahead", `<div class="top"><span>יעדים</span></div>${D.goals.goals.slice(0, 3).map((g, i) => `<div class="goal"><div class="next" style="border:0;padding:0"><span>${esc(g.name)}</span><span>${ilsS(g.currentValue)} / ${ilsS(g.target)}</span></div>
      <div class="bar"><span data-w="${g.progressPct}" style="background:${i ? "var(--pink)" : "var(--teal)"}"></span></div></div>`).join("")}`, "goals");
    setTimeout(() => document.querySelectorAll(".goal .bar span").forEach((s) => (s.style.width = s.dataset.w + "%")), 300);
  } else emptyCard("goals", "ahead", "יעדים", "אין עדיין יעדי חיסכון. אפשר לבקש יעד בצ׳אט, עם סכום ותאריך, והוא יופיע כאן.");

  // Recurring.
  if (D.recurring) {
    const rec = D.recurring.items.filter((r) => r.kind === "recurring");
    const rose = rec.filter((r) => r.increased).length;
    card("rec", "money ahead", `<div class="top"><span>חיובים קבועים</span></div><div class="big">${ils(D.recurring.monthlyTotal)}</div>
      <div class="sub">בחודש · ${rec.length} חיובים${rose ? ` <span class="badge">${rose} התייקרו</span>` : ""}${D.recurring.installmentsMonthly ? ` · תשלומים ${ils(D.recurring.installmentsMonthly)}` : ""}</div>`, "rec");
  }

  // Insurance and pension.
  {
    const ins = D.insurance || {};
    if (ins.available) {
      card("ins", "wealth", `<div class="top"><span>ביטוח ופנסיה</span></div><div class="big">${ils(ins.monthlyTotal)}</div>
        <div class="sub">בחודש לפי קובץ הר הביטוח (${ins.insuredPeople === 1 ? "מבוטח אחד" : `${ins.insuredPeople} מבוטחים`}) · ${ins.coverages} כיסויים${ins.possibleOverlaps && ins.possibleOverlaps.length ? ` · <span class="warn">${ins.possibleOverlaps.length} כפילויות אפשריות</span>` : ""}
        ${D.pension && D.pension.available ? `<br>פנסיה וחיסכון: ${ilsS(D.pension.totalBalance)}, דמי ניהול ${ilsS(D.pension.yearlyFees)} בשנה` : "<br>פנסיה: עוד לא הוזנו נתונים"}</div>`, "ins");
    } else emptyCard("ins", "wealth", "ביטוח ופנסיה", "אין עדיין נתוני ביטוח. העלו את קובץ הר הביטוח בדף ההעלאה.");
  }

  // Rental.
  if (D.rental && D.rental.available) {
    const r = D.rental;
    card("rent", "wealth", `<div class="top"><span>הדירה המושכרת</span></div><div class="big">${ils(r.rent12 / 12)}</div>
      <div class="sub">שכר דירה בחודש, ממוצע 12 חודשים${r.netYieldPct != null ? ` · תשואה נטו ${r.netYieldPct}%` : r.missing.length ? ` · נטו ותשואה: חסר מידע` : ""}</div>`, "rent");
  }

  applyTab(currentTab);
}

function flowBars(ms, H) {
  if (!ms.length) return "";
  const max = Math.max(...ms.flatMap((m) => [m.income, m.expenses]), 1), gap = 300 / ms.length, bw = Math.min(18, gap / 2 - 3);
  return `<svg viewBox="0 0 300 ${H}" style="width:100%;margin-top:8px" aria-hidden="true">${ms.map((m, i) => {
    const x = 6 + i * gap, hi = (m.income / max) * (H - 26), he = (m.expenses / max) * (H - 26);
    return `<rect x="${x}" y="${H - 18 - hi}" width="${bw}" height="${hi}" rx="4" fill="var(--green)" opacity=".85"/><rect x="${x + bw + 2}" y="${H - 18 - he}" width="${bw}" height="${he}" rx="4" fill="var(--red)" opacity="${m.partial ? 0.45 : 0.75}"/><text x="${x + bw}" y="${H - 4}" text-anchor="middle">${esc(m.month.length === 4 ? m.month : Number(m.month.slice(5, 7)) + "." + m.month.slice(2, 4))}</text>`;
  }).join("")}</svg>`;
}

// ---------- spending pace ----------
let paceMonth = null, paceData = null;
async function loadPace() {
  paceData = await call("/api/pace" + (paceMonth ? `?month=${paceMonth}` : "")).catch((e) => ({ error: e.message }));
  return paceData;
}
// The pace chart: solid line = flexible spending so far, dashed = the even pace to the budget.
function paceChart(p, H = 90, big = false) {
  const W = 300, n = p.daysInMonth, top = Math.max(p.flexibleBudget, ...p.days.map((d) => d.spent || 0), 1);
  const X = (d) => 6 + ((d - 1) * (W - 12)) / Math.max(1, n - 1), Y = (v) => H - 6 - (v / top) * (H - 16);
  const plan = p.days.map((d) => [X(d.day), Y(d.plan)]);
  const act = p.days.filter((d) => d.spent != null).map((d) => [X(d.day), Y(d.spent)]);
  const last = act[act.length - 1];
  const col = paceColor(p);
  const area = act.length ? path(act) + ` L ${last[0]} ${H - 6} L ${act[0][0]} ${H - 6} Z` : "";
  const ticks = big ? [1, 8, 15, 22, n].map((d) => `<text x="${X(d)}" y="${H + 10}" text-anchor="middle">${d}</text>`).join("") : "";
  return `<svg viewBox="0 0 ${W} ${H + (big ? 14 : 0)}" style="width:100%;display:block;margin-top:8px" aria-hidden="true">
    <defs><linearGradient id="paceG${big ? "b" : "s"}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${col}" stop-opacity=".35"/><stop offset="1" stop-color="${col}" stop-opacity="0"/></linearGradient></defs>
    <path d="${path(plan)}" fill="none" stroke="var(--muted)" stroke-width="1.5" stroke-dasharray="4 4" opacity=".8"/>
    ${act.length > 1 ? `<path d="${area}" fill="url(#paceG${big ? "b" : "s"})"/><path class="draw" d="${path(act)}" fill="none" stroke="${col}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>` : ""}
    ${last ? `<circle cx="${last[0]}" cy="${last[1]}" r="4" fill="${col}"/>` : ""}${ticks}</svg>`;
}
const paceColor = (p) => (p.partial ? "var(--amber)" : p.flexibleSpent > p.plannedByNow ? "var(--red)" : "var(--green)");
const paceDone = (p) => p.upTo === `${p.month}-${String(p.daysInMonth).padStart(2, "0")}`;
function paceHead(p, short = false) {
  if (!p || p.error) return `<div class="sub">${esc((p && p.error) || "")}</div>`;
  const leftNow = p.leftAfterPlanned ?? p.leftToSpend;
  const over = leftNow < 0;
  const past = paceDone(p);
  const label = over ? (past ? "חרגתם ב-" : "כבר חרגתם ב-") : past ? "נשאר בסוף החודש" : "נשאר להוציא החודש";
  const pace = p.aheadBy > 0 ? `מהר מהקצב ב-${ils(p.aheadBy)}` : `לאט מהקצב ב-${ils(-p.aheadBy)}`;
  return `<div class="pace-l">${label}</div><div class="big ${over ? "neg" : ""}">${ils(Math.abs(leftNow))}</div>${p.planned && p.planned.total ? `<div class="sub">אחרי הוצאות מתוכננות של ${ils(p.planned.total)}</div>` : ""}
    <div class="sub">${p.partial ? `<span class="warn">${short ? "חלקי: חסרים קבצי כרטיס, ולכן הסכום גבוה מהאמת" : `חלקי: ${esc(p.partialNote || "")}. בגלל זה ההוצאות נמוכות מהאמת והסכום שנשאר גבוה מהאמת.`}</span>` : `${pace} · מתוך ${ils(p.flexibleBudget)} להוצאות משתנות`}</div>`;
}
function paceMini(p) {
  if (!p || p.error) return paceHead(p);
  return `${paceHead(p, true)}${paceChart(p)}<div class="legend" style="grid-template-columns:1fr 1fr"><div><span><span class="dot" style="background:${paceColor(p)}"></span>בפועל</span><span>${ils(p.flexibleSpent)}</span></div><div><span><span class="dot" style="background:var(--muted)"></span>קצב מתוכנן</span><span>${ils(p.plannedByNow)}</span></div></div>`;
}
function paceBody(p) {
  if (!p || p.error) return paceHead(p);
  const cur = new Date().toISOString().slice(0, 7);
  const prevM = (() => { const [y, m] = cur.split("-").map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`; })();
  const months = [[null, "החודש"], [prevM, "חודש שעבר"]];
  const fx = p.fixed;
  return `<div class="chips">${months.map(([k, l]) => `<button data-pacem="${k || ""}" class="${(paceMonth || "") === (k || "") ? "on" : ""}">${l}</button>`).join("")}</div>
    <div class="sub" style="margin:-4px 0 8px">${my(p.month)}${p.upTo.slice(8) !== String(p.daysInMonth) ? ` · עד ${dmy(p.upTo)}` : ""}</div>
    ${paceHead(p)}${paceChart(p, 150, true)}
    <div class="row"><span>${paceDone(p) ? "הוצאות משתנות בחודש" : "הוצאות משתנות עד עכשיו"}</span><b>${ils(p.flexibleSpent)}</b></div>
    ${paceDone(p) ? "" : `<div class="row"><span>לפי הקצב היה אמור לצאת עד ${dm(p.upTo)}</span><b>${ils(p.plannedByNow)}</b></div>`}
    <div class="row"><span>${p.planBasis === "budget" ? "תקציב החודש" : `ממוצע ${p.averageMonths} חודשים מלאים`}</span><b>${p.planBasis === "budget" ? ils(p.budget) : ils(p.flexibleBudget)}</b></div>
    ${p.planBasis === "budget" ? `<div class="row"><span>פחות חיובים קבועים צפויים</span><b>${ils(fx.expected)}</b></div><div class="row"><span>להוצאות משתנות</span><b>${ils(p.flexibleBudget)}</b></div>` : ""}
    ${(() => { const done = fx.items.filter((x) => x.charged).reduce((a, x) => a + x.amount, 0), left = fx.expected - done; return `<div class="sub" style="margin-top:14px">חיובים קבועים החודש: ${ils(done)} ירדו${left > 0 ? `, עוד ${ils(left)} צפויים` : ""}</div>`; })()}
    ${fx.items.map((x) => `<div class="row"><span class="n">${esc(x.payee)}<small>${esc(x.category || "")}${x.date ? ` · ${x.charged ? "" : "צפוי "}${dm(x.date)}` : ""}${x.insteadOf ? ` · במקום ${esc(x.insteadOf)}` : ""}${x.billedEarlier ? " · תשלום מקנייה קודמת" : ""}</small></span><b class="${x.charged ? "" : "sub"}">${ils(x.amount)}</b></div>`).join("") || `<p class="sub">לא נמצאו חיובים קבועים.</p>`}
    <div class="pl-h">אפשר להרשות?</div>
    <div class="afford"><input id="afAmt" class="search" type="number" min="1" inputmode="decimal" placeholder="סכום ב-₪"><select id="afCat" class="search"><option value="">בלי קטגוריה</option>${((D.budget && D.budget.rows) || []).map((r) => `<option>${esc(r.category)}</option>`).join("")}</select><input id="afDate" class="search" type="date" value="${new Date().toISOString().slice(0, 10)}"><button id="afGo" class="small-btn">בדיקה</button></div>
    <div id="afOut"></div>
    <div class="pl-h">הוצאות מתוכננות</div><div id="plannedBox"><div class="skeleton"></div></div>
    ${explain("pace")}`;
}
async function plannedBox() {
  const d = await call("/api/planned").catch((e) => ({ error: e.message }));
  if (!d || d.error) return `<p class="sub">${esc((d && d.error) || "")}</p>`;
  const canEdit = ME.scopes.includes("categorize");
  const show = d.items.filter((x) => x.status === "suggested" || x.status === "confirmed" || x.status === "done").filter((x) => x.date >= new Date(Date.now() - 31 * 864e5).toISOString().slice(0, 10));
  const st = { suggested: "מחכה לסכום", confirmed: "אושר", done: "שולם" };
  return `<div class="sub">${d.calendarCheckedAt ? `היומן נבדק לאחרונה ב-${dmy(d.calendarCheckedAt.slice(0, 10))}` : "היומן עוד לא נבדק"}${d.openTotal ? ` · מאושרות ועוד לא שולמו ${ils(d.openTotal)}` : ""}</div>
    ${show.map((x) => `<div class="row">${x.category ? catIcon(x.category, 30) : ""}<span class="n">${esc(x.title)}<small>${dmy(x.date)}${x.category ? ` · ${esc(x.category)}` : ""} · ${st[x.status]}${x.status === "suggested" ? (x.suggestedAmount ? ` · לפי הוצאות דומות ${ils(x.suggestedAmount)}` : " · אין הוצאה דומה בעבר") : ""}</small>
      ${x.status === "suggested" && canEdit ? `<span class="pl-act"><input type="number" min="1" inputmode="decimal" class="search pl-amt" data-plamt="${x.id}" value="${x.suggestedAmount ? Math.round(x.suggestedAmount / 100) : ""}" placeholder="₪"><button class="small-btn" data-plok="${x.id}">אישור</button><button class="small-btn ghost" data-plno="${x.id}">דילוג</button></span>` : ""}</span>
      ${x.status !== "suggested" ? `<b class="${x.status === "done" ? "sub" : ""}">${ils(x.amount || 0)}</b>` : ""}</div>`).join("") || `<p class="sub">אין הוצאות מתוכננות. סוכן עם גישה ליומן יכול להציע אותן, ושום סכום לא נספר עד שמאשרים אותו.</p>`}`;
}
function affordOut(r) {
  if (!r || r.error) return `<p class="sub neg">${esc((r && r.error) || "")}</p>`;
  const head = { fits: ["pos", "כן, זה נכנס"], tight: ["warn", "נכנס בחודש, אבל חורג מתקציב הקטגוריה"], "doesnt-fit": ["neg", "זה לא נכנס החודש"] }[r.verdict];
  return `<div class="afford-r"><div class="${head[0]}" style="font-weight:800">${head[1]}</div>
    <div class="row"><span>נשאר לפני</span><b>${ils(r.leftBefore)}</b></div><div class="row"><span>נשאר אחרי</span><b class="${r.leftAfter < 0 ? "neg" : ""}">${ils(r.leftAfter)}</b></div>
    ${r.category_ ? `<div class="row"><span>תקציב ${esc(r.category)} אחרי</span><b class="${r.category_.leftAfter < 0 ? "neg" : ""}">${ils(r.category_.leftAfter)}</b></div>` : ""}
    ${r.cutFrom.length ? `<div class="sub" style="margin-top:8px">אפשר לקחת מ:</div>${r.cutFrom.map((c) => `<div class="row">${catIcon(c.category, 24)}<span class="n">${esc(c.category)}<small> · יש מקום ${ils(c.room)}</small></span><b>${ils(c.cut)}</b></div>`).join("")}` : ""}
    ${r.bankLowAfter ? `<div class="row"><span>היתרה הנמוכה בבנק אחרי זה (${dm(r.bankLowAfter.date)})</span><b class="${r.bankLowAfter.balance < 0 ? "neg" : ""}">${ils(r.bankLowAfter.balance)}</b></div>` : ""}
    ${r.notes.map((n) => `<div class="sub warn">${esc(n)}</div>`).join("")}</div>`;
}
function wirePace() {
  const b = $("#paceBody");
  if (!b) return;
  b.querySelectorAll("[data-pacem]").forEach((x) => (x.onclick = async () => { paceMonth = x.dataset.pacem || null; b.innerHTML = `<div class="skeleton"></div>`; b.innerHTML = paceBody(await loadPace()); wirePace(); }));
  const box = b.querySelector("#plannedBox");
  const fillPlanned = async () => {
    box.innerHTML = await plannedBox();
    const act = async (id, body) => { try { await call(`/api/planned/${id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); paceData = null; b.innerHTML = paceBody(await loadPace()); wirePace(); } catch (e) { box.insertAdjacentHTML("beforeend", `<p class="sub neg">${esc(e.message)}</p>`); } };
    box.querySelectorAll("[data-plok]").forEach((x) => (x.onclick = () => { const v = Number(box.querySelector(`[data-plamt="${x.dataset.plok}"]`).value); if (v > 0) act(x.dataset.plok, { status: "confirmed", amount: v }); }));
    box.querySelectorAll("[data-plno]").forEach((x) => (x.onclick = () => act(x.dataset.plno, { status: "dismissed" })));
  };
  if (box) fillPlanned();
  const go = b.querySelector("#afGo");
  if (go) go.onclick = async () => {
    const amt = Number(b.querySelector("#afAmt").value);
    const out = b.querySelector("#afOut");
    if (!(amt > 0)) { out.innerHTML = `<p class="sub">צריך סכום.</p>`; return; }
    out.innerHTML = `<div class="skeleton"></div>`;
    const q = new URLSearchParams({ amount: String(amt) });
    const cat = b.querySelector("#afCat").value, dt = b.querySelector("#afDate").value;
    if (cat) q.set("category", cat);
    if (dt) q.set("date", dt);
    out.innerHTML = affordOut(await call("/api/afford?" + q).catch((e) => ({ error: e.message })));
  };
}

// ---------- spending and income by category ----------
const PERIODS = [["this-month", "החודש"], ["last-month", "חודש שעבר"], ["3m", "3 חודשים"], ["6m", "6 חודשים"], ["12m", "שנה"], ["all", "הכל"], ["custom", "טווח"]];
let bdState = { kind: "spending", period: null, from: "", to: "", cats: [], month: "", q: "", sort: "date-desc", limit: 10, legendAll: false };
let bdData = null;
const defaultPeriod = () => (D && D.coverage && D.coverage.missing.length ? "3m" : "this-month");
// The donut shows the eight biggest categories in their own colours and the rest together, in gray, as "אחר".
const BD_TOP = 8, BD_REST = "#8b95b5", BD_OTHER = "__other";

// A donut of the top slices plus "other"; the slices add up to the total (used by the small card).
function donut(rows, total, size = 150, labelTop = "", labelBottom = "") {
  if (!total) return `<p class="sub">אין סכומים בתקופה הזו.</p>`;
  const top = rows.slice(0, 6), rest = rows.slice(6).reduce((a, r) => a + r.amount, 0);
  const slices = top.map((r) => ({ v: r.amount, c: catColor(r.category) })).concat(rest > 0 ? [{ v: rest, c: BD_REST }] : []);
  const R = 52, L = 2 * Math.PI * R;
  let off = 0;
  const arcs = slices.map((x) => {
    const len = (x.v / total) * L;
    const a = `<circle cx="70" cy="70" r="${R}" fill="none" stroke="${x.c}" stroke-width="18" stroke-dasharray="${Math.max(0, len - 1.5)} ${L}" stroke-dashoffset="${-off}" transform="rotate(-90 70 70)"/>`;
    off += len;
    return a;
  }).join("");
  return `<svg viewBox="0 0 140 140" style="width:${size}px;height:${size}px;display:block;margin:6px auto" aria-hidden="true"><circle cx="70" cy="70" r="${R}" fill="none" stroke="var(--card2)" stroke-width="18"/>${arcs}
    <text x="70" y="66" text-anchor="middle" style="font-size:15px;font-weight:700;fill:var(--text)">${esc(labelTop)}</text><text x="70" y="84" text-anchor="middle" style="font-size:9px;fill:var(--muted)">${esc(labelBottom)}</text></svg>`;
}
async function loadBreakdown(withTx = false) {
  if (!bdState.period) bdState.period = defaultPeriod();
  const q = new URLSearchParams({ kind: bdState.kind, period: bdState.period });
  if (bdState.period === "custom") { if (bdState.from) q.set("from", bdState.from); if (bdState.to) q.set("to", bdState.to); }
  if (withTx) q.set("tx", "1");
  bdData = await call("/api/breakdown?" + q.toString()).catch((e) => ({ error: e.message }));
  return bdData;
}

// Everything below is worked out in the page from the period's transactions, which add up to the
// server's figures: a filter by category or month recalculates every number, bar and row.
// A category's colour is its own everywhere, whatever its rank or month.
function bdColor(_d, cat) { return catColor(cat); }
function bdIsTop(d, cat) { const i = d.rows.findIndex((r) => r.category === cat); return i >= 0 && i < BD_TOP; }
function bdFilter(d, { skipCat = false, skipMonth = false } = {}) {
  const q = bdState.q.trim().toLowerCase();
  return (d.transactions || []).filter((x) => (skipMonth || !bdState.month || x.month === bdState.month)
    && (skipCat || !bdState.cats.length || bdState.cats.includes(x.category))
    && (!q || [x.payee, x.category, x.account, String(Math.round(x.amount / 100))].some((v) => String(v || "").toLowerCase().includes(q))));
}
const bdSum = (xs) => xs.reduce((s, x) => s + x.amount, 0);
function bdDonut(d, items, total) {
  if (total <= 0) return `<p class="sub">אין סכומים בסינון הזה.</p>`;
  const top = items.filter(([k]) => bdIsTop(d, k)), rest = items.filter(([k]) => !bdIsTop(d, k));
  const restSum = rest.reduce((s, [, v]) => s + v, 0);
  const slices = top.map(([k, v]) => ({ k, v, c: bdColor(d, k), on: bdState.cats.includes(k) }))
    .concat(restSum > 0 ? [{ k: BD_OTHER, v: restSum, c: BD_REST, on: rest.some(([k]) => bdState.cats.includes(k)) }] : []);
  const R = 62, r = 38, cx = 80, cy = 80;
  let a = -Math.PI / 2;
  const segs = slices.filter((s) => s.v > 0).map((s) => {
    const f = s.v / total, b = a + f * Math.PI * 2, large = f > 0.5 ? 1 : 0;
    const p = (rr, an) => [cx + rr * Math.cos(an), cy + rr * Math.sin(an)];
    const [x1, y1] = p(R, a), [x2, y2] = p(R, b - 1e-4), [x3, y3] = p(r, b - 1e-4), [x4, y4] = p(r, a);
    const path = f >= 0.9999 ? `M${cx},${cy - R}A${R},${R} 0 1 1 ${cx - 0.01},${cy - R}L${cx - 0.01},${cy - r}A${r},${r} 0 1 0 ${cx},${cy - r}Z`
      : `M${x1.toFixed(1)},${y1.toFixed(1)}A${R},${R} 0 ${large} 1 ${x2.toFixed(1)},${y2.toFixed(1)}L${x3.toFixed(1)},${y3.toFixed(1)}A${r},${r} 0 ${large} 0 ${x4.toFixed(1)},${y4.toFixed(1)}Z`;
    a = b;
    const name = s.k === BD_OTHER ? `אחר (${rest.length})` : s.k;
    return `<path d="${path}" fill="${s.c}" class="bd-seg${bdState.cats.length && !s.on ? " dim" : ""}" data-bdcat="${esc(s.k)}"><title>${esc(name)}: ${ils(s.v)}</title></path>`;
  }).join("");
  const filtered = bdState.cats.length || bdState.month || bdState.q;
  return `<svg viewBox="0 0 160 160" class="bd-donut" role="img" aria-label="התפלגות לפי קטגוריה">${segs}<text x="80" y="78" text-anchor="middle" class="bd-dt">${esc(ils(total))}</text><text x="80" y="95" text-anchor="middle" class="bd-ds">${filtered && bdState.month ? esc(my(bdState.month)) : "סה״כ"}</text></svg>`;
}
function breakdownBody(d) {
  if (!d || d.error) return `<p class="sub">${esc((d && d.error) || "")}</p>`;
  const inc = d.kind === "income";
  const word = inc ? "הכנסות" : "הוצאות";
  const S = bdState;
  const f = bdFilter(d), fc = bdFilter(d, { skipCat: true }), fm = bdFilter(d, { skipMonth: true });
  const tot = bdSum(f);
  const filtered = S.cats.length || S.month || S.q;
  // Monthly average of the selection: complete months only.
  const complete = new Set(d.completeMonths), partialBy = new Map(d.partialMonths.map((p) => [p.month, p.reason]));
  const months = [];
  for (let m = d.from.slice(0, 7); m <= d.to.slice(0, 7); ) { months.push(m); const [y, mo] = m.split("-").map(Number); m = mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`; }
  const byMonth = months.map((m) => { const xs = fm.filter((x) => x.month === m), by = {}; xs.forEach((x) => (by[x.category] = (by[x.category] || 0) + x.amount)); return { m, by, t: bdSum(xs) }; });
  const full = byMonth.filter((x) => complete.has(x.m));
  const avg = full.length ? full.reduce((s, x) => s + x.t, 0) / full.length : null;
  const noFilter = !S.cats.length && !S.q;
  const avgNoOneOff = noFilter && d.monthlyAverageWithoutOneOff != null && d.monthlyAverage != null && d.monthlyAverageWithoutOneOff !== d.monthlyAverage ? d.monthlyAverageWithoutOneOff : null;
  const cur = d.currentMonth ? byMonth.find((x) => x.m === d.currentMonth.month) : null;
  const baseAvg = avg != null ? avg : noFilter ? d.baseline.monthlyAverage : (() => { const rs = d.rows.filter((r) => S.cats.includes(r.category)); return rs.length ? rs.reduce((s, r) => s + (r.baselineMonthly || 0), 0) : null; })();
  const kpi = `<div class="bd-kpis">
    <div class="bd-k"><span class="bd-kl">${filtered ? "בסינון" : `סה״כ ${word}`}</span><b>${ils(tot)}</b></div>
    <div class="bd-k"><span class="bd-kl">${avg != null ? `ממוצע לחודש מלא${full.length ? ` (${full.length})` : ""}` : "ממוצע 6 חודשים אחרונים"}</span><b>${baseAvg != null ? ils(baseAvg) : "—"}</b>${avgNoOneOff != null ? `<small>בלי חד־פעמי ${ils(avgNoOneOff)}</small>` : ""}</div>
    ${cur && !S.month ? `<div class="bd-k"><span class="bd-kl">החודש עד כה</span><b>${ils(cur.t)}</b>${baseAvg ? `<i class="bd-bar"><i style="width:${Math.min(100, (cur.t / baseAvg) * 100).toFixed(0)}%;background:${cur.t > baseAvg ? "var(--red)" : "var(--green)"}"></i></i><small>${Math.round((cur.t / baseAvg) * 100)}% מהממוצע</small>` : ""}</div>` : ""}
    <div class="bd-k"><span class="bd-kl">תנועות</span><b>${f.length}</b></div></div>`;
  // Categories: donut keeps every category of the period (and month), selected ones stay bright.
  const bc = {}; fc.forEach((x) => (bc[x.category] = (bc[x.category] || 0) + x.amount));
  const ci = Object.entries(bc).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const ct = ci.reduce((s, [, v]) => s + v, 0);
  const legendRows = S.legendAll ? ci : ci.slice(0, BD_TOP);
  const hidden = ci.length - legendRows.length;
  const rowOf = (k) => d.rows.find((r) => r.category === k);
  const catBox = `<section class="bd-card"><h3>לפי קטגוריה <small>הקשה מסננת</small></h3><div class="bd-catwrap">${bdDonut(d, ci, ct)}<ul class="bd-legend">${legendRows.map(([k, v]) => { const r = rowOf(k); const badge = r && r.oneOff ? `<em title="${r.spike ? `${r.spike.share}% ב-${my(r.spike.month)}` : "חד־פעמי"}">חד־פעמי</em>` : ""; return `<li><button type="button" data-bdcat="${esc(k)}" class="${S.cats.includes(k) ? "on" : ""}">${catIcon(k, 24)}<span>${esc(k)}${badge}</span><b>${ils(v)}</b><small>${ct ? Math.round((v / ct) * 100) : 0}%</small></button></li>`; }).join("")}</ul></div>
    ${hidden > 0 ? `<button type="button" class="bd-link" data-bdlegend="all">עוד ${hidden} קטגוריות</button>` : S.legendAll && ci.length > BD_TOP ? `<button type="button" class="bd-link" data-bdlegend="less">פחות</button>` : ""}</section>`;
  // Months: stacked bars in the category colors, a dashed line at the monthly average; a tap filters.
  const mx = Math.max(1, ...byMonth.map((x) => x.t));
  const H = 120, avgPx = avg != null ? Math.min(H, (avg / mx) * H) : null;
  const monthBox = months.length > 1 ? `<section class="bd-card"><h3>לפי חודש <small>הקשה מסננת${avg != null ? ` · <span class="bd-avgk">┄ ממוצע ${ils(avg)}</span>` : ""}</small></h3><div class="bd-months">${byMonth.map((x) => {
    const part = partialBy.get(x.m);
    return `<button type="button" class="bd-mo${S.month === x.m ? " on" : ""}${S.month && S.month !== x.m ? " dim" : ""}${part ? " part" : ""}" data-bdmonth="${x.m}" title="${part ? esc(part) : ""}"><span class="bd-mv">${x.t ? ils(x.t).replace("₪", "") : ""}</span><span class="bd-col">${avgPx != null ? `<i class="bd-avg" style="bottom:${avgPx.toFixed(0)}px"></i>` : ""}<span class="bd-stack" style="height:${((x.t / mx) * H).toFixed(0)}px">${Object.entries(x.by).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<i style="flex:${v};background:${bdColor(d, k)}"></i>`).join("")}</span></span><span class="bd-ml">${Number(x.m.slice(5, 7))}.${x.m.slice(2, 4)}${part ? "*" : ""}</span></button>`;
  }).join("")}</div>${d.partialMonths.length ? `<p class="sub">* ${esc(d.partialMonths.map((p) => `${my(p.month)}: ${p.reason}`).join(" · "))}. לא נכנס לממוצע.</p>` : ""}</section>` : "";
  // Biggest items.
  const top = [...f].sort((a, b) => b.amount - a.amount).slice(0, 5), tm = top[0] ? top[0].amount : 1;
  const topBox = top.length > 1 ? `<section class="bd-card"><h3>ה${word} הגדולות</h3><ul class="bd-top">${top.map((x) => `<li><span class="bd-tn">${esc(x.payee)}</span><span class="bd-tb"><i style="width:${Math.max(2, (x.amount / tm) * 100).toFixed(0)}%;background:${bdColor(d, x.category)}"></i></span><b>${ils(x.amount)}</b></li>`).join("")}</ul></section>` : "";
  // The list: the same rows the figures are made of.
  const sorters = { "date-desc": (a, b) => b.date.localeCompare(a.date) || b.amount - a.amount, "date-asc": (a, b) => a.date.localeCompare(b.date) || b.amount - a.amount, "amt-desc": (a, b) => b.amount - a.amount, "amt-asc": (a, b) => a.amount - b.amount, cat: (a, b) => a.category.localeCompare(b.category, "he") || b.amount - a.amount };
  const listAll = [...f].sort(sorters[S.sort] || sorters["date-desc"]), list = listAll.slice(0, S.limit), moreN = listAll.length - list.length;
  const item = (x) => `<li class="bd-it">${catIcon(x.category, 30)}<span class="bd-in"><span>${esc(x.payee)}</span><small>${esc(x.category)} · ${x.synthetic ? my(x.month) : dmy(x.date)}${x.account ? " · " + esc(x.account) : ""}</small></span><b class="${inc ? "pos" : ""}">${ils(x.amount)}</b></li>`;
  const group = (key, label) => { const g = new Map(); list.forEach((x) => { const k = key(x); if (!g.has(k)) g.set(k, []); g.get(k).push(x); }); return [...g.entries()].map(([k, xs]) => `<li class="bd-gh"><span>${esc(label(k))}</span><b>${ils(bdSum(xs))}</b></li>${xs.map(item).join("")}`).join(""); };
  const listHtml = S.sort.startsWith("date") ? group((x) => x.month, my) : S.sort === "cat" ? group((x) => x.category, (k) => k) : list.map(item).join("");
  const listBox = `<section class="bd-card"><h3>כל ה${word} <small>${f.length} · ${ils(tot)}</small></h3>
    <div class="bd-tools"><input type="search" id="bdQ" placeholder="חיפוש: שם, קטגוריה, סכום" value="${esc(S.q)}" aria-label="חיפוש"><select id="bdSort" aria-label="מיון">${[["date-desc", "חדש לישן"], ["date-asc", "ישן לחדש"], ["amt-desc", "סכום: גבוה לנמוך"], ["amt-asc", "סכום: נמוך לגבוה"], ["cat", "לפי קטגוריה"]].map(([v, l]) => `<option value="${v}"${S.sort === v ? " selected" : ""}>${l}</option>`).join("")}</select></div>
    <ul class="bd-list">${listHtml || `<li class="sub">אין תנועות בסינון הזה</li>`}</ul>${moreN > 0 ? `<div class="bd-more"><button type="button" data-bdmore="15">עוד ${Math.min(15, moreN)}</button>${moreN > 15 ? `<button type="button" data-bdmore="all">הכל (${listAll.length})</button>` : ""}</div>` : S.limit > 10 && listAll.length > 10 ? `<div class="bd-more"><button type="button" data-bdmore="less">פחות</button></div>` : ""}</section>`;
  const chips = [S.month && `<button type="button" data-bdclear="month">${esc(my(S.month))} ✕</button>`, ...S.cats.map((c) => `<button type="button" data-bdclear="cat" data-c="${esc(c)}">${esc(c)} ✕</button>`), S.q && `<button type="button" data-bdclear="q">"${esc(S.q)}" ✕</button>`].filter(Boolean);
  return `<div class="seg"><button class="${inc ? "" : "on"}" data-bdkind="spending">הוצאות</button><button class="${inc ? "on" : ""}" data-bdkind="income">הכנסות</button></div>
    <div class="chips">${PERIODS.map(([k, l]) => `<button data-bdperiod="${k}" class="${d.period === k ? "on" : ""}">${l}</button>`).join("")}</div>
    ${d.period === "custom" ? `<div class="chips"><input class="search" type="date" id="bdFrom" value="${esc(d.from)}" style="flex:1;margin:0"><input class="search" type="date" id="bdTo" value="${esc(d.to)}" style="flex:1;margin:0"><button id="bdGo">הצג</button></div>` : ""}
    <div class="sub" style="margin:-4px 0 8px">${dmy(d.from)} עד ${dmy(d.to)}</div>
    ${chips.length ? `<div class="bd-chips">${chips.join("")}<button type="button" data-bdclear="all" class="bd-all">ניקוי הכל</button></div>` : ""}
    ${kpi}${catBox}${monthBox}${topBox}${listBox}
    <div class="explain">${inc ? "הכנסות לפי קטגוריה, בלי החזרים (הם מקטינים הוצאה) ובלי העברות בין חשבונות." : "הוצאות באותו בסיס כמו שאר הדשבורד: קניות בכרטיס לפי יום הקנייה, חיוב הכרטיס לא נספר פעמיים, והעברות, השקעות והמרות לא נספרות."} כל חודש נספר לבד, והתקופה היא סכום החודשים. הממוצע הוא רק על חודשים מלאים. הרשימה היא אותן תנועות שמרכיבות את המספרים, ולכן הסכום שלה שווה לסכום שמוצג.</div>`;
}
function wireBreakdown() {
  const b = $("#bdBody");
  if (!b) return;
  const S = bdState;
  if (!bdData || (!bdData.transactions && !bdData.error)) {
    // The small card loads the figures only; the sheet needs the transactions behind them.
    if (!b.dataset.loading) { b.dataset.loading = "1"; loadBreakdown(true).then(() => { delete b.dataset.loading; b.innerHTML = breakdownBody(bdData); wireBreakdown(); }); }
    return;
  }
  const render = () => { const y = $("#sheetBody").scrollTop; b.innerHTML = breakdownBody(bdData); wireBreakdown(); $("#sheetBody").scrollTop = y; };
  const refresh = async () => { b.innerHTML = `<div class="skeleton"></div>`; S.cats = []; S.month = ""; S.limit = 10; await loadBreakdown(true); render(); };
  b.querySelectorAll("[data-bdkind]").forEach((x) => (x.onclick = () => { S.kind = x.dataset.bdkind; S.legendAll = false; refresh(); }));
  b.querySelectorAll("[data-bdperiod]").forEach((x) => (x.onclick = () => { S.period = x.dataset.bdperiod; if (S.period !== "custom") refresh(); else { bdData = { ...bdData, period: "custom" }; render(); } }));
  const go = b.querySelector("#bdGo");
  if (go) go.onclick = () => { S.from = $("#bdFrom").value; S.to = $("#bdTo").value; refresh(); };
  const q = b.querySelector("#bdQ");
  if (q) { let t; q.oninput = () => { clearTimeout(t); t = setTimeout(() => { S.q = q.value; S.limit = 10; render(); const n = $("#bdQ"); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); } }, 250); }; }
  const so = b.querySelector("#bdSort");
  if (so) so.onchange = () => { S.sort = so.value; render(); };
  // The month bars run oldest to newest; start at the newest, or at the selected month.
  const mEl = b.querySelector(".bd-months");
  if (mEl) { const on = mEl.querySelector(".bd-mo.on"); mEl.scrollLeft = on ? on.offsetLeft - mEl.clientWidth / 2 + on.clientWidth / 2 : mEl.scrollWidth; }
  b.onclick = (e) => {
    const t = e.target.closest("[data-bdcat],[data-bdmonth],[data-bdclear],[data-bdmore],[data-bdlegend]");
    if (!t) return;
    e.preventDefault();
    if (t.dataset.bdmore) { const v = t.dataset.bdmore; S.limit = v === "all" ? 1e6 : v === "less" ? 10 : S.limit + 15; render(); return; }
    if (t.dataset.bdlegend) { S.legendAll = t.dataset.bdlegend === "all"; render(); return; }
    if (t.dataset.bdcat) {
      const c = t.dataset.bdcat;
      if (c === BD_OTHER) { S.legendAll = true; render(); return; } // "other" opens the full list; pick there
      S.cats = S.cats.includes(c) ? S.cats.filter((x) => x !== c) : [...S.cats, c];
    } else if (t.dataset.bdmonth) S.month = S.month === t.dataset.bdmonth ? "" : t.dataset.bdmonth;
    else {
      const v = t.dataset.bdclear;
      if (v === "all") { S.cats = []; S.month = ""; S.q = ""; }
      else if (v === "month") S.month = "";
      else if (v === "q") S.q = "";
      else S.cats = S.cats.filter((x) => x !== t.dataset.c);
    }
    S.limit = 10;
    render();
  };
}

// ---------- tabs ----------
let currentTab = "home";
function applyTab(t) {
  currentTab = t;
  document.querySelectorAll("nav.tabs button").forEach((x) => x.classList.toggle("on", x.dataset.t === t));
  document.querySelectorAll("[data-tab]").forEach((el) => el.classList.toggle("hide", !el.dataset.tab.split(" ").includes(t)));
}
$("#nav").addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return;
  applyTab(b.dataset.t);
  window.scrollTo({ top: 0, behavior: reduced ? "auto" : "smooth" });
});

// ---------- sheet ----------
const sheet = $("#sheet"), bd = $("#backdrop");
let stack = [];
function open(title, body, push) {
  if (push) stack.push([$("#sheetTitle").textContent, $("#sheetBody").innerHTML]); else stack = [];
  $("#sheetTitle").textContent = title; $("#sheetBody").innerHTML = body; $("#back").classList.toggle("hide", !stack.length);
  sheet.classList.add("on"); bd.classList.add("on"); lockPage(); $("#sheetBody").scrollTop = 0; wire();
}
// While a sheet is open the page behind it is frozen: it can't scroll (iOS Safari ignores
// overflow:hidden on body, so the body is pinned in place and put back where it was), it can't
// be focused or tapped (inert), and a tap on the dimmed backdrop closes the sheet.
let lockedAt = null;
function lockPage() {
  if (lockedAt !== null) return;
  lockedAt = window.scrollY;
  Object.assign(document.body.style, { position: "fixed", top: `-${lockedAt}px`, left: "0", right: "0", width: "100%", overflow: "hidden" });
  document.documentElement.style.overflow = "hidden"; // iOS can rubber-band the root even when the body is pinned
  ["#app", "#nav"].forEach((s) => { const el = $(s); if (el) { el.inert = true; el.setAttribute("aria-hidden", "true"); } });
}
function unlockPage() {
  if (lockedAt === null) return;
  const y = lockedAt;
  lockedAt = null;
  Object.assign(document.body.style, { position: "", top: "", left: "", right: "", width: "", overflow: "" });
  document.documentElement.style.overflow = "";
  ["#app", "#nav"].forEach((s) => { const el = $(s); if (el) { el.inert = false; el.removeAttribute("aria-hidden"); } });
  window.scrollTo(0, y);
}
bd.addEventListener("touchmove", (e) => e.preventDefault(), { passive: false });
// iOS keeps scrolling whatever is behind once a list inside the sheet reaches its end (and
// drags the browser's own bars). So a vertical drag in the sheet moves only a list that can
// still move that way; a drag on the sheet's head, or past a list's end, moves nothing.
let tY = 0, tX = 0, tT = 0, drag = null; // drag: null, "sheet" (the card follows the finger) or "no"
// Which list under the finger can still scroll that way (null when none can).
function scrollerFor(target, dy) {
  for (let el = target; el && el !== sheet; el = el.parentElement) {
    const st = getComputedStyle(el);
    if (/(auto|scroll)/.test(st.overflowY) && el.scrollHeight > el.clientHeight + 1) {
      const atTop = el.scrollTop <= 0, atEnd = el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
      if ((dy > 0 && !atTop) || (dy < 0 && !atEnd)) return el;
    }
  }
  return null;
}
sheet.addEventListener("touchstart", (e) => {
  tY = e.touches[0].clientY; tX = e.touches[0].clientX; tT = Date.now();
  // A drag that starts on the card's top (grab bar or title row, not its buttons) always moves the card.
  drag = e.target.closest(".grab, .sheet-head") && !e.target.closest("button") ? "sheet" : null;
}, { passive: true });
sheet.addEventListener("touchmove", (e) => {
  const dy = e.touches[0].clientY - tY, dx = e.touches[0].clientX - tX;
  if (drag === null) {
    if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
    drag = "no"; // only the handle and the title row move the card; inside, the finger only scrolls
  }
  if (drag === "sheet") {
    if (e.cancelable) e.preventDefault();
    const d = Math.max(0, dy);
    sheet.style.transition = "none";
    sheet.style.transform = `translateY(${d}px)`;
    bd.style.opacity = String(Math.max(0, 1 - d / (sheet.clientHeight || 600)));
    return;
  }
  // iOS keeps scrolling whatever is behind once a list inside the sheet reaches its end (and drags
  // the browser's own bars), so a vertical drag moves only a list that can still move that way.
  if (Math.abs(dx) > Math.abs(dy)) return; // sideways: the month bars and other strips scroll on their own
  if (!scrollerFor(e.target, dy) && e.cancelable) e.preventDefault();
}, { passive: false });
sheet.addEventListener("touchend", (e) => {
  if (drag !== "sheet") { drag = null; return; }
  drag = null;
  const dy = e.changedTouches[0].clientY - tY, v = dy / Math.max(1, Date.now() - tT);
  sheet.style.transition = ""; bd.style.opacity = "";
  if (dy > Math.min(140, sheet.clientHeight * 0.25) || (dy > 30 && v > 0.6)) closeTop();
  else sheet.style.transform = ""; // a short drag springs back
});
sheet.addEventListener("touchcancel", () => { drag = null; sheet.style.transition = ""; sheet.style.transform = ""; bd.style.opacity = ""; });
// Dragging down closes only the card on top: a card opened from inside another goes back to it.
function closeTop() {
  if (!stack.length) { sheet.style.transform = ""; close(); return; }
  sheet.style.transform = "translateY(105%)";
  setTimeout(() => { $("#back").onclick(); sheet.style.transform = ""; }, 300);
}
function close() { sheet.classList.remove("on"); bd.classList.remove("on"); unlockPage(); }
// Pull down at the top of the page to refresh, like a browser, also from the home screen (where
// iOS has none of its own). Fetches fresh figures and draws the page again; off while a sheet is open.
(() => {
  const ind = html(`<div id="ptr" aria-hidden="true"><span>↻</span></div>`);
  document.body.appendChild(ind);
  let y0 = null, dy = 0, busy = false;
  const pull = (d) => { ind.style.transform = `translate(-50%,${d - 50}px) rotate(${d * 4}deg)`; ind.style.opacity = String(Math.min(1, d / 50)); };
  const reset = () => { ind.classList.remove("spin"); ind.style.transition = "transform .25s, opacity .25s"; pull(0); setTimeout(() => (ind.style.transition = ""), 260); };
  const ready = () => !busy && lockedAt === null && window.scrollY <= 0 && KEY && !$("#app").classList.contains("hide");
  window.addEventListener("touchstart", (e) => { y0 = ready() && e.touches.length === 1 ? e.touches[0].clientY : null; dy = 0; }, { passive: true });
  window.addEventListener("touchmove", (e) => { if (y0 === null) return; dy = e.touches[0].clientY - y0; if (dy <= 0 || window.scrollY > 0) { pull(0); return; } pull(Math.min(90, dy * 0.5)); if (dy > 8 && e.cancelable) e.preventDefault(); }, { passive: false });
  window.addEventListener("touchend", async () => {
    if (y0 === null) return;
    y0 = null;
    if (dy * 0.5 < 60) { reset(); return; }
    busy = true; pull(60); ind.classList.add("spin");
    try {
      const fresh = await call("/api/overview?fresh=1");
      bdData = null;
      render(fresh);
    } catch (e) { /* keep what is on screen */ }
    finally { busy = false; reset(); }
  });
})();
$("#close").onclick = close; bd.onclick = close;
// A page left open on the phone (above all from the home screen) keeps its old code until it is
// reloaded. When the app comes back to the screen and the server has a newer page, load it,
// unless a sheet is open.
const PAGE_VERSION = (document.querySelector('meta[name="app-version"]') || {}).content || "";
document.addEventListener("visibilitychange", async () => {
  if (document.visibilityState !== "visible" || !PAGE_VERSION || lockedAt !== null) return;
  try { const v = await fetch("/version", { cache: "no-store" }).then((r) => r.json()); if (v.full && v.full !== PAGE_VERSION) location.reload(); } catch { /* offline: keep the page */ }
});
$("#back").onclick = () => { const [t, b] = stack.pop(); $("#sheetTitle").textContent = t; $("#sheetBody").innerHTML = b; $("#back").classList.toggle("hide", !stack.length); wire(); };
document.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });

// ---------- sheet contents ----------
function budgetRows(edit) {
  const rows = (D.budget && D.budget.rows) || [];
  if (!rows.length) return `<p class="sub">אין עדיין תקציב או הוצאות החודש.</p>`;
  const canEdit = edit && ME.scopes.includes("categorize");
  // Each bar is measured against its own category's budget: full = the whole budget used, and an
  // overspend is a full red bar with its percentage. A category with no budget has nothing to fill,
  // so it shows no bar.
  return rows.map((r, i) => {
    const has = r.budget != null && r.budget > 0;
    const pctUsed = has ? (r.spent > r.budget ? Math.round : Math.floor)((r.spent / r.budget) * 100) : null;
    const over = has && r.spent > r.budget;
    // Warning steps at 75%, 90% and 100%, each with words beside the colour. A fixed charge (rent)
    // reaching its budget is the plan, so it warns only when it goes clearly past it.
    const fixedOk = r.fixed && pctUsed != null && pctUsed <= 105;
    const step = !has || fixedOk ? null : pctUsed > 100 ? "over" : pctUsed >= 100 ? "full" : pctUsed >= 90 ? "near" : pctUsed >= 75 ? "watch" : null;
    const tag = { over: `<span class="neg">חריגה ${ils(r.spent - r.budget)} · ${pctUsed}% מהתקציב</span>`, full: `<span class="neg">⚠ התקציב נוצל · ${pctUsed}%</span>`, near: `<span class="bwarn">⚠ קרוב לתקציב · ${pctUsed}% · נשארו ${ils(r.budget - r.spent)}</span>`, watch: `<span class="bwatch">● ${pctUsed}% מהתקציב · נשארו ${ils(r.budget - r.spent)}</span>` }[step];
    const note = r.budget == null ? "בלי תקציב" : !has ? "תקציב 0" : tag || (fixedOk && pctUsed >= 75 ? `חיוב קבוע · ${ils(r.spent)} מתוך ${ils(r.budget)}` : `נשארו ${ils(r.budget - r.spent)} מתוך ${ils(r.budget)} · ${pctUsed}%`);
    const col = step === "over" || step === "full" ? "var(--red)" : step === "near" ? "#fb923c" : step === "watch" ? "var(--amber)" : "var(--okbar)";
    const bar = has ? `<div class="bbar"><span style="width:${Math.min(100, pctUsed)}%;background:${col}"></span></div>` : "";
    return `<div class="row brow" ${edit ? "" : `data-cat="${esc(r.category)}"`}>${catIcon(r.category, 32)}<div class="n">${esc(r.category)}<small>${note}</small>${bar}</div>
      ${canEdit ? `<input class="amt" type="number" min="0" step="50" inputmode="numeric" value="${r.budget != null ? Math.round(r.budget / 100) : ""}" data-budget="${esc(r.category)}" aria-label="תקציב ${esc(r.category)}">` : `<b class="bamt">${ils(r.spent)}</b>`}</div>`;
  }).join("") + (canEdit ? `<div class="sub" id="budgetMsg" style="margin-top:8px">שינוי סכום נשמר מהחודש הזה והלאה.</div>` : "");
}

const RANGES = [["שבוע", "1y", 8], ["חודש", "1y", 32], ["מתחילת השנה", "ytd", 0], ["שנה", "1y", 0], ["5 שנים", "5y", 0], ["הכל", "max", 0]];
// ---------- investments ----------
const TZ = "Asia/Jerusalem";
// A price's own time, in Israel time: 23.12.2026, 23:00.
const fmtTime = (iso) => new Intl.DateTimeFormat("he-IL", { timeZone: TZ, day: "numeric", month: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso));
// Percent with its sign always written (a fall never relies on red alone).
const pctS = (v) => (v == null ? "—" : (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(Number(v)).toFixed(2) + "%");
const ilsC = (v) => (v < 0 ? "−" : v > 0 ? "+" : "") + "₪" + Math.abs(v).toLocaleString("he-IL", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const tone = (v) => (v > 0 ? "up" : v < 0 ? "down" : "flat");
const CLS1 = { EQUITY: "מניות", FIXED_INCOME: "אג״ח", LIQUIDITY: "נזילות", COMMODITY: "סחורות", REAL_ESTATE: "נדל״ן", ALTERNATIVE_INVESTMENT: "אלטרנטיבי", OTHER: "אחר", UNCLASSIFIED: "" };
const initials = (name, symbol) => {
  const w = String(name || symbol || "?").replace(/[^\p{L}\p{N}\s]/gu, " ").trim().split(/\s+/).filter(Boolean);
  return (w.length > 1 ? w[0][0] + w[1][0] : (w[0] || "?").slice(0, 2)).toUpperCase();
};
const priceText = (h) => h.currency === "USD" ? "$" + Number(h.price).toLocaleString("en-US", { maximumFractionDigits: 2 }) : h.currency === "ILA" ? Number(h.price).toLocaleString("he-IL", { maximumFractionDigits: 2 }) + " אג׳" : "₪" + Number(h.price).toLocaleString("he-IL", { maximumFractionDigits: 2 });
const changeCell = (amt, p) => amt == null ? `<span class="sub">אין</span>` : `<span class="chg"><em class="pc ${tone(amt)}">${pctS(p)}</em><span dir="ltr">${ilsC(amt)}</span></span>`;

// The top of the investments sheet: the value, the moment the prices are from, and swipe cards.
function invHead(pf) {
  if (!pf || !pf.available) return "";
  const [i, dec] = Number(pf.value).toFixed(2).split(".");
  const when = (pf.markets || []).map((m) => `<div>${esc(m.market)}: ${m.oldestPriceTime ? esc(fmtTime(m.oldestPriceTime)) : m.oldestPriceDate ? `${dmy(m.oldestPriceDate)} (תאריך בלבד)` : "לא ידוע"}${m.closed ? " · הבורסה סגורה" : m.closed === false ? " · הבורסה פתוחה" : ""}${m.handEntered && m.handEntered.length ? `<br><small>מחיר ידני: ${m.handEntered.map((x) => `${esc(x.name)} מ-${dmy(x.priceDate) || "?"}`).join(", ")}</small>` : ""}</div>`).join("");
  const benches = (pf.benchmarks || []).filter((b) => b.available && b.last);
  const cards = [
    `<div class="ivc ivc-a"><div class="ivc-row"><span>שינוי יומי</span><b class="ivc-p">${pctS(pf.dailyChangePercent)}</b><em dir="ltr">${pf.dailyChange == null ? "—" : ilsC(pf.dailyChange)}</em></div>
      <div class="ivc-row"><span>שינוי מקנייה</span><b class="ivc-p">${pctS(pf.gainPercent)}</b><em dir="ltr">${pf.gain == null ? "—" : ilsC(pf.gain)}</em></div>${pf.gain == null ? `<small>לא הוצג: העלות של אחת האחזקות לא מתיישבת בין שני החישובים</small>` : ""}
      ${pf.dailyChangeLeavesOut && pf.dailyChangeLeavesOut.length ? `<small>השינוי היומי בלי ${esc(pf.dailyChangeLeavesOut.join(", "))} (מחיר בלי סגירה קודמת)</small>` : ""}</div>`,
    benches.length ? `<div class="ivc ivc-b"><div class="ivc-t">התיק מול המדדים · ${esc(rangeWord(pf.range))}</div>${benches.map((b) => `<div class="ivc-row"><span>${esc(b.name)}</span><b class="ivc-p">${pctS(b.last.gapPercent)}</b><em dir="ltr">${ilsC(b.last.gap)}</em></div>`).join("")}<small>פלוס: התיק מעל המדד. נכון ל-${dmy(benches[0].last.date)}</small></div>` : "",
  ].filter(Boolean);
  return `<div class="iv-val" dir="ltr"><span class="iv-cur">₪</span>${Number(i).toLocaleString("en-US")}<span class="iv-dec">.${dec}</span></div>
    <div class="iv-when"><b>המחירים נכונים ל־</b>${when}${pf.fx && pf.fx.usd ? `<div>דולר ${pf.fx.usd}${pf.fx.date ? ` · ${esc(pf.fx.source)}, ${dmy(pf.fx.date)}` : ""}</div>` : ""}</div>
    <div class="ivc-scroll" id="ivcScroll">${cards.join("")}</div>${cards.length > 1 ? `<div class="ivc-dots">${cards.map((_, k) => `<i class="${k ? "" : "on"}"></i>`).join("")}</div>` : ""}`;
}
const rangeWord = (r) => ({ "1d": "היום", wtd: "השבוע", mtd: "החודש", ytd: "מתחילת השנה", "1y": "שנה", "5y": "5 שנים", max: "מאז ההשקעה הראשונה" })[r] || r;

// An index line from the day the chart starts: the portfolio's value that day in index units,
// then the same money in and out on the same days; a day with no index level stays a gap.
function benchLine(b, pts) {
  const lv = new Map((b.levels || []).map((x) => [x.date, x.level]));
  const s = pts[0];
  const l0 = s && lv.get(s.date);
  if (!l0) return pts.map(() => null);
  let units = s.value / l0, fi = 0;
  const fl = (b.flows || []).filter((f) => f.date > s.date);
  return pts.map((p) => {
    while (fi < fl.length && fl[fi].date <= p.date) { const L = fl[fi].level || lv.get(p.date); if (L) units += fl[fi].amount / L; fi++; }
    const L = lv.get(p.date);
    return L ? units * L : null;
  });
}
let benchOff = new Set();
const DASH = ["7 4", "2 3", "10 3 2 3", "4 2"];
const BCOL = ["#60a5fa", "#c084fc", "#2dd4bf", "#f472b6"];
let invLabel = "שבוע";
async function invOverview(label) {
  invLabel = label;
  const [, range, slice] = RANGES.find((r) => r[0] === label) || RANGES[0];
  let pf = D.portfolio;
  if (!pf || pf.range !== range) pf = await call("/api/portfolio?range=" + range).catch(() => D.portfolio);
  if (!pf || !pf.available) return `<p class="sub">${esc(heReason(pf && pf.reason, "אין נתוני השקעות."))}</p>`;
  let pts = (pf.chart || []).filter((p) => p.value > 0);
  if (slice) pts = pts.slice(-slice);
  const first = pts[0], last = pts.at(-1);
  const gain = first && last ? last.gain - first.gain : 0;
  const added = first && last ? last.invested - first.invested : 0;
  const steps = (D.priceSteps || []).filter((s) => first && s.date > first.date);
  const stepSum = steps.reduce((a, s) => a + s.catchUp, 0);
  const benches = (pf.benchmarks || []).map((b, k) => ({ ...b, k, vals: b.available ? benchLine(b, pts) : [] }));
  const shown = benches.filter((b) => b.available && !benchOff.has(b.name));
  // One scale for the portfolio and the lines that are on.
  const all = pts.map((p) => p.value).concat(...shown.map((b) => b.vals.filter((v) => v != null)));
  const W = 300, H = 120, pad = 8, lo = Math.min(...all), hi = Math.max(...all), sp = hi - lo || 1;
  const X = (i) => pad + (i * (W - 2 * pad - 54)) / Math.max(1, pts.length - 1), Y = (v) => H - pad - ((v - lo) / sp) * (H - 2 * pad);
  const pathN = (vals) => vals.map((v, i) => (v == null ? "" : `${i && vals[i - 1] != null ? "L" : "M"}${X(i).toFixed(1)} ${Y(v).toFixed(1)}`)).join(" ");
  const lastIdx = (vals) => { for (let i = vals.length - 1; i >= 0; i--) if (vals[i] != null) return i; return -1; };
  const labels = [["התיק", pts.length - 1, last ? last.value : 0, "var(--green)"], ...shown.map((b) => { const j = lastIdx(b.vals); return [b.name, j, j >= 0 ? b.vals[j] : null, BCOL[b.k % 4]]; })].filter((x) => x[1] >= 0 && x[2] != null);
  // Keep end labels apart.
  labels.sort((a, b) => Y(a[2]) - Y(b[2]));
  let prevY = -99;
  const lab = labels.map(([t, j, v, c]) => { let y = Math.max(Y(v) + 3, prevY + 10); prevY = y; return `<text x="${(X(j) + 4).toFixed(1)}" y="${Math.min(H - 2, y).toFixed(1)}" style="font-size:8px;fill:${c};font-weight:700">${esc(t)}</text>`; }).join("");
  const lines = shown.map((b) => `<path d="${pathN(b.vals)}" fill="none" stroke="${BCOL[b.k % 4]}" stroke-width="1.6" stroke-dasharray="${DASH[b.k % 4]}" opacity=".9"/>`).join("");
  const gapsRows = benches.filter((b) => b.available).map((b) => {
    const j = lastIdx(b.vals);
    if (j < 0) return `<div class="row"><span class="n">${esc(b.name)}<small>אין נתוני מדד לטווח הזה</small></span></div>`;
    const pv = pts[j].value, bv = b.vals[j], g = pv - bv;
    return `<div class="row"><span class="n">${esc(b.name)}${b.totalReturn ? " (כולל דיבידנדים)" : ""}<small>אילו אותו כסף היה במדד באותם ימים: ${ilsS(bv)} · נכון ל-${dmy(pts[j].date)}</small></span><b class="${g >= 0 ? "pos" : "neg"}" dir="ltr">${ilsC(Math.round(g * 100) / 100)} (${pctS(bv ? (g / bv) * 100 : null)})</b></div>`;
  }).join("");
  const missing = benches.filter((b) => !b.available);
  const priceOnly = benches.filter((b) => b.available && b.totalReturn === false);
  const levered = pf.holdings.filter((h) => /ממונף|x3|פי 3|3x/i.test(h.name + " " + (h.code || "")));
  return `<div class="chips">${RANGES.map((r) => `<button data-range="${r[0]}" class="${r[0] === label ? "on" : ""}">${r[0]}</button>`).join("")}</div>
    <svg viewBox="0 0 ${W} ${H}" style="width:100%" role="img" aria-label="שווי התיק לאורך זמן${shown.length ? " מול " + esc(shown.map((b) => b.name).join(", ")) : ""}">${lines}<path class="draw" d="${pathN(pts.map((p) => p.value))}" fill="none" stroke="var(--green)" stroke-width="3"/>${lab}</svg>
    ${benches.some((b) => b.available) ? `<div class="chips bench">${benches.filter((b) => b.available).map((b) => `<button data-bench="${esc(b.name)}" class="${benchOff.has(b.name) ? "" : "on"}" aria-pressed="${!benchOff.has(b.name)}"><svg width="22" height="8" aria-hidden="true"><line x1="0" y1="4" x2="22" y2="4" stroke="${BCOL[b.k % 4]}" stroke-width="2" stroke-dasharray="${DASH[b.k % 4]}"/></svg>${esc(b.name)}</button>`).join("")}</div>` : ""}
    <div class="row"><span>שינוי שוק ${esc(label === "הכל" ? "מאז ההשקעה הראשונה" : label === "מתחילת השנה" ? "מתחילת השנה" : "ב" + label + " האחרון" + (label === "5 שנים" ? "ות" : ""))}</span><b class="${gain >= 0 ? "pos" : "neg"}">${signS(gain)}</b></div>
    <div class="row"><span>הפקדות פחות משיכות בתקופה</span><b>${signS(added)}</b></div>
    ${steps.length ? `<div class="row"><span class="n">מתוך שינוי השוק: עדכוני מחיר ידני ישן<small>${steps.map((s) => `${esc(s.name)} ב-${dm(s.date)} אחרי ${s.gapDays} ימים`).join(" · ")}</small></span><b class="warn">${signS(stepSum)}</b></div>` : ""}
    ${gapsRows ? `<div class="pl-h">מול המדדים</div>${gapsRows}` : ""}
    <div class="explain">כל קו מדד מראה כמה היה שווה אותו כסף אילו הושקע במדד באותם ימים: מתחיל משווי התיק ביום הראשון בגרף, כל קנייה מוסיפה למדד באותו יום וכל מכירה מוציאה ממנו, ומדד בדולרים מחושב בשקלים לפי השער היציג של כל יום. יום בלי נתון מדד נשאר ריק.${priceOnly.length ? ` ${esc(priceOnly.map((b) => b.name).join(", "))}: מדד מחיר בלי דיבידנדים, כי לא נמצאה סדרה שכוללת אותם, ולכן הוא נראה מעט נמוך מהאמת.` : ""}${levered.length ? ` ${esc(levered.map((h) => h.name).join(", "))} ממונף, והסיכון שלו גבוה בהרבה מהמדד, כך שההשוואה לא מתארת סיכון שווה.` : ""}${missing.length ? ` אין נתונים עבור ${esc(missing.map((b) => b.name).join(", "))}.` : ""} מידע בלבד, לא ייעוץ.</div>`;
}
let invSort = "value";
function holdingsList() {
  const pf = D.portfolio;
  if (!pf || !pf.available) return `<p class="sub">${esc(heReason(pf && pf.reason, "אין נתוני השקעות."))}</p>`;
  const by = { value: (a, b) => b.value - a.value, daily: (a, b) => (b.dailyChangePercent ?? -1e9) - (a.dailyChangePercent ?? -1e9), gain: (a, b) => (b.gainPercent ?? -1e9) - (a.gainPercent ?? -1e9), name: (a, b) => a.name.localeCompare(b.name, "he") };
  const list = [...pf.holdings].sort(by[invSort] || by.value);
  return `<div class="inv-tools"><h3>אחזקות (${list.length})</h3><select id="invSort" aria-label="מיון">${[["value", "לפי שווי"], ["daily", "לפי שינוי יומי"], ["gain", "לפי שינוי מקנייה"], ["name", "לפי שם"]].map(([v, l]) => `<option value="${v}"${invSort === v ? " selected" : ""}>${l}</option>`).join("")}</select></div>
    ${list.map((h) => `<article class="hcard"><div class="hhead"><span class="hbadge" style="--c:${catColor("holding:" + h.symbol)}" aria-hidden="true">${esc(initials(h.name, h.symbol))}</span><div class="hn"><div class="hname">${esc(h.name)}</div>
      <div class="hmeta">${esc(h.code || h.symbol)}${CLS1[h.assetClass] ? ` | ${CLS1[h.assetClass]}` : ""} | שער אחרון: <b dir="ltr">${priceText(h)}</b></div>
      <div class="hmeta">${h.priceTime ? `נכון ל־${esc(fmtTime(h.priceTime))}${h.marketState === "closed" ? " · הבורסה סגורה" : ""}` : h.priceSource === "manual" ? `<span class="badge">מחיר ידני מ-${dmy(h.priceDate) || "?"}</span>` : `מחיר מ-${dmy(h.priceDate) || "?"} (תאריך בלבד)`}</div></div></div>
      <div class="hrows"><div><span>שווי אחזקה</span><b dir="ltr">₪${Number(h.value).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</b></div>
      <div><span>שינוי יומי</span>${changeCell(h.dailyChange, h.dailyChangePercent)}</div>
      <div><span>שינוי מקנייה</span>${changeCell(h.gain, h.gainPercent)}</div>
      <details class="hmore"><summary>${h.allocation}% מהתיק · פירוט</summary>
        <div><span>כמות</span><b>${h.quantity} יח׳</b></div>
        <div><span>עלות לפי שער היום</span><b dir="ltr">₪${Number(h.cost).toLocaleString("en-US", { maximumFractionDigits: 2 })}</b></div>
        ${h.currency === "USD" || (h.fees || 0) > 0 ? `<div><span>כולל שינוי הדולר מאז הקנייה ועמלות</span>${changeCell(h.gainWithFx, h.gainWithFxPercent)}</div><div><span>עלות בשער של ימי הקנייה, כולל עמלות</span><b dir="ltr">₪${Number(h.costWithFx).toLocaleString("en-US", { maximumFractionDigits: 2 })}</b></div>` : ""}
        ${h.fxRate ? `<div><span>דולר היום</span><b>${h.fxRate}</b></div>` : ""}</details></div></article>`).join("")}
    <details class="hmore tot"><summary>כל התיק: שינוי מקנייה כולל שינוי הדולר ועמלות</summary><div><span>שינוי מקנייה (כמו בבנק)</span>${changeCell(pf.gain, pf.gainPercent)}</div><div><span>כולל שינוי הדולר מאז כל קנייה ועמלות</span>${changeCell(pf.gainWithFx, pf.gainWithFxPercent)}</div></details>
    <div class="explain">שינוי יומי: המחיר האחרון מול מחיר הסגירה של יום המסחר הקודם, ובאחזקות בדולר לפי השער של היום. שינוי מקנייה מחושב כמו במסך הבנק: כמה השתנה המחיר מאז הקנייה במטבע של הנייר (לפי מחיר קנייה ממוצע, בלי עמלות), בשקלים לפי השער של היום. בפירוט של כל אחזקה יש גם את הרווח בשקלים כולל מה שהדולר עשה מאז כל קנייה והעמלות.${pf.fx && pf.fx.usd ? ` שווי אחזקות בדולר לפי ${esc(pf.fx.source)}${pf.fx.date ? ` מ-${dmy(pf.fx.date)}` : ""}: ${pf.fx.usd} ₪.` : ""}</div>`;
}
function allocation() {
  const pf = D.portfolio;
  if (!pf || !pf.available) return `<p class="sub">אין נתוני השקעות.</p>`;
  const CLS = { EQUITY: "מניות", FIXED_INCOME: "אג״ח", LIQUIDITY: "נזילות", COMMODITY: "סחורות", REAL_ESTATE: "נדל״ן", ALTERNATIVE_INVESTMENT: "אלטרנטיבי", OTHER: "אחר", UNCLASSIFIED: "לא מסווג" };
  const byCcy = {};
  for (const h of pf.holdings) byCcy[h.currency] = (byCcy[h.currency] || 0) + h.value;
  const ccy = Object.entries(byCcy).map(([k, v]) => [k === "ILS" ? "₪" : k === "USD" ? "$" : k, Math.round((v / pf.value) * 100)]);
  const cls = pf.byClass.map((c) => [CLS[c.assetClass] || c.assetClass, Math.round(c.share)]);
  const big = pf.holdings.filter((h) => h.allocation > 25);
  const bar = (list, off) => `<div class="stack">${list.map((a, i) => `<span style="width:${a[1]}%;background:${C[(i + off) % C.length]}"></span>`).join("")}</div><div class="legend">${list.map((a, i) => `<div><span><span class="dot" style="background:${C[(i + off) % C.length]}"></span>${esc(a[0])}</span><span>${a[1]}%</span></div>`).join("")}</div>`;
  return `<div class="sub">לפי סוג נכס</div>${bar(cls, 0)}<div class="sub" style="margin-top:14px">לפי מטבע</div>${bar(ccy, 3)}
    ${big.length ? `<div class="explain">${big.map((h) => `${esc(h.name)} הוא ${h.allocation}% מהתיק.`).join(" ")} ריכוז מעל 25% בנייר אחד.</div>` : ""}`;
}
function newsList() {
  const items = (D.news || []).filter((n) => n && n.title);
  if (!items.length) return `<p class="sub">אין עדיין חדשות. הדוח השבועי מביא ידיעות על האחזקות, עם מקור ותאריך לכל ידיעה.</p>`;
  return items.slice(0, 8).map((n) => {
    const u = safeLink(n.url);
    return `<div class="row"><div class="n">${u ? `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer" style="color:var(--text)">${esc(n.title)}</a>` : esc(n.title)}<small>${esc(n.holding)} · ${esc(n.source)}${n.published ? " · " + dm(n.published) : ""}</small></div></div>`;
  }).join("") + explain("news");
}

let txState = { search: "", kind: "", category: "", account: "" };
async function txList() {
  const to = D.dataUpTo || D.asOf;
  const from = txState.search || txState.category || txState.account ? "2000-01-01" : to.slice(0, 7) + "-01";
  const q = new URLSearchParams({ from, to, limit: "200" });
  if (txState.search) q.set("search", txState.search);
  if (txState.kind) q.set("kind", txState.kind);
  if (txState.category) q.set("category", txState.category);
  if (txState.account) q.set("account", txState.account);
  const r = await call("/api/transactions?" + q.toString()).catch((e) => ({ error: e.message }));
  if (r.error) return `<p class="sub">${esc(r.error)}</p>`;
  if (!r.rows.length) return `<p class="sub" style="margin-top:16px">אין תנועות שמתאימות לסינון.</p>`;
  let last = "", out = `<div class="sub">${r.count} תנועות · הוצאות ${ils(r.totals.spending)} · הכנסות ${ils(r.totals.income)}${r.count > r.rows.length ? ` · מוצגות ${r.rows.length} האחרונות` : ""}</div>`;
  for (const t of r.rows) {
    if (t.date !== last) { out += `<div class="day">${dmy(t.date)}</div>`; last = t.date; }
    const catChip = t.category ? `<span class="chip" style="margin:0">${esc(t.category)}</span>` : `<span class="badge">בלי קטגוריה</span>`;
    out += `<div class="row" data-tx="${esc(JSON.stringify({ p: t.payee, c: t.category, a: t.amount, d: t.date, ac: t.account, n: t.notes, k: t.kind }))}">${catIcon(t.category || "ללא קטגוריה", 32)}<div class="n">${esc(t.payee)}<small>${esc(t.account)} · ${catChip}${t.kind === "movement" ? ' <span class="chip">לא הוצאה</span>' : ""}${t.notes ? " · " + esc(t.notes) : ""}</small></div><b class="${t.amount > 0 ? "pos" : ""}">${sign(t.amount)}</b></div>`;
  }
  return out;
}
function txControls() {
  return `<input class="search" id="q" placeholder="חיפוש לפי בית עסק או הערה" value="${esc(txState.search)}">
    <div class="chips" id="kinds">${[["", "הכל"], ["spending", "הוצאות"], ["income", "הכנסות"], ["movement", "העברות"]].map(([k, l]) => `<button data-kind="${k}" class="${txState.kind === k ? "on" : ""}">${l}</button>`).join("")}
    <button data-kind="uncat" class="${txState.category === "ללא קטגוריה" ? "on" : ""}">בלי קטגוריה</button></div>
    ${txState.category && txState.category !== "ללא קטגוריה" ? `<div class="sub">קטגוריה: ${esc(txState.category)}</div>` : ""}${txState.account ? `<div class="sub">חשבון: ${esc(txState.account)}</div>` : ""}<div id="txl"><div class="skeleton"></div></div>`;
}
async function fillTx() { const el = $("#txl"); if (el) { el.innerHTML = await txList(); wire(); } }
function balances() {
  const acc = (D.health && D.health.accounts) || [];
  return acc.map((a) => `<div class="row" data-acct="${esc(a.name)}"><span class="n">${esc(a.name)}<small>${a.cardDetail ? "מפרט את חיובי הכרטיס בלבד · " : a.spendOnly ? "תשלומים בלבד, בלי יתרה אמיתית · " : ""}עד ${dmy(a.last)} · ${a.rows} תנועות</small></span><b class="${a.cardDetail || a.balance == null ? "sub" : ""}">${a.cardDetail || a.balance == null ? "—" : ils(a.balance)}</b></div>`).join("");
}
async function segBody(k) {
  if (k === "cat") return budgetRows(false);
  if (k === "budget") return budgetRows(true);
  if (k === "tx") { setTimeout(fillTx, 0); return txControls(); }
  if (k === "bal") return balances();
  if (k === "ov") return invOverview("שבוע");
  if (k === "hold") return holdingsList();
  if (k === "alloc") return allocation();
  if (k === "news") return newsList();
  return "";
}

function calendar(fc) {
  const start = fc.from;
  const startDow = new Date(start + "T00:00:00Z").getUTCDay();
  const byDay = {};
  for (const u of fc.upcoming) (byDay[u.date] = byDay[u.date] || []).push(u);
  const cells = [];
  for (let i = 0; i < startDow; i++) cells.push(`<div class="head"></div>`);
  for (let i = 0; i <= 30; i++) {
    const d = new Date(Date.parse(start + "T00:00:00Z") + i * 864e5).toISOString().slice(0, 10);
    const ev = byDay[d] || [];
    const inc = ev.some((u) => u.amount > 0);
    cells.push(`<div class="${ev.length ? (inc ? "has inc" : "has") : ""} ${d === fc.lowest.date ? "low" : ""}" title="${esc(ev.map((u) => u.payee).join(", "))}">${Number(d.slice(8, 10))}</div>`);
  }
  return `<div class="cal">${["א", "ב", "ג", "ד", "ה", "ו", "ש"].map((d) => `<div class="head">${d}</div>`).join("")}${cells.join("")}</div>`;
}

Object.assign(SHEETS, {
  pace: () => {
    const b = D.budget;
    if (!b || !b.budgetTotal) return ["קצב הוצאות", `<p class="sub">אין תקציב חודשי מוגדר.</p>${budgetRows(true)}${explain("pace")}`];
    const p = Math.round((b.spentTotal / b.budgetTotal) * 100);
    const cv = D.coverage || { missing: [] };
    if (cv.missing.length) return ["קצב הוצאות", `<div class="big">חלקי</div><div class="explain">אי אפשר לדעת את הקצב החודש: ${esc(cv.missing.map((m) => `${m.account} עד ${dm(m.last)}`).join(", "))}. עד שהקבצים יעלו, הסכומים כאן הם רק מה שידוע.</div>
      <div class="seg"><button class="on" data-seg="cat">לפי קטגוריה</button><button data-seg="budget">עריכת תקציב</button></div><div id="segBody">${budgetRows(false)}</div>${explain("pace")}`];
    return ["קצב הוצאות", `<div class="big">${p}% מהתקציב</div><div class="sub">עד ${dm(b.to)} · ${b.budgetTotal > b.spentTotal ? `נשארו ${ils(b.budgetTotal - b.spentTotal)}` : `חריגה של ${ils(b.spentTotal - b.budgetTotal)}`} מתקציב של ${ils(b.budgetTotal)}</div>
      <div class="seg"><button class="on" data-seg="cat">לפי קטגוריה</button><button data-seg="budget">עריכת תקציב</button></div><div id="segBody">${budgetRows(false)}</div>${explain("pace")}`];
  },
  save: () => {
    const ive = D.incomeVsExpenses;
    const full = (D.months || []).filter((m) => !m.partial);
    const lastFull = full.at(-1);
    const rate = (m) => (m && m.income > 0 ? Math.round(((m.income - m.expenses) / m.income) * 100) + "%" : "—");
    const cov = D.coverage || { missing: [] };
    if (cov.missing.length) return ["שיעור חיסכון", `<div class="big">${rate(lastFull)}</div><div class="sub">${lastFull ? `החודש המלא האחרון (${my(lastFull.month)}): הכנסות ${ils(lastFull.income)}, הוצאות ${ils(lastFull.expenses)}` : ""}</div>
      <div class="explain">החודש הנוכחי לא מחושב: ${esc(cov.missing.map((m) => `${m.account} עד ${dm(m.last)}`).join(", "))}. בלי הקניות האלה שיעור החיסכון היה נראה גבוה מהאמת.</div>${flowBars((D.months || []).slice(-6), 110)}${explain("save")}`];
    return ["שיעור חיסכון", `<div class="big">${rate(ive)}</div><div class="sub">מתחילת החודש: הכנסות ${ils(ive.income)}, הוצאות ${ils(ive.expenses)}</div>
      ${lastFull ? `<div class="row"><span class="n">החודש המלא האחרון (${my(lastFull.month)})<small>הכנסות ${ils(lastFull.income)} · הוצאות ${ils(lastFull.expenses)}</small></span><b>${rate(lastFull)}</b></div>` : ""}
      ${flowBars((D.months || []).slice(-6), 110)}${explain("save")}`];
  },
  worth: () => {
    const nw = D.netWorthWeeks || [];
    const deltas = nw.slice(1).map((p, i) => p.total - nw[i].total);
    const mx = Math.max(...deltas.map(Math.abs), 1);
    const pts = (D.netWorth.points || []).slice().reverse();
    const steps = D.priceSteps || [];
    return ["שווי נקי", `<div class="big">${ils(D.netWorth.current.total)}</div><div class="sub">${deltas.filter((x) => x > 0).length} מתוך ${deltas.length} השבועות האחרונים בעלייה · השבוע ${sign(deltas.at(-1) || 0)}</div>
      <div class="mini-bars" style="height:44px;margin:10px 0">${deltas.map((w) => `<span style="height:${(Math.abs(w) / mx) * 100}%;width:22px;background:${w > 0 ? "var(--green)" : "var(--red)"}"></span>`).join("")}</div>
      ${steps.length ? `<div class="explain">קפיצות בגרף שהן עדכון מחיר שהוזן ידנית אחרי תקופה בלי עדכון, ולא עליית שוק: ${steps.map((s) => `${esc(s.name)} ב-${dm(s.date)} (${signS(s.catchUp)}, אחרי ${s.gapDays} ימים)`).join(" · ")}.</div>` : ""}
      ${pts.map((p) => `<div class="row"><span>${dmy(p.date)}</span><span class="sub">מזומן ${ils(p.cash)} · השקעות ${ils(p.investments)}</span><b>${ils(p.total)}</b></div>`).join("")}${explain("worth")}`];
  },
  ahead: () => {
    const fc = D.forecast;
    if (!fc) return ["30 הימים הבאים", `<p class="sub">אין תחזית.</p>`];
    return ["30 הימים הבאים", `<div class="big ${fc.lowest.balance < 0 ? "neg" : ""}">${ils(fc.lowest.balance)}</div><div class="sub">היתרה הנמוכה הצפויה, ב-${dm(fc.lowest.date)} · יתרה ב-${dm(fc.balanceDate || fc.from)}: ${ils(fc.startBalance)}</div>
      ${calendar(fc)}
      ${fc.upcoming.map((u) => `<div class="row"><span>${dm(u.date)}</span><span class="n">${esc(u.payee)}<small>${{ recurring: "חיוב קבוע", "card-bill": "חיוב כרטיס", income: "הכנסה", installment: "תשלום" }[u.kind] || ""}</small></span><b class="${u.amount > 0 ? "pos" : ""}">${sign(u.amount)}</b></div>`).join("")}
      ${(fc.uncertain || []).length ? `<div class="sub" style="margin-top:14px">הכנסות לא קבועות, לא נכללות ביתרה</div>${fc.uncertain.map((u) => `<div class="row"><span>${dm(u.date)}</span><span class="n">${esc(u.payee)}<small>הגיעה בחודשים האחרונים אבל לא בכל חודש</small></span><b class="sub">${sign(u.amount)}</b></div>`).join("")}` : ""}
      ${(fc.cards || []).length ? `<div class="sub" style="margin-top:14px">מחזורי חיוב של הכרטיסים</div>${fc.cards.map((c) => `<div class="row"><span class="n">${esc(c.issuer === "אחר" ? "כרטיס אחר (בלי פירוט)" : c.issuer)}<small>יורד מהבנק בערך ב-${c.billDay ?? "?"} לחודש${c.lastBill ? ` · אחרון ${dm(c.lastBill.date)} ${ils(c.lastBill.amount)}` : ""}</small></span><b>${c.nextBill ? `${dm(c.nextBill.date)} · ${ils(c.nextBill.expected)}` : "—"}</b></div>${c.nextBill && c.nextBill.basis === "statement and average" ? `<div class="sub" style="margin:-4px 0 8px">ידוע ${ils(c.nextBill.known)} עד ${c.statementUpTo ? dm(c.statementUpTo) : "?"}, ולכן לפי הממוצע</div>` : ""}`).join("")}` : ""}
      ${explain("ahead")}`];
  },
  pace: () => ["קצב הוצאות", `<div id="paceBody">${paceData && !paceData.error && !paceMonth ? paceBody(paceData) : `<div class="skeleton"></div>`}</div>`],
  breakdown: () => ["לאן הולך הכסף", `<div id="bdBody">${bdData && bdData.transactions ? breakdownBody(bdData) : `<div class="skeleton"></div>`}</div>`],
  spend: () => ["הוצאות החודש", `${(D.coverage && D.coverage.missing.length) ? `<div class="explain">החודש חלקי: ${esc(D.coverage.missing.map((m) => `${m.account} עד ${dm(m.last)}`).join(", "))}.</div>` : ""}<div class="seg"><button class="on" data-seg="cat">קטגוריות</button><button data-seg="tx">תנועות</button><button data-seg="bal">יתרות</button></div><div id="segBody">${budgetRows(false)}</div>${explain("spend")}`],
  flow: () => ["תזרים", `<div class="chips" id="flowChips"><button data-flow="week">שבוע</button><button class="on" data-flow="month">חודש</button><button data-flow="year">שנה</button></div><div id="flowBody">${flowView("month")}</div>${explain("flow")}`],
  inv: () => ["השקעות", `<div id="invHead">${invHead(D.portfolio)}</div><div class="iv-pill" id="invPill" aria-hidden="true">שווי התיק <b dir="ltr">${D.portfolio && D.portfolio.available ? "₪" + Number(D.portfolio.value).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : ""}</b></div><div class="seg"><button class="on" data-seg="ov">סקירה</button><button data-seg="hold">אחזקות</button><button data-seg="alloc">פיזור</button><button data-seg="news">חדשות</button></div><div id="segBody"><div class="skeleton"></div></div>${explain("inv")}`],
  goals: () => ["יעדים", D.goals && D.goals.available
    ? D.goals.goals.map((g) => { const mx = Math.max(...g.weeks.map((w) => w.value || 0), 1); return `<div class="row"><div class="n">${esc(g.name)}<small>${ilsS(g.currentValue)} מתוך ${ilsS(g.target)} (${g.progressPct}%)${g.expectedFinish ? ` · צפוי ב-${dmy(g.expectedFinish)}` : ""}${g.onTrack === false ? ' · <span class="neg">אחרי היעד</span>' : ""}</small></div><div class="mini-bars">${g.weeks.map((w) => `<span style="height:${((w.value || 0) / mx) * 100}%"></span>`).join("")}</div></div>`; }).join("") + explain("goals")
    : `<p class="sub">אין עדיין יעדים.</p>${explain("goals")}`],
  rec: () => {
    const items = (D.recurring && D.recurring.items) || [];
    const ev = { week: "כל שבוע", month: "כל חודש", "2 months": "כל חודשיים", quarter: "כל רבעון", year: "כל שנה" };
    const rows = (list) => list.map((r) => `<div class="row"><span class="n">${esc(r.payee)}<small>${ev[r.every] || ""} · הבא ${dm(r.nextDate)}${r.kind === "installment" ? ` · נשארו ${r.remaining} תשלומים` : ""}${r.isNew && r.kind === "recurring" ? ' · <span class="badge">חדש</span>' : ""}</small></span>${r.increased ? `<span class="badge red">היה ${ils(r.previousAmount)}</span>` : ""}<b>${ils(r.amount)}</b></div>`).join("");
    const rec = items.filter((r) => r.kind === "recurring"), inst = items.filter((r) => r.kind === "installment");
    return ["חיובים קבועים", `<div class="big">${ils(D.recurring.monthlyTotal)}</div><div class="sub">בחודש</div>${rows(rec)}${inst.length ? `<div class="sub" style="margin-top:14px">תשלומים בכרטיס</div>${rows(inst)}` : ""}${explain("rec")}`];
  },
  ins: () => ["ביטוח ופנסיה", `<div id="insBody"><div class="skeleton"></div></div>${explain("ins")}`],
  rent: () => {
    const r = D.rental;
    const mx = Math.max(...r.months.map((m) => Math.max(m.rent, m.costs || 0)), 1);
    return ["הדירה המושכרת", `<div class="big">${ils(r.rent12)}</div><div class="sub">שכר דירה ב-12 החודשים האחרונים${r.net12 != null ? ` · נטו ${ils(r.net12)}` : ""}${r.netYieldPct != null ? ` · תשואה נטו ${r.netYieldPct}%` : ""}</div>
      <svg viewBox="0 0 300 90" style="width:100%;margin-top:10px" aria-hidden="true">${r.months.map((m, i) => { const x = 4 + i * 25, h1 = (m.rent / mx) * 66, h2 = ((m.costs || 0) / mx) * 66; return `<rect x="${x}" y="${72 - h1}" width="10" height="${h1}" rx="3" fill="var(--green)"/>${m.costs != null ? `<rect x="${x + 11}" y="${72 - h2}" width="10" height="${h2}" rx="3" fill="var(--red)" opacity=".8"/>` : ""}<text x="${x + 10}" y="86" text-anchor="middle">${m.month.slice(5, 7)}</text>`; }).join("")}</svg>
      ${r.missing.length ? `<div class="explain">חסר כדי להציג נטו ותשואה: ${r.missing.map((x) => esc(x === "the property's value, for the yield" ? "שווי הדירה" : "אילו הוצאות שייכות לדירה (משכנתא, ארנונה, ביטוח, תיקונים)")).join(" · ")}.</div>` : ""}${explain("rent")}`];
  },
  weekly: () => ["הדוח השבועי", D.latestWeekly ? `<div class="sub">${esc(D.latestWeekly.title)}</div><div class="md" style="margin-top:10px">${md(D.latestWeekly.body)}</div>${explain("weekly")}` : `<p class="sub">אין עדיין דוח.</p>`],
  alert: (el) => {
    const a = (D.alerts || []).find((x) => x.key === el?.dataset.key) || (D.alerts || [])[0];
    if (!a) return ["התראה", ""];
    return [a.title, `<div class="sub" style="font-size:15px;line-height:1.6">${esc(a.detail)}</div>${a.payee ? `<div style="margin-top:14px"><button class="small-btn" data-find="${esc(a.payee)}">תנועות של ${esc(a.payee)}</button></div>` : a.category ? `<div style="margin-top:14px"><button class="small-btn" data-findcat="${esc(a.category)}">תנועות בקטגוריה</button></div>` : ""}
      ${(D.alerts || []).length > 1 ? `<div class="sub" style="margin-top:18px">כל ההתראות</div>${D.alerts.map((x) => `<div class="row" data-open="alert" data-key="${esc(x.key)}"><span class="n">${esc(x.title)}<small>${esc(x.detail)}</small></span></div>`).join("")}` : ""}`];
  },
  method: () => ["איך מחשבים", `<div class="explain">חיובי כרטיס אשראי נספרים פעם אחת: כל קנייה בחודש שבו נעשתה, לפי קבצי האשראי. מחיוב הכרטיס בבנק נספר רק החלק שאף קובץ לא מפרט ("אשראי ללא פירוט"), לכל חברת אשראי בנפרד. קניית ניירות ערך, המרת מט״ח, הלוואה שהתקבלה והעברות בין חשבונות לא נספרות כהוצאה או כהכנסה. חשבון של תשלומים בלבד (כמו יתרת אפליקציית תשלום) נספר כהוצאה אבל לא בשווי הנקי. הנתונים מתעדכנים אחרי כל העלאה שבועית.</div>
    ${D.health && D.health.issues.length ? `<div class="sub" style="margin-top:14px">מה חסר בנתונים</div>${D.health.issues.map((i) => `<div class="row"><span class="n">${esc(i)}</span></div>`).join("")}` : ""}
    ${D.health && D.health.missingCardMonths.length ? `<div class="sub" style="margin-top:14px">חיובי כרטיס בלי פירוט, לפי חודש</div>${D.health.missingCardMonths.slice(-8).reverse().map((m) => `<div class="row"><span class="n">${esc(m.month)} · ${esc(m.issuer === "אחר" ? "כרטיס בלי קובץ" : m.issuer)}</span><b>${ils(m.unexplained)}</b></div>`).join("")}` : ""}
    <div class="sub" style="margin-top:14px">כל מקור ועד מתי יש לו נתונים</div>${balances()}`],
  menu: () => ["תפריט", `<div class="sub">מחובר בתור ${esc(ME.name)}</div><div class="links">
    <a href="/upload">העלאת קבצים<small>בנק, אשראי, הר הביטוח</small></a>
    <a href="/keys">מפתחות<small>גישה לסוכנים ולמשתמשים</small></a>
    <a href="#" id="refresh">רענון הנתונים<small>טעינה מחדש מהשרת</small></a>
    <a href="#" id="logout">יציאה<small>מחיקת המפתח מהדפדפן הזה</small></a></div>`],
});

function flowView(mode) {
  if (mode === "week") {
    const w = D.weekly || [];
    const mx = Math.max(...w.map((x) => x.expenses), 1);
    return `<div class="sub">הוצאות בכל אחד מ-8 השבועות האחרונים</div><div class="mini-bars" style="height:80px;margin-top:8px">${w.map((x) => `<span style="height:${(x.expenses / mx) * 100}%;width:26px" title="${dm(x.weekStart)}"></span>`).join("")}</div>
      ${w.slice().reverse().map((x) => { const cu = D.coverage && D.coverage.completeUpTo; const part = cu && D.coverage.missing.length && x.weekStart > cu; return `<div class="row"><span>מ-${dm(x.weekStart)}${part ? ' <span class="badge">חלקי</span>' : ""}</span><b>${ils(x.expenses)}</b></div>`; }).join("")}`;
  }
  if (mode === "year") {
    const by = {};
    for (const m of D.months || []) { const y = m.month.slice(0, 4); (by[y] = by[y] || { month: y, label: y, income: 0, expenses: 0, net: 0 }); by[y].income += m.income; by[y].expenses += m.expenses; by[y].net += m.net; }
    const ys = Object.values(by);
    return flowBars(ys, 110) + ys.slice().reverse().map((y) => `<div class="row"><span>${esc(y.month)}</span><span class="sub">הכנסות ${ils(y.income)} · הוצאות ${ils(y.expenses)}</span><b class="${y.net >= 0 ? "pos" : "neg"}">${sign(y.net)}</b></div>`).join("") + `<div class="sub">שנים חלקיות מוצגות לפי החודשים שיש להם נתונים (עד 24 חודשים).</div>`;
  }
  const ms = (D.months || []).slice(-12);
  return flowBars(ms, 110) + ms.slice().reverse().map((m) => `<div class="row"><span>${my(m.month)}${m.partial ? " (עד היום)" : ""}</span><span class="sub">הכנסות ${ils(m.income)} · הוצאות ${ils(m.expenses)}</span><b class="${m.net >= 0 ? "pos" : "neg"}">${sign(m.net)}</b></div>`).join("");
}

async function insBody() {
  const r = await call("/api/insurance").catch((e) => ({ error: e.message }));
  if (r.error) return `<p class="sub">${esc(r.error)}</p>`;
  let out = "";
  if (r.picture) {
    const p = r.picture;
    out += `<div class="big">${ils(p.monthlyTotal)}</div><div class="sub">בחודש · ${esc(r.scope ? (p.insuredPeople === 1 ? "הקובץ מכסה מבוטח אחד בלבד, את מי שהוריד אותו" : `הקובץ מכסה ${p.insuredPeople} מבוטחים`) : "")}</div>`;
    for (const c of p.byCategory) out += `<div class="sub" style="margin-top:14px">${esc(c.label)}</div>` + c.coverages.map((x) => `<div class="row"><span class="n">${esc(x.subBranch)}<small>${esc(x.company)}${x.periodEnd ? ` · עד ${dmy(x.periodEnd)}` : ""}</small></span><b>${ils(x.monthlyPremium)}</b></div>`).join("");
    if (p.possibleOverlaps.length) out += `<div class="sub" style="margin-top:14px">כפילויות אפשריות</div>` + p.possibleOverlaps.map((o) => `<div class="row"><span class="n">${esc(o.label)}<small>${esc(o.holders.join(" · "))}</small></span><span class="badge">לבדוק</span></div>`).join("");
  } else out += `<p class="sub">${esc(heReason(r.reason, "עוד לא הועלה קובץ הר הביטוח. אפשר להעלות אותו בדף ההעלאה."))}</p>`;
  const outside = (r.paymentsSeen || []).filter((x) => !x.inFile);
  if (outside.length) out += `<div class="sub" style="margin-top:14px">תשלומי ביטוח ובריאות בבנק ובכרטיסים שלא בקובץ (ממוצע חודשי, 3 חודשים)</div>` + outside.map((x) => `<div class="row"><span class="n">${esc(x.payee)}</span><b>${ils(x.monthly)}</b></div>`).join("");
  if (D.pension && D.pension.available) out += `<div class="sub" style="margin-top:14px">פנסיה וחיסכון</div>` + D.pension.products.map((x) => `<div class="row"><span class="n">${esc(x.provider)} ${esc(x.name)}<small>דמי ניהול ${x.feeDeposit}% מהפקדה, ${x.feeBalance}% מהצבירה${x.extraPerYear != null ? ` · ${x.extraPerYear > 0 ? `${ilsS(x.extraPerYear)} בשנה מעל הממוצע` : "בממוצע או מתחתיו"}` : ""}</small></span><b>${ilsS(x.balance)}</b></div>`).join("");
  else out += `<div class="sub" style="margin-top:14px">פנסיה: עוד לא הוזנו נתונים (דוח המסלקה הפנסיונית או הדוחות השנתיים של הקרנות).</div>`;
  return out;
}

let categories = null;
function wire() {
  const b = $("#sheetBody");
  b.querySelectorAll(".seg button[data-seg]").forEach((x) => (x.onclick = async () => {
    b.querySelectorAll(".seg button[data-seg]").forEach((y) => y.classList.toggle("on", y === x));
    if (x.dataset.seg === "tx") txState = { search: "", kind: "", category: "", account: "" };
    $("#segBody").innerHTML = await segBody(x.dataset.seg); wire();
  }));
  b.querySelectorAll("[data-range]").forEach((x) => (x.onclick = async () => { $("#segBody").innerHTML = await invOverview(x.dataset.range); wire(); }));
  b.querySelectorAll("[data-bench]").forEach((x) => (x.onclick = async () => { const n = x.dataset.bench; if (benchOff.has(n)) benchOff.delete(n); else benchOff.add(n); const y = b.scrollTop; $("#segBody").innerHTML = await invOverview(invLabel); wire(); b.scrollTop = y; }));
  const invSortEl = b.querySelector("#invSort");
  if (invSortEl) invSortEl.onchange = () => { invSort = invSortEl.value; $("#segBody").innerHTML = holdingsList(); wire(); };
  // The swipe cards' dots follow the card in view.
  const ivs = b.querySelector("#ivcScroll");
  if (ivs && !ivs.dataset.w) { ivs.dataset.w = "1"; ivs.addEventListener("scroll", () => { const k = Math.round(Math.abs(ivs.scrollLeft) / Math.max(1, ivs.clientWidth * 0.86)); b.querySelectorAll(".ivc-dots i").forEach((d, j) => d.classList.toggle("on", j === k)); }, { passive: true }); }
  // While the value has scrolled out of view, a pill with the portfolio's value stays at the top.
  const head = b.querySelector("#invHead"), pill = b.querySelector("#invPill");
  if (head && pill && !pill.dataset.w && "IntersectionObserver" in window) {
    pill.dataset.w = "1";
    new IntersectionObserver(([e]) => pill.classList.toggle("show", !e.isIntersecting), { root: b, threshold: 0 }).observe(head.querySelector(".iv-val") || head);
  }
  b.querySelectorAll("[data-flow]").forEach((x) => (x.onclick = () => { b.querySelectorAll("[data-flow]").forEach((y) => y.classList.toggle("on", y === x)); $("#flowBody").innerHTML = flowView(x.dataset.flow); }));
  b.querySelectorAll("[data-kind]").forEach((x) => (x.onclick = () => {
    if (x.dataset.kind === "uncat") { txState.kind = ""; txState.category = txState.category === "ללא קטגוריה" ? "" : "ללא קטגוריה"; }
    else { txState.kind = x.dataset.kind; if (txState.category === "ללא קטגוריה") txState.category = ""; }
    b.querySelectorAll("[data-kind]").forEach((y) => y.classList.toggle("on", y.dataset.kind === "uncat" ? txState.category === "ללא קטגוריה" : y.dataset.kind === txState.kind));
    fillTx();
  }));
  const q = b.querySelector("#q");
  if (q) { let t; q.oninput = () => { clearTimeout(t); t = setTimeout(() => { txState.search = q.value.trim(); fillTx(); }, 300); }; }
  b.querySelectorAll("[data-cat]").forEach((r) => (r.onclick = () => { txState = { search: "", kind: "", category: r.dataset.cat, account: "" }; open(r.dataset.cat, txControls(), true); fillTx(); }));
  b.querySelectorAll("[data-acct]").forEach((r) => (r.onclick = () => { txState = { search: "", kind: "", category: "", account: r.dataset.acct }; open(r.dataset.acct, txControls(), true); fillTx(); }));
  b.querySelectorAll("[data-find]").forEach((r) => (r.onclick = () => { txState = { search: r.dataset.find, kind: "", category: "", account: "" }; open("תנועות", txControls(), true); fillTx(); }));
  b.querySelectorAll("[data-findcat]").forEach((r) => (r.onclick = () => { txState = { search: "", kind: "", category: r.dataset.findcat, account: "" }; open(r.dataset.findcat, txControls(), true); fillTx(); }));
  b.querySelectorAll("[data-tx]").forEach((r) => (r.onclick = async () => {
    const t = JSON.parse(r.dataset.tx);
    const canEdit = ME.scopes.includes("categorize") && t.k !== "transfer";
    if (canEdit) categories = await call("/api/categories").catch(() => categories || { spending: [], income: [] });
    const list = canEdit ? (t.a > 0 ? [...categories.income, ...categories.spending] : categories.spending) : [];
    open(t.p, `<div class="big ${t.a > 0 ? "pos" : ""}">${sign(t.a)}</div><div class="sub">${dmy(t.d)} · ${esc(t.ac)} · ${esc(t.c || "בלי קטגוריה")}${t.n ? " · " + esc(t.n) : ""}</div>
      ${canEdit ? `<div class="explain">שינוי קטגוריה כאן חל על כל התנועות מ"${esc(t.p)}", גם על הבאות.</div><div class="chips" id="catChips">${list.map((c) => `<button data-setcat="${esc(c)}" class="${c === t.c ? "on" : ""}">${esc(c)}</button>`).join("")}</div><div class="sub" id="catMsg"></div>` : ""}`, true);
    $("#sheetBody").querySelectorAll("[data-setcat]").forEach((x) => (x.onclick = async () => {
      $("#catMsg").textContent = "שומר...";
      try {
        await call("/api/payee-category", { method: "POST", body: JSON.stringify({ payee: t.p, category: x.dataset.setcat }) });
        $("#sheetBody").querySelectorAll("[data-setcat]").forEach((y) => y.classList.toggle("on", y === x));
        $("#catMsg").textContent = `נשמר: ${x.dataset.setcat}. הסכומים יתעדכנו ברענון.`;
      } catch (e) { $("#catMsg").textContent = e.message; }
    }));
  }));
  b.querySelectorAll("[data-budget]").forEach((inp) => (inp.onchange = async () => {
    const msg = $("#budgetMsg");
    const v = Number(inp.value);
    if (!(v >= 0)) return;
    msg.textContent = "שומר...";
    try {
      await call("/api/budget", { method: "POST", body: JSON.stringify({ category: inp.dataset.budget, amount: v, from: (D.dataUpTo || D.asOf).slice(0, 7) }) });
      msg.textContent = `נשמר: ${inp.dataset.budget} ₪${fmt(v)} בחודש. הסכומים יתעדכנו ברענון.`;
    } catch (e) { msg.textContent = e.message; }
  }));
  const lo = b.querySelector("#logout");
  if (lo) lo.onclick = async (e) => { e.preventDefault(); localStorage.removeItem("finance_key"); sessionStorage.removeItem("finance_key"); close(); await fetch("/api/auth/sign-out", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: "{}" }).catch(() => {}); location.href = "/"; };
  const rf = b.querySelector("#refresh");
  if (rf) rf.onclick = (e) => { e.preventDefault(); close(); start(KEY); };
  if (b.querySelector("#bdBody")) wireBreakdown();
  if (b.querySelector("#paceBody")) { if (!paceData || paceData.error || b.querySelector("#paceBody .skeleton")) { paceMonth = null; loadPace().then((p) => { const el = $("#paceBody"); if (el) { el.innerHTML = paceBody(p); wirePace(); } }); } else wirePace(); }
}

document.addEventListener("click", async (e) => {
  const i = e.target.closest("[data-info]");
  if (i) { e.stopPropagation(); open("הסבר", explain(i.dataset.info)); return; }
  const o = e.target.closest("[data-open]");
  if (o && D) {
    const s = SHEETS[o.dataset.open];
    if (!s) return;
    const [t, b] = s(o);
    open(t, b, sheet.contains(o));
    if (o.dataset.open === "inv") { $("#segBody").innerHTML = await invOverview("שבוע"); wire(); }
    if (o.dataset.open === "ins") { const el = $("#insBody"); if (el) el.innerHTML = await insBody(); }
  }
});
$("#method").onclick = (e) => { e.preventDefault(); if (!D) return; const [t, b] = SHEETS.method(); open(t, b); };
$("#menu").onclick = () => { const [t, b] = SHEETS.menu(); open(t, b); };

start(stored());
})();
