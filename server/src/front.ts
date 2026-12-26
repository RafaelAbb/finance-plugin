import express, { type Request, type RequestHandler, type Response } from "express";
import type { TrustProxy } from "./config.js";
import { quietErrors } from "./http-errors.js";
import { HE_JS } from "./he.js";
import { inSpace } from "./log.js";
import { accountProblem, type Accounts } from "./accounts.js";
import type { OAuthSetup } from "./oauth.js";
import type { Spaces } from "./spaces.js";

/**
 * The server's front door when it holds more than one space: each request goes to the space whose
 * key or sign-in it carries, and nowhere else. A request with no key, or a key no space issued, goes to
 * the first space (where it is answered, or refused, as before). Sign-in for AI apps is one for all
 * spaces; each token is tied to the space it was approved in.
 */
export function createFront(o: { root: RequestHandler; spaces: Spaces; oauth: OAuthSetup | null; publicUrl: URL | null; accounts: Accounts | null; trustProxy?: TrustProxy }) {
  const front = express();
  front.disable("x-powered-by");
  front.set("trust proxy", o.trustProxy ?? "loopback");
  // People's accounts are one set for the whole server (each account belongs to one space).
  if (o.accounts) front.all("/api/auth/{*rest}", o.accounts.handler);
  if (o.oauth) front.use(o.oauth.router);

  // Invitations: a one-time link opens a new, empty space for the person and shows its admin key once.
  const fails = new Map<string, { n: number; since: number }>();
  const blocked = (ip: string) => {
    const e = fails.get(ip);
    if (!e || Date.now() - e.since > 10 * 60_000) return false;
    return e.n >= 20;
  };
  const fail = (ip: string) => {
    const e = fails.get(ip);
    if (!e || Date.now() - e.since > 10 * 60_000) fails.set(ip, { n: 1, since: Date.now() });
    else e.n++;
    if (fails.size > 10_000) fails.clear();
  };
  const origin = (req: Request) => (o.publicUrl ? o.publicUrl.origin : `${req.protocol}://${req.get("host")}`);
  const headers = {
    "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "cache-control": "no-store",
    "x-robots-tag": "noindex",
  };
  front.get("/invite/:token", (_req, res) => {
    res.set({ ...headers, "content-type": "text/html; charset=utf-8" }).send(INVITE_HTML);
  });
  front.get("/invite.js", (_req, res) => {
    res.set({ ...headers, "content-type": "text/javascript; charset=utf-8" }).send(INVITE_JS);
  });
  front.get("/api/invite/:token", (req, res) => {
    const ip = req.ip ?? "?";
    res.set("cache-control", "no-store");
    if (blocked(ip)) return void res.status(429).json({ error: "Too many tries. Try again in a few minutes." });
    const inv = o.spaces.inviteFor(String(req.params.token));
    if (!inv) {
      fail(ip);
      return void res.status(404).json({ error: "This invitation link is not valid any more (used, expired or cancelled)." });
    }
    res.json({ name: inv.name, expiresAt: inv.invite!.expiresAt });
  });
  // Opening the invitation makes the space and the person's account for it (they're its admin), and
  // signs them in. No key is shown: they sign in with the email and password they picked here.
  front.post("/api/invite/:token", express.json({ limit: "4kb" }), async (req, res) => {
    const ip = req.ip ?? "?";
    res.set("cache-control", "no-store");
    if (blocked(ip)) return void res.status(429).json({ error: "Too many tries. Try again in a few minutes." });
    const token = String(req.params.token);
    if (!o.spaces.inviteFor(token)) {
      fail(ip);
      return void res.status(404).json({ error: "This invitation link is not valid any more (used, expired or cancelled)." });
    }
    if (!o.accounts) return void res.status(500).json({ error: "Accounts are not set up on this server." });
    const b = (req.body ?? {}) as Record<string, unknown>;
    const email = String(b.email ?? "").slice(0, 254), password = String(b.password ?? "").slice(0, 200), name = String(b.name ?? "").slice(0, 60);
    // Checked before the space is made, so a taken email or short password leaves the link usable.
    const problem = accountProblem(email, password);
    if (problem) return void res.status(400).json({ error: problem });
    if (o.accounts.byEmail(email)) return void res.status(400).json({ error: "An account with this email exists on this server already." });
    const made = o.spaces.accept(token);
    if (!made) {
      fail(ip);
      return void res.status(404).json({ error: "This invitation link is not valid any more (used, expired or cancelled)." });
    }
    try {
      const acc = await inSpace(made.id, () => o.accounts!.create({ email, password, name: name || made.name, space: made.id, principal: "owner" }));
      for (const c of acc.setCookie) res.append("set-cookie", c);
      const base = origin(req);
      res.status(201).json({ name: made.name, email: acc.user.email, site: `${base}/`, upload: `${base}/upload`, mcp: `${base}/mcp` });
    } catch (e) {
      // The space exists by now but has nobody in it: the server's owner removes it and invites again.
      res.status(400).json({ error: `${(e as Error).message} The server's owner can remove this space and send a new invitation.` });
    }
  });

  const keyOf = (req: Request): string | undefined => {
    const h = req.header("authorization");
    if (h?.startsWith("Bearer ")) return h.slice(7).trim();
    const m = /^\/mcp\/([^/]+)$/.exec(req.path);
    if (m) {
      try {
        return decodeURIComponent(m[1]);
      } catch {
        return undefined;
      }
    }
    return undefined;
  };
  // An invitation to join a space carries the space's id before its secret (space id, a dot, then the secret).
  const joinSpace = (path: string): string | null => {
    const m = /^\/(?:api\/)?join\/([a-z0-9]+)\./.exec(path);
    return m ? m[1] : null;
  };
  front.use(async (req: Request, res: Response, next) => {
    // The demo belongs to no space and is served for anyone from the first space's app (see demo.ts).
    if (req.path === "/demo" || req.path.startsWith("/demo/") || req.path === "/api/site") return o.root(req, res, next);
    const key = keyOf(req);
    let space: string | null = joinSpace(req.path);
    // A sign-in token goes to the space it was approved in, where it is checked (expired, removed).
    if (space) {
      // routed by the invitation itself
    } else if (key?.startsWith("fot_") && o.oauth) space = o.oauth.spaceOf(key);
    else if (key) space = o.spaces.spaceOfKey(key)?.id ?? null;
    // A signed-in person goes to their own space.
    else if (o.accounts) space = (await o.accounts.sessionOf(req.headers))?.space ?? null;
    if (!space || space === "root") return o.root(req, res, next);
    if (o.spaces.isDisabled(space)) return void res.status(403).json({ error: "This space is switched off by the server's owner." });
    const rt = o.spaces.runtime(space);
    if (!rt) return void res.status(401).json({ error: "Missing, unknown, expired or revoked key" });
    inSpace(space, () => rt.app(req, res, next));
  });
  front.use(quietErrors);
  return front;
}

const INVITE_HTML = `<!doctype html>
<html lang="he" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex"><title>מרחב כספים חדש</title>
<style>
:root{color-scheme:dark;--bg:#0b0d12;--card:rgba(255,255,255,.06);--line:rgba(255,255,255,.12);--txt:#f3f5f8;--dim:#a3abb8;--acc:#7cc4ff;--ok:#5fd39a;--warn:#ffb86b}
*{box-sizing:border-box}body{margin:0;min-height:100vh;background:radial-gradient(1200px 600px at 80% -10%,#1d2a44 0,transparent 60%),radial-gradient(900px 500px at -10% 110%,#2b1d3f 0,transparent 55%),var(--bg);color:var(--txt);font:16px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Rubik,Arial,sans-serif;padding:max(24px,env(safe-area-inset-top)) 18px 40px}
main{max-width:560px;margin:0 auto}
.card{background:var(--card);border:1px solid var(--line);border-radius:22px;padding:22px;backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);box-shadow:0 20px 60px rgba(0,0,0,.35);animation:up .5s cubic-bezier(.2,.8,.2,1)}
@keyframes up{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:none}}
h1{font-size:26px;margin:4px 0 6px}p{margin:8px 0;color:var(--dim)}b{color:var(--txt)}
ul{padding-inline-start:20px;margin:12px 0}li{margin:8px 0;color:var(--dim)}li b{color:var(--txt)}
.honest{border:1px solid rgba(255,184,107,.35);background:rgba(255,184,107,.08);border-radius:14px;padding:12px 14px;color:#ffd9b0;font-size:14.5px}
button{appearance:none;border:0;border-radius:14px;background:linear-gradient(135deg,#5aa9ff,#8b7bff);color:#fff;font:600 17px/1 inherit;padding:16px;width:100%;margin-top:16px;cursor:pointer;transition:transform .15s}
button:active{transform:scale(.98)}button[disabled]{opacity:.5}
.key{direction:ltr;text-align:left;font:14px/1.4 ui-monospace,Menlo,monospace;background:rgba(0,0,0,.35);border:1px solid var(--line);border-radius:12px;padding:12px;word-break:break-all;user-select:all;margin:10px 0}
.row{display:flex;gap:8px}.row button{margin-top:6px;padding:12px;font-size:15px;background:rgba(255,255,255,.12)}
a{color:var(--acc)}.ok{color:var(--ok)}.err{color:#ff8a8a}
ol{padding-inline-start:20px}ol li{margin:10px 0}.small{font-size:13.5px}
label{display:block;margin:12px 0 4px;color:var(--txt);font-weight:600;font-size:15px}input{width:100%;padding:14px;border-radius:12px;border:1px solid var(--line);background:rgba(0,0,0,.3);color:var(--txt);font:16px inherit}input[type=email],input[type=password]{direction:ltr;text-align:left}
</style></head><body><main><div class="card" id="c"><p>טוען…</p></div></main><script src="/invite.js"></script></body></html>`;

const INVITE_JS = `${HE_JS}(function(){
var c=document.getElementById("c");
var token=decodeURIComponent(location.pathname.split("/").pop()||"");
function esc(s){return String(s).replace(/[&<>"']/g,function(ch){return{"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;","'":"&#39;"}[ch]})}
function bad(msg){c.innerHTML='<h1>הקישור לא בתוקף</h1><p class="err">'+esc(msg)+'</p><p>אפשר לבקש ממי ששלח אותו קישור חדש.</p>'}
fetch("/api/invite/"+encodeURIComponent(token)).then(function(r){return r.json().then(function(j){return{ok:r.ok,j:j}})}).then(function(x){
if(!x.ok)return bad(he(x.j.error));
var until=new Date(x.j.expiresAt).toLocaleDateString("he-IL");
c.innerHTML='<h1>מרחב כספים חדש משלך</h1>'+
'<p>הוזמנת לפתוח מרחב משלך בשרת הזה. שם המרחב: <b>'+esc(x.j.name)+'</b>.</p>'+
'<ul><li><b>נוצר עבורך משתמש חדש וריק.</b> הנתונים, הקטגוריות, הדוחות והמפתחות שלך נפרדים לגמרי מכל מי שעוד משתמש בשרת.</li>'+
'<li><b>אתם המנהלים של המרחב.</b> נכנסים עם המייל והסיסמה שבוחרים כאן, ומזמינים אליו אנשים או נותנים מפתח לעוזר AI מההגדרות.</li>'+
'<li><b>אף משתמש אחר, גם מי שמנהל את השרת,</b> לא רואה את הנתונים שלך דרך האתר, ממשק התוכנה או חיבור ה-AI. הוא רואה רק שהמרחב קיים, את שמו ואת הגודל שלו, ויכול לכבות או להסיר אותו.</li></ul>'+
'<p class="honest">בכנות: הקבצים נשמרים על המחשב של מי שמפעיל את השרת, ומי שמחזיק את המחשב יכול טכנית לגשת אליהם. אם זה לא מתאים, אפשר להפעיל שרת משלך, וההוראות במדריך ההתקנה של התוסף.</p>'+
'<form id="f"><label for="nm">שם</label><input id="nm" autocomplete="name" value="'+esc(x.j.name)+'"><label for="em">מייל</label><input id="em" type="email" autocomplete="email" required>'+
'<label for="pw">סיסמה</label><input id="pw" type="password" autocomplete="new-password" minlength="10" required><label for="pw2">שוב את הסיסמה</label><input id="pw2" type="password" autocomplete="new-password" required>'+
'<p class="small">לפחות 10 תווים. כדאי לשמור אותה במנהל הסיסמאות.</p><button id="go">צרו לי מרחב חדש</button><p class="err" id="err" role="alert"></p></form><p class="small">הקישור עובד פעם אחת, עד '+esc(until)+'.</p>';
document.getElementById("f").onsubmit=function(e){e.preventDefault();
var err=document.getElementById("err"),b=document.getElementById("go");err.textContent="";
var pw=document.getElementById("pw").value;
if(pw.length<10){err.textContent="הסיסמה צריכה לפחות 10 תווים.";return}
if(pw!==document.getElementById("pw2").value){err.textContent="שתי הסיסמאות שונות.";return}
b.disabled=true;b.textContent="יוצר…";
fetch("/api/invite/"+encodeURIComponent(token),{method:"POST",credentials:"same-origin",headers:{"content-type":"application/json"},body:JSON.stringify({name:document.getElementById("nm").value,email:document.getElementById("em").value,password:pw})}).then(function(r){return r.json().then(function(j){return{ok:r.ok,j:j}})}).then(function(y){
if(!y.ok){b.disabled=false;b.textContent="צרו לי מרחב חדש";err.textContent=he(y.j.error);return}
c.innerHTML='<h1 class="ok">המרחב שלך מוכן</h1><p>נכנסת בתור <b dir="ltr">'+esc(y.j.email)+'</b>.</p><ol><li>האתר: <a href="/">'+esc(y.j.site)+'</a>. נכנסים עם המייל והסיסמה.</li><li>העלאת קבצי בנק וכרטיסי אשראי: <a href="/upload">'+esc(y.j.upload)+'</a>.</li><li>עוזר AI: בהגדרות באתר יוצרים לו מפתח חיבור משלו (מתחיל בצפייה בלבד), או מחברים אותו בכתובת <span class="key" style="display:block">'+esc(y.j.mcp)+'</span>ומאשרים בדף שנפתח.</li></ol>';
},function(){b.disabled=false;b.textContent="אין חיבור לשרת. לנסות שוב"});
};
},function(){bad("אין חיבור לשרת")});
})();`;
