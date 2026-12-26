/**
 * The server answers in English (agents and scripts read it); the site is in Hebrew. This is the part of
 * those answers a person meets on the site: signing in, invitations, keys and uploads. Goes in front of
 * each page's script as `he(message)`; a message not listed is shown as it came.
 */
const LINES: Array<[RegExp, string]> = [
  [/^This email address doesn't look right\.?$/, "כתובת המייל לא נראית תקינה."],
  [/^The password needs at least (\d+) characters\.?$/, "הסיסמה צריכה לפחות $1 תווים."],
  [/^Password (is )?too short/i, "הסיסמה קצרה מדי, צריך לפחות 10 תווים."],
  [/^Invalid password$/i, "הסיסמה הנוכחית לא נכונה."],
  [/^Invalid email or password$/i, "המייל או הסיסמה לא נכונים."],
  [/^An account with this email exists on this server already\.?/, "למייל הזה כבר יש חשבון בשרת הזה. אפשר להיכנס איתו, או לבחור מייל אחר."],
  [/^This person already has an account\./, "כבר נפתח חשבון עם הקוד הזה. נכנסים עם המייל והסיסמה."],
  [/^This person already made their account\.?$/, "האדם הזה כבר פתח חשבון."],
  [/^The account could not be made\.?/, "החשבון לא נפתח. אפשר לנסות שוב."],
  [/^This invitation link is not valid any more/, "כבר השתמשו בקישור, או שהוא פג או בוטל. אם כבר פתחתם איתו חשבון, נכנסים עם המייל והסיסמה."],
  [/^Invalid token$/i, "כבר השתמשו בקישור, או שהוא פג. אפשר לבקש קישור חדש ממי ששלח אותו."],
  [/^Too many (failed attempts|tries)/, "יותר מדי ניסיונות. אפשר לנסות שוב בעוד כמה דקות."],
  [/^An active key named "(.+)" exists/, 'השם "$1" כבר תפוס. בוחרים שם אחר, או מסירים קודם את הקיים.'],
  [/^Key name: /, "השם יכול לכלול אותיות, ספרות, רווח, נקודה ומקף, עד 40 תווים."],
  [/^Could not find a transactions table/, "לא מצאתי בקובץ טבלת תנועות. צריך את הייצוא של התנועות מאתר הבנק או חברת האשראי, כמו שהוא."],
  [/^Found the table header but no transaction rows/, "מצאתי את כותרות הטבלה, אבל אין בה תנועות שאפשר לקרוא."],
  [/^This file has more than ([\d,]+) rows/, "בקובץ יש יותר מ־$1 שורות. כדאי לייצא תקופה קצרה יותר ולהעלות בחלקים."],
  [/^File is larger than 15 MB|^The request is too large/, "הקובץ גדול מדי (עד 15 מגה)."],
  [/^This file (takes too long|needs too much memory)|^The file could not be read|^PDF has /, "לא הצלחתי לקרוא את הקובץ. צריך את הייצוא המקורי של התנועות, כמו שהוא."],
  [/^(\d+) foreign-currency rows had no shekel charge/, "עסקאות במט״ח שעוד אין להן סכום חיוב בשקלים לא נקלטו ($1). הן ייכנסו בקובץ הבא, אחרי החיוב."],
  [/^(\d+) rows charged in foreign currency from the card's/, "עסקאות מארנק המט״ח של הכרטיס לא נספרו ($1). במקומן נספרת טעינת הארנק בשקלים."],
  [/^(\d+) card bill payments count as spending/, "תשלומים לחברת האשראי נספרים כהוצאה ($1). קובץ הפירוט של הכרטיס מראה על מה הם היו."],
  [/^No balance column found/, "בקובץ אין עמודת יתרה, ולכן היתרה ההתחלתית של החשבון לא ידועה."],
];

export const HE_JS = `const HE_LINES=[${LINES.map(([re, to]) => `[${re.toString()},${JSON.stringify(to)}]`).join(",")}];
function he(m){m=String(m||"");for(const [re,to] of HE_LINES){const x=re.exec(m);if(x)return to.replace(/\\$(\\d)/g,(_,i)=>x[+i]||"")}return m}
`;
