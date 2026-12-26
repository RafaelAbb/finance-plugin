/**
 * Pages without a signed-in account: joining with an invitation (/join/<space>.<secret>) and picking a
 * new password with a reset link (/reset?token=...). Plain script files, so the pages' content policy
 * allows no inline script.
 */
import { HE_JS } from "./he.js";

export const JOIN_HTML = `<!doctype html>
<html lang="he" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex"><title>הצטרפות לכספים</title>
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
</style></head><body><main><div class="card" id="c"><p>טוען…</p></div></main><script src="/join.js"></script></body></html>`;
export const RESET_HTML = `<!doctype html>
<html lang="he" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex"><title>סיסמה חדשה</title>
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
</style></head><body><main><div class="card" id="c"><p>טוען…</p></div></main><script src="/reset.js"></script></body></html>`;
export const JOIN_JS = `${HE_JS}(function(){
var c=document.getElementById("c");
function esc(s){return String(s).replace(/[&<>"']/g,function(ch){return{"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;","'":"&#39;"}[ch]})}
function send(url,body){return fetch(url,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body),credentials:"same-origin"}).then(function(r){return r.json().catch(function(){return{}}).then(function(j){return{ok:r.ok,j:j}})})}
var MIN=10;
function pwFields(){return '<label for="pw">סיסמה</label><input id="pw" type="password" autocomplete="new-password" minlength="'+MIN+'" required><label for="pw2">שוב את הסיסמה</label><input id="pw2" type="password" autocomplete="new-password" required><p class="small">לפחות '+MIN+' תווים. כדאי לשמור אותה במנהל הסיסמאות.</p>'}
function pwOk(err){var a=document.getElementById("pw").value,b=document.getElementById("pw2").value;if(a.length<MIN){err.textContent="הסיסמה צריכה לפחות "+MIN+" תווים.";return null}if(a!==b){err.textContent="שתי הסיסמאות שונות.";return null}return a}
var token=decodeURIComponent(location.pathname.split("/").pop()||"");
var LEVEL=function(s){return s.indexOf("admin")>=0?"ניהול מלא":(s.indexOf("categorize")>=0||s.indexOf("import")>=0)?"צפייה ועריכה":"צפייה בלבד"};
function bad(m){c.innerHTML='<h1>הקישור לא בתוקף</h1><p class="err">'+esc(m)+'</p><p>אפשר לבקש ממי ששלח אותו קישור חדש.</p><p><a href="/">לדף הכניסה</a></p>'}
fetch("/api/join/"+encodeURIComponent(token)).then(function(r){return r.json().then(function(j){return{ok:r.ok,j:j}})}).then(function(x){
if(!x.ok)return bad(he(x.j.error));
c.innerHTML='<h1>הצטרפות לכספים</h1><p>הוזמנת בשם <b>'+esc(x.j.name)+'</b>, בהרשאת <b>'+LEVEL(x.j.scopes||[])+'</b>. יוצרים חשבון ונכנסים איתו מכל מכשיר.</p>'+
'<form id="f"><label for="nm">שם</label><input id="nm" autocomplete="name" value="'+esc(x.j.name)+'"><label for="em">מייל</label><input id="em" type="email" autocomplete="email" required>'+pwFields()+
'<button id="go">יצירת החשבון</button><p class="err" id="err" role="alert"></p></form><p class="small">הקישור עובד פעם אחת, עד '+esc(new Date(x.j.expiresAt).toLocaleDateString("he-IL"))+'.</p>';
document.getElementById("f").onsubmit=function(e){e.preventDefault();var err=document.getElementById("err");err.textContent="";var pw=pwOk(err);if(!pw)return;var b=document.getElementById("go");b.disabled=true;
send("/api/join/"+encodeURIComponent(token),{name:document.getElementById("nm").value,email:document.getElementById("em").value,password:pw}).then(function(y){
if(!y.ok){b.disabled=false;err.textContent=he(y.j.error)||"לא הצלחתי ליצור את החשבון";return}
location.replace("/");},function(){b.disabled=false;err.textContent="אין חיבור לשרת"})};
},function(){bad("אין חיבור לשרת")});
})();`;
export const RESET_JS = `${HE_JS}(function(){
var c=document.getElementById("c");
function esc(s){return String(s).replace(/[&<>"']/g,function(ch){return{"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;","'":"&#39;"}[ch]})}
function send(url,body){return fetch(url,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body),credentials:"same-origin"}).then(function(r){return r.json().catch(function(){return{}}).then(function(j){return{ok:r.ok,j:j}})})}
var MIN=10;
function pwFields(){return '<label for="pw">סיסמה</label><input id="pw" type="password" autocomplete="new-password" minlength="'+MIN+'" required><label for="pw2">שוב את הסיסמה</label><input id="pw2" type="password" autocomplete="new-password" required><p class="small">לפחות '+MIN+' תווים. כדאי לשמור אותה במנהל הסיסמאות.</p>'}
function pwOk(err){var a=document.getElementById("pw").value,b=document.getElementById("pw2").value;if(a.length<MIN){err.textContent="הסיסמה צריכה לפחות "+MIN+" תווים.";return null}if(a!==b){err.textContent="שתי הסיסמאות שונות.";return null}return a}
var q=new URLSearchParams(location.search),token=q.get("token"),bad=q.get("error");
if(!token||bad){c.innerHTML='<h1>הקישור לא בתוקף</h1><p class="err">קישור האיפוס שומש, פג או לא שלם.</p><p>אפשר לבקש ממי שמנהל את השרת קישור חדש.</p>';return}
c.innerHTML='<h1>סיסמה חדשה</h1><form id="f">'+pwFields()+'<button id="go">שמירה</button><p class="err" id="err" role="alert"></p></form>';
document.getElementById("f").onsubmit=function(e){e.preventDefault();var err=document.getElementById("err");err.textContent="";var pw=pwOk(err);if(!pw)return;var b=document.getElementById("go");b.disabled=true;
send("/api/auth/reset-password",{newPassword:pw,token:token}).then(function(y){
if(!y.ok){b.disabled=false;err.textContent=he(y.j&&y.j.message)||"הקישור לא בתוקף יותר";return}
c.innerHTML='<h1 class="ok">הסיסמה נשמרה</h1><p>כל ההתחברויות הקודמות נותקו. אפשר להיכנס עם הסיסמה החדשה.</p><p><a href="/">לכניסה</a></p>';},function(){b.disabled=false;err.textContent="אין חיבור לשרת"})};
})();`;
export const ACCOUNT_CSS = `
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

label{display:block;margin:12px 0 4px;color:var(--txt);font-weight:600;font-size:15px}input{width:100%;padding:14px;border-radius:12px;border:1px solid var(--line);background:rgba(0,0,0,.3);color:var(--txt);font:16px inherit}input[type=email],input[type=password]{direction:ltr;text-align:left}`;
