import { readFileSync } from "node:fs";

/**
 * The dashboard served by the server itself, built from the same template the finance-dashboard
 * skill fills in (assets/dashboard-template.html is a copy of skills/finance-dashboard/references/
 * dashboard-template.html; scripts/validate.py checks they match). The template's own styles and
 * card code are reused; this page adds sign-in with an access key, loading the data from
 * /api/dashboard, and links to the other pages. No data is in the page itself.
 */


function load(): { css: string; cardsJs: string } {
  const tpl = readFileSync(new URL("../assets/dashboard-template.html", import.meta.url), "utf8");
  const css = /<style>([\s\S]*?)<\/style>/.exec(tpl)?.[1];
  const marker = "const DATA = __DASHBOARD_JSON__;";
  const start = tpl.indexOf(marker);
  const end = tpl.lastIndexOf("</script>");
  if (!css || start < 0 || end < start) throw new Error("dashboard template is missing its style or data placeholder");
  return { css, cardsJs: tpl.slice(start + marker.length, end) };
}

/** Styles the server's own pages add to the template's (sign-in box, buttons, link tiles). */
export const EXTRA_CSS = `  .login { max-width: 420px; margin: 12vh auto 0; background: var(--card); border-radius: var(--radius); padding: 26px; box-shadow: 0 10px 30px rgba(0,0,0,.18); animation: rise .6s cubic-bezier(.2,.8,.2,1) both; }
  .login h1 { margin-bottom: 6px; } .login p { color: var(--muted); margin: 0 0 18px; line-height: 1.5; }
  .login input[type=password] { width: 100%; padding: 13px; border-radius: 14px; border: 1px solid var(--card2); background: var(--card2); color: var(--text); font-size: 16px; }
  .login label { display: flex; gap: 8px; align-items: center; color: var(--muted); font-size: 14px; margin: 12px 0 16px; }
  .btn { width: 100%; padding: 13px; border: 0; border-radius: 14px; font-size: 16px; font-weight: 600; color: #fff; cursor: pointer;
         background: linear-gradient(135deg, var(--blue), var(--violet)); }
  .err { color: var(--red); font-size: 14px; min-height: 20px; margin-top: 10px; }
  .who { color: var(--muted); font-size: 13px; display: flex; gap: 10px; align-items: center; }
  .who button { background: none; border: 1px solid var(--card2); color: var(--muted); border-radius: 999px; padding: 3px 10px; cursor: pointer; font-size: 12px; }
  .links { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 10px; margin: 0 0 18px; }
  .lnk { display: flex; flex-direction: column; gap: 2px; padding: 12px 14px; border-radius: 16px; background: var(--card); color: var(--text);
         text-decoration: none; font-weight: 600; box-shadow: 0 6px 18px rgba(0,0,0,.14); transition: transform .2s ease; }
  .lnk:active, .lnk:hover { transform: translateY(-2px); }
  .lnk small { color: var(--muted); font-weight: 400; font-size: 12px; }
  .skeleton { height: 150px; border-radius: var(--radius); background: linear-gradient(90deg, var(--card) 0%, var(--card2) 50%, var(--card) 100%);
              background-size: 200% 100%; animation: shimmer 1.2s infinite; }
  @keyframes shimmer { to { background-position: -200% 0; } }
  [hidden] { display: none !important; }
`;

/** Head tags that make the pages open as one home-screen app (same scope, icon and colors). */
export const APP_HEAD = `<link rel="manifest" href="/manifest.webmanifest">
<link rel="apple-touch-icon" href="/icon-180.png">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="הכסף שלנו">`;

/** The template's own styles, shared with the server's other pages. A missing template leaves them unstyled, not down. */
export function templateCss(): string {
  try {
    return load().css;
  } catch {
    return "";
  }
}

/**
 * Page rules shared by every page: while a dialog is open the page behind is frozen (no scroll,
 * also on iOS Safari, no taps, dimmed) and a tap on the dimmed area closes it; pulling down at the
 * top of the page reloads it, like a browser, also when opened from the home screen.
 */
export const PAGE_UX_CSS = `
  .ux-back { position: fixed; inset: 0; background: rgba(0,0,0,.5); backdrop-filter: blur(2px); -webkit-backdrop-filter: blur(2px); z-index: 50; display: grid; place-items: center; padding: 20px; touch-action: none; animation: uxfade .2s ease both; }
  .ux-dlg { background: var(--card); color: var(--text); border-radius: 20px; padding: 20px; max-width: 360px; width: 100%; box-shadow: 0 20px 50px rgba(0,0,0,.35); }
  .ux-dlg p { margin: 0 0 16px; line-height: 1.5; }
  .ux-dlg .row { display: flex; gap: 8px; justify-content: flex-end; }
  #ptr { position: fixed; top: calc(6px + env(safe-area-inset-top)); left: 50%; transform: translate(-50%, -60px); width: 38px; height: 38px; border-radius: 50%; background: var(--card); color: var(--text); box-shadow: 0 4px 14px rgba(0,0,0,.25); display: grid; place-items: center; font-size: 20px; z-index: 60; opacity: 0; pointer-events: none; }
  #ptr.spin span { display: inline-block; animation: uxspin .8s linear infinite; }
  @keyframes uxspin { to { transform: rotate(360deg); } }
  @keyframes uxfade { from { opacity: 0; } }
  html, body { overscroll-behavior-y: none; }
`;
export const PAGE_UX_JS = `
const UX = (() => {
  let lockedAt = null;
  const lock = () => { if (lockedAt !== null) return; lockedAt = window.scrollY; Object.assign(document.body.style, { position: "fixed", top: "-" + lockedAt + "px", left: "0", right: "0", width: "100%", overflow: "hidden" }); document.documentElement.style.overflow = "hidden"; const m = document.querySelector("main"); if (m) m.inert = true; };
  const unlock = () => { if (lockedAt === null) return; const y = lockedAt; lockedAt = null; Object.assign(document.body.style, { position: "", top: "", left: "", right: "", width: "", overflow: "" }); document.documentElement.style.overflow = ""; const m = document.querySelector("main"); if (m) m.inert = false; window.scrollTo(0, y); };
  /** An in-page yes/no question; a tap outside it, Escape or Cancel answer no. */
  function ask(text, okLabel, danger) {
    return new Promise((resolve) => {
      const back = document.createElement("div"); back.className = "ux-back";
      const dlg = document.createElement("div"); dlg.className = "ux-dlg"; dlg.setAttribute("role", "dialog"); dlg.setAttribute("aria-modal", "true");
      const p = document.createElement("p"); p.textContent = text;
      const row = document.createElement("div"); row.className = "row";
      const no = document.createElement("button"); no.type = "button"; no.className = "ghost"; no.textContent = "ביטול";
      const yes = document.createElement("button"); yes.type = "button"; yes.className = danger ? "danger" : "btn"; yes.textContent = okLabel;
      row.append(no, yes); dlg.append(p, row); back.append(dlg); document.body.append(back);
      lock();
      const done = (v) => { back.remove(); document.removeEventListener("keydown", key); unlock(); resolve(v); };
      const key = (e) => { if (e.key === "Escape") done(false); };
      document.addEventListener("keydown", key);
      back.addEventListener("click", (e) => { if (e.target === back) done(false); });
      back.addEventListener("touchmove", (e) => { if (e.cancelable) e.preventDefault(); }, { passive: false }); // the dialog has no list of its own
      no.onclick = () => done(false); yes.onclick = () => done(true);
      yes.focus();
    });
  }
  /** Pull down at the top to refresh. Off while a dialog is open or a field holds what was typed. */
  function pullToRefresh(refresh, blocked) {
    const ind = document.createElement("div"); ind.id = "ptr"; ind.setAttribute("aria-hidden", "true"); ind.innerHTML = "<span>↻</span>"; document.body.append(ind);
    let y0 = null, dy = 0, busy = false;
    const pull = (d) => { ind.style.transform = "translate(-50%," + (d - 50) + "px) rotate(" + d * 4 + "deg)"; ind.style.opacity = String(Math.min(1, d / 50)); };
    const reset = () => { ind.classList.remove("spin"); ind.style.transition = "transform .25s, opacity .25s"; pull(0); setTimeout(() => (ind.style.transition = ""), 260); };
    window.addEventListener("touchstart", (e) => { y0 = !busy && lockedAt === null && window.scrollY <= 0 && e.touches.length === 1 && !(blocked && blocked()) ? e.touches[0].clientY : null; dy = 0; }, { passive: true });
    window.addEventListener("touchmove", (e) => { if (y0 === null) return; dy = e.touches[0].clientY - y0; if (dy <= 0 || window.scrollY > 0) { pull(0); return; } pull(Math.min(90, dy * 0.5)); if (dy > 8 && e.cancelable) e.preventDefault(); }, { passive: false });
    window.addEventListener("touchend", async () => {
      if (y0 === null) return; y0 = null;
      if (dy * 0.5 < 60) { reset(); return; }
      busy = true; pull(60); ind.classList.add("spin");
      try { await refresh(); } finally { busy = false; reset(); }
    });
  }
  return { ask, lock, unlock, pullToRefresh, isLocked: () => lockedAt !== null };
})();
`;
const typedSomething = `() => !!document.querySelector("dialog[open], .ux-back") || [...document.querySelectorAll("input:not([type=checkbox]):not([type=password]), textarea")].some((x) => x.type === "file" ? x.files && x.files.length : x.value.trim() !== "" && x.defaultValue !== x.value) || document.activeElement && /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)`;
export const PAGE_UX_START = `UX.pullToRefresh(() => new Promise(() => location.reload()), ${typedSomething});`;

/** Forms, panels and lists on the upload and keys pages, in the dashboard's look. */
export const FORM_CSS = `
  main.narrow { max-width: 620px; }
  .back { color: var(--muted); text-decoration: none; font-size: 14px; }
  .intro { color: var(--muted); margin: -10px 0 18px; line-height: 1.55; font-size: 15px; }
  .panel { background: var(--card); border-radius: var(--radius); padding: 20px; margin-bottom: 16px; position: relative; overflow: hidden;
           box-shadow: 0 10px 30px rgba(0,0,0,.18); animation: rise .6s cubic-bezier(.2,.8,.2,1) both; }
  .panel::before { content: ""; position: absolute; inset: -40% -20% auto auto; width: 220px; height: 220px; border-radius: 50%;
                   background: radial-gradient(circle, var(--glow, rgba(96,165,250,.22)), transparent 70%); pointer-events: none; }
  .panel h2 { font-size: 18px; margin: 0 0 12px; }
  .panel > * { position: relative; }
  form label, .panel label.f { display: block; color: var(--muted); font-size: 14px; margin: 14px 0 6px; }
  input[type=password], input[type=text], select { width: 100%; padding: 13px; border-radius: 14px; border: 1px solid var(--card2);
           background: var(--card2); color: var(--text); font-size: 16px; }
  input[type=file] { width: 100%; padding: 18px 12px; border-radius: 14px; border: 2px dashed var(--card2); background: transparent; color: var(--muted); font-size: 15px; }
  input[type=checkbox] { accent-color: var(--blue); width: 18px; height: 18px; }
  .check { display: flex; gap: 8px; align-items: center; color: var(--muted); font-size: 14px; margin: 12px 0 0; }
  .check label { margin: 0 !important; color: var(--muted); }
  .btn { margin-top: 18px; }
  .btn:disabled { opacity: .5; cursor: default; }
  .ghost { background: none; border: 1px solid var(--card2); color: var(--muted); border-radius: 999px; padding: 7px 14px; font-size: 14px; cursor: pointer; }
  .danger { background: none; border: 1px solid var(--red); color: var(--red); border-radius: 999px; padding: 6px 12px; font-size: 13px; cursor: pointer; }
  ul.items { list-style: none; padding: 0; margin: 0; display: grid; gap: 10px; }
  ul.items li { background: var(--card2); border-radius: 16px; padding: 14px; border-inline-start: 4px solid var(--card2); animation: rise .5s ease both; }
  ul.items li.ok { border-inline-start-color: var(--green); }
  ul.items li.err { border-inline-start-color: var(--red); }
  ul.items li.off { opacity: .5; }
  li .name { font-weight: 650; word-break: break-all; margin-bottom: 4px; }
  li .warn { font-size: 13px; color: var(--muted); margin-top: 6px; }
  li progress { width: 100%; height: 8px; margin-top: 8px; accent-color: var(--blue); }
  .meta { font-size: 13px; color: var(--muted); }
  .tag { display: inline-block; font-size: 12px; padding: 2px 9px; border-radius: 999px; background: var(--bg); color: var(--muted); margin: 2px; }
  .once { padding: 14px; border-radius: 16px; border: 1px solid var(--green); margin-top: 14px; word-break: break-all; }
  .err { color: var(--red); }
  #scopes .check { margin: 6px 0; }
  .cred { padding: 12px 0; border-top: 1px solid var(--card2); }
  .cred:first-child { border-top: 0; }
  .secret { display: flex; gap: 8px; align-items: center; background: var(--card2); border-radius: 14px; padding: 8px 10px; margin: 6px 0 8px; }
  .secret code { flex: 1; font-size: 15px; direction: ltr; text-align: left; word-break: break-all; }
  .secret .ghost { padding: 5px 11px; font-size: 13px; color: var(--text); }
  .open { color: var(--blue); text-decoration: none; font-size: 14px; font-weight: 600; }
`;

export const MANIFEST = JSON.stringify({
  name: "הכסף שלנו",
  short_name: "הכסף שלנו",
  lang: "he",
  dir: "rtl",
  start_url: "/",
  scope: "/",
  display: "standalone",
  background_color: "#0b0f1a",
  theme_color: "#0b0f1a",
  icons: [
    { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
    { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
    { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
  ],
});


export function dashboardPage(): { html: string; js: string } {
  const { css, cardsJs } = load();
  const nav = [
    `<a class="lnk" href="/upload">⬆️ העלאת קבצים<small>בנק, אשראי, ביטוח</small></a>`,
    `<a class="lnk" href="/keys">🔑 מפתחות<small>גישה</small></a>`,
  ].join("");

  const html = `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<meta name="theme-color" content="#0b0f1a">
<title>הכסף שלנו</title>
${APP_HEAD}
<style>${css}
${EXTRA_CSS}</style>
</head>
<body>
<section class="login" id="login" hidden>
  <h1>הכסף שלנו</h1>
  <p>כניסה עם מפתח הגישה שלך. המפתח נשאר בדפדפן הזה בלבד.</p>
  <input id="key" type="password" autocomplete="current-password" placeholder="fin_..." aria-label="מפתח גישה">
  <label><input id="remember" type="checkbox" checked> לזכור אותי בדפדפן הזה</label>
  <button class="btn" id="go" type="button">כניסה</button>
  <div class="err" id="err"></div>
</section>
<main id="app" hidden>
  <header>
    <h1>הכסף שלנו</h1>
    <div>
      <div class="fresh" id="fresh"></div>
      <div class="who"><span id="who"></span><button id="logout" type="button">יציאה</button></div>
    </div>
  </header>
  <nav class="links">${nav}</nav>
  <section class="grid" id="grid"><div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div></section>
  <footer>הסכומים מחושבים מהקבצים שהועלו. נתוני השקעות וביטוח הם מידע, לא ייעוץ.</footer>
</main>
<script src="/app.js"></script>
</body>
</html>`;

  const js = `(() => {
  const $ = (id) => document.getElementById(id);
  const stored = () => localStorage.getItem("finance_key") || sessionStorage.getItem("finance_key") || "";
  async function call(path, key) {
    const res = await fetch(path, { headers: { authorization: "Bearer " + key } });
    const body = await res.json().catch(() => ({}));
    if (res.status === 401) throw Object.assign(new Error("המפתח לא מוכר, פג או בוטל"), { auth: true });
    if (res.status === 403) throw Object.assign(new Error("למפתח הזה אין הרשאת קריאה"), { auth: true });
    if (res.status === 429) throw Object.assign(new Error("יותר מדי ניסיונות. אפשר לנסות שוב בעוד כמה דקות"), { auth: true });
    if (!res.ok) throw new Error(body.error || ("שגיאה " + res.status));
    return body;
  }
  function showLogin(message) {
    $("app").hidden = true; $("login").hidden = false;
    $("err").textContent = message || "";
    setTimeout(() => $("key").focus(), 50);
  }
  async function start(key) {
    $("login").hidden = true; $("app").hidden = false;
    try {
      const [me, DATA] = await Promise.all([call("/api/whoami", key), call("/api/dashboard", key)]);
      $("who").textContent = "מחובר בתור " + me.name;
      $("grid").textContent = "";
      render(DATA);
    } catch (e) {
      if (e.auth) { localStorage.removeItem("finance_key"); sessionStorage.removeItem("finance_key"); showLogin(e.message); }
      else { $("grid").textContent = "לא הצלחתי לטעון את הנתונים: " + e.message; }
    }
  }
  $("go").addEventListener("click", () => {
    const key = $("key").value.trim();
    if (!key) return showLogin("צריך להדביק מפתח");
    (($("remember").checked) ? localStorage : sessionStorage).setItem("finance_key", key);
    start(key);
  });
  $("key").addEventListener("keydown", (e) => { if (e.key === "Enter") $("go").click(); });
  $("logout").addEventListener("click", () => { localStorage.removeItem("finance_key"); sessionStorage.removeItem("finance_key"); $("key").value = ""; showLogin(""); });
  const key = stored();
  if (key) start(key); else showLogin("");

  function render(DATA) {${cardsJs}
  }
})();`;
  return { html, js };
}
