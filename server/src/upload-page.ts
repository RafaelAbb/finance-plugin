import { APP_HEAD, EXTRA_CSS, FORM_CSS, PAGE_UX_CSS, PAGE_UX_JS, PAGE_UX_START, templateCss } from "./dashboard-page.js";
import { HE_JS } from "./he.js";

// A small page for uploading statement files from any browser (phone or computer).
// The page itself holds no data; each upload is sent to POST /api/import with the person's key.

export const UPLOAD_HTML = `<!doctype html>
<html lang="he" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<meta name="theme-color" content="#0b0f1a">
<title>העלאת קבצים · הכסף שלנו</title>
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
    <h1>העלאת קבצים</h1>
    <a class="back" href="/">→ חזרה לדף הבית</a>
  </header>
  <p class="intro">מורידים את קובץ התנועות מאתר הבנק או חברת האשראי (Excel, CSV או PDF), ומעלים אותו כאן כמו שהוא. אפשר גם את קובץ התיק הביטוחי מהר הביטוח. קובץ שכבר הועלה לא ייספר פעמיים.</p>
  <section class="panel">
    <form id="f">
      <div id="who" hidden>
        <p class="intro">לא נכנסת לאתר במכשיר הזה. <a href="/">לדף הכניסה</a>, או מפתח עם הרשאת העלאה:</p>
        <label for="key">מפתח גישה</label>
        <input id="key" type="password" autocomplete="off" placeholder="fin_...">
        <div class="check"><input id="remember" type="checkbox"><label for="remember">לזכור את המפתח בדפדפן הזה</label></div>
      </div>
      <label for="files">קבצים</label>
      <input id="files" type="file" multiple required accept=".pdf,.xlsx,.xls,.csv,.html,.htm,.txt,.json">
      <button class="btn" id="go" type="submit">העלאה</button>
    </form>
  </section>
  <ul class="items" id="out"></ul>
  <nav class="links" id="next" style="margin-top:18px" hidden>
    <a class="lnk" href="/">לראות לאן הלך הכסף<small>הקטגוריות, ההוצאות וכל התנועות</small></a>
  </nav>
</main>
<script src="/upload.js"></script>
</body>
</html>`;

export const UPLOAD_JS = `${HE_JS}${PAGE_UX_JS}
${PAGE_UX_START}
(() => {
  const $ = (id) => document.getElementById(id);
  const saved = localStorage.getItem("finance_key");
  if (saved) { $("key").value = saved; $("remember").checked = true; }
  // Signed in to the site: no key to ask for. A person who may only look is told so before picking files.
  fetch("/api/whoami", { credentials: "same-origin" }).then((r) => (r.ok ? r.json() : null)).then((me) => {
    $("who").hidden = !!me;
    if (me && !me.scopes.includes("import")) {
      $("go").disabled = true;
      const li = document.createElement("li"); li.className = "err"; li.textContent = "החשבון שלך הוא לצפייה בלבד. מי שמנהל את הנתונים יכול להעלות קבצים או לשנות את ההרשאה."; $("out").append(li);
    }
  }).catch(() => { $("who").hidden = false; });
  const fmt = (n) => Number(n || 0).toLocaleString("he-IL");
  function item(name) {
    const li = document.createElement("li");
    const t = document.createElement("div"); t.className = "name"; t.textContent = name;
    const s = document.createElement("div"); s.textContent = "מכין...";
    const bar = document.createElement("progress"); bar.max = 100; bar.value = 0; 
    li.append(t, s, bar); $("out").prepend(li);
    return { li, s, bar };
  }
  // Compress in the browser when it can (statements shrink about 4x), so uploads on a phone are quick.
  async function body(file) {
    if (typeof CompressionStream !== "function") return { data: file, gzip: false };
    try {
      const blob = await new Response(file.stream().pipeThrough(new CompressionStream("gzip"))).blob();
      return { data: blob, gzip: true };
    } catch { return { data: file, gzip: false }; }
  }
  function send(file, key, onProgress) {
    return body(file).then(({ data, gzip }) => new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/api/import?file_name=" + encodeURIComponent(file.name));
      if (key) xhr.setRequestHeader("authorization", "Bearer " + key);
      xhr.setRequestHeader("content-type", "application/octet-stream");
      if (gzip) xhr.setRequestHeader("content-encoding", "gzip");
      xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100)); };
      xhr.onload = () => {
        let r; try { r = JSON.parse(xhr.responseText); } catch { r = { error: "תשובה לא צפויה מהשרת (" + xhr.status + ")" }; }
        if (xhr.status === 401) reject(new Error(key ? "המפתח לא מוכר, פג או בוטל" : "צריך להיכנס לאתר קודם, או להדביק מפתח"));
        else if (xhr.status === 403) reject(new Error("למפתח הזה אין הרשאה להעלות קבצים"));
        else if (xhr.status >= 400) reject(new Error(he(r.error) || String(xhr.status)));
        else resolve(r);
      };
      xhr.onerror = () => reject(new Error("החיבור נקטע. אפשר לנסות שוב, ועדיף להשאיר את המסך פתוח עד הסוף."));
      xhr.send(data);
    }));
  }
  // A plan runs on the server as a job, so closing the page doesn't stop it. Poll until it ends.
  const STEPS = { statements: "קובצי פירוט", payees: "קטגוריות לפי תיאור", singles: "חיובים בודדים", add: "תנועות ידניות" };
  async function waitPlan(start, key, bar, s) {
    bar.removeAttribute("value");
    s.textContent = (start.alreadyRunning ? "תוכנית כבר רצה בשרת, מציג אותה. " : "") + "מחיל את התוכנית. אפשר לסגור את הדף, השרת ממשיך לבד.";
    let misses = 0;
    for (;;) {
      await new Promise((ok) => setTimeout(ok, 2000));
      let j;
      try {
        const res = await fetch("/api/import/jobs/" + encodeURIComponent(start.id), { credentials: "same-origin", headers: key ? { authorization: "Bearer " + key } : {} });
        if (res.status === 404) throw new Error("השרת התחיל מחדש באמצע. אפשר להעלות את הקובץ שוב, מה שכבר נכנס לא יוכפל.");
        j = await res.json();
        misses = 0;
      } catch (err) {
        if (err.message.startsWith("השרת")) throw err;
        if (++misses >= 15) throw new Error("אין קשר לשרת. התוכנית ממשיכה שם; אפשר לפתוח את הדף שוב אחר כך.");
        continue;
      }
      if (j.status === "done") return j.result;
      if (j.status === "failed") throw new Error(j.error || "התוכנית נכשלה");
      if (j.progress) {
        const p = j.progress;
        s.textContent = "מחיל: " + STEPS[p.step] + (p.total ? " (" + fmt(p.done) + " מתוך " + fmt(p.total) + ")" : "") +
          ". אפשר לסגור את הדף, השרת ממשיך לבד.";
        if (p.total) { bar.max = p.total; bar.value = p.done; }
      }
    }
  }
  $("f").addEventListener("submit", async (e) => {
    e.preventDefault();
    const key = $("key").value.trim();
    if ($("remember").checked) localStorage.setItem("finance_key", key); else localStorage.removeItem("finance_key");
    $("go").disabled = true;
    // Statements first, then a plan file (.json), which may categorize what they add.
    const files = [...$("files").files].sort((x, y) => Number(/\.json$/i.test(x.name)) - Number(/\.json$/i.test(y.name)));
    for (const file of files) {
      const { li, s, bar } = item(file.name);
      try {
        let r = await send(file, key, (p) => {
          bar.value = p;
          s.textContent = p < 100 ? "מעלה... " + p + "%" : "השרת קורא את הקובץ...";
        });
        if (r.kind === "plan-job") r = await waitPlan(r, key, bar, s);
        bar.remove();
        li.className = "ok";
        $("next").hidden = false;
        if (r.kind === "plan") {
          s.textContent = "התוכנית הוחלה: " + fmt(r.statements.added) + " תנועות מ-" + fmt(r.statements.files) + " קבצים, קטגוריות ל-" +
            fmt(r.payees.count) + " תיאורים (" + fmt(r.payees.rowsUpdated) + " שורות), " + fmt(r.singles.count) + " חיובים בודדים" +
            (r.addedTransactions ? ", " + fmt(r.addedTransactions.added) + " תנועות לחשבון " + r.addedTransactions.account : "");
          const miss = [...r.statements.failed, ...r.payees.notFound];
          if (miss.length || r.singles.notFound) {
            const d = document.createElement("div"); d.className = "warn";
            d.textContent = "לא נמצאו: " + [...miss, r.singles.notFound ? r.singles.notFound + " חיובים בודדים" : ""].filter(Boolean).join(", ");
            li.append(d);
          }
        } else if (r.kind === "insurance") {
          s.textContent = "נקלטו " + fmt(r.coverages) + " כיסויים לתיק הביטוחי" + (r.asOf ? " · נכון ל-" + r.asOf : "") +
            " · פרמיה חודשית כוללת " + (r.monthlyTotal / 100).toLocaleString("he-IL") + " ₪";
        } else s.textContent = "נקלטו " + fmt(r.added) + " תנועות חדשות לחשבון " + r.account +
          (r.alreadyImported ? ", " + fmt(r.alreadyImported) + " כבר היו" : "") +
          (r.dateFrom ? " · " + r.dateFrom + " עד " + r.dateTo : "");
        for (const w of r.warnings || []) {
          const d = document.createElement("div"); d.className = "warn"; d.textContent = he(w); li.append(d);
        }
      } catch (err) {
        bar.remove();
        li.className = "err";
        s.textContent = "לא נקלט: " + err.message;
      }
    }
    $("go").disabled = false;
  });
})();`;
