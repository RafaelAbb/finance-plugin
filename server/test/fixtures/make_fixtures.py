#!/usr/bin/env python3
"""Writes synthetic statement files shaped like Israeli bank and card exports.

Every name, number and amount here is made up. Real exports never go in this repo.
Usage: python3 test/fixtures/make_fixtures.py  (writes into test/fixtures/generated/)
"""
import csv
import datetime as dt
import random
from pathlib import Path

from openpyxl import Workbook

OUT = Path(__file__).resolve().parent / "generated"
OUT.mkdir(exist_ok=True)
rnd = random.Random(42)


def d(y, m, day):
    return dt.date(y, m, day)


# ---------------------------------------------------------------- bank (Leumi-shaped)
bank_lines = []  # (date, description, debit, credit)
for (y, m) in [(2026, 10), (2026, 11), (2026, 12)]:
    bank_lines.append((d(y, m, 1), "העברה מ- דייר שכירות", 0, 5200.00))
    bank_lines.append((d(y, m, 2), "ישראכרט", 3000.00 + m * 37.5, 0))
    bank_lines.append((d(y, m, 3), "הו\"ק ביטוח משנה", 412.30, 0))
    bank_lines.append((d(y, m, 5), "משיכת מזומן כספומט", 400.00, 0))
    bank_lines.append((d(y, m, 9), "חברת חשמל לישראל", 380.00 + m, 0))
    bank_lines.append((d(y, m, 10), "משכורת חברה בע\"מ", 0, 15800.00))
    bank_lines.append((d(y, m, 10), "משכורת חברה בע\"מ - בונוס", 0, 1000.00 if m == 12 else 0))
    bank_lines.append((d(y, m, 15), "עמלת פעולה", 6.90, 0))
    if m != 12 or True:
        bank_lines.append((d(y, m, 18), "העברה לחיסכון", 1000.00, 0))
bank_lines = [l for l in bank_lines if (l[2] or l[3]) and l[0] <= d(2026, 12, 20)]
bank_lines.sort(key=lambda l: l[0])

balance = 8250.40  # opening balance on 2026-09-30
rows = []
for i, (date, desc, debit, credit) in enumerate(bank_lines):
    balance = round(balance - debit + credit, 2)
    rows.append((date, date, desc, str(100000 + i), debit or None, credit or None, balance))

wb = Workbook()
ws = wb.active
ws.title = "תנועות"
ws.append(["תנועות בחשבון"])
ws.append(["חשבון: 999-99999 (דוגמה)"])
ws.append([])
ws.append(["תאריך", "תאריך ערך", "תיאור", "אסמכתא", "חובה", "זכות", "יתרה בש\"ח"])
for r in reversed(rows):  # newest first, like many bank screens
    ws.append(list(r))
for row in ws.iter_rows(min_row=5):
    row[0].number_format = row[1].number_format = "DD/MM/YYYY"
wb.save(OUT / "leumi_synthetic.xlsx")

# The same account as an HTML table saved as .xls, covering only December (overlaps the xlsx).
html_rows = [r for r in rows if r[0] >= d(2026, 12, 1)]
with open(OUT / "leumi_december_synthetic.xls", "w", encoding="utf-8") as f:
    f.write("<html><body><table>\n<tr><th>תאריך</th><th>תאריך ערך</th><th>תיאור</th><th>אסמכתא</th>"
            "<th>חובה</th><th>זכות</th><th>יתרה</th></tr>\n")
    for (date, value_date, desc, ref, debit, credit, bal) in html_rows:
        cells = [date.strftime("%d/%m/%Y"), value_date.strftime("%d/%m/%Y"), desc.replace('"', "&quot;"), ref,
                 f"{debit:,.2f}" if debit else "", f"{credit:,.2f}" if credit else "", f"{bal:,.2f}"]
        f.write("<tr>" + "".join(f"<td>{c}</td>" for c in cells) + "</tr>\n")
    f.write("</table></body></html>\n")

# ---------------------------------------------------------------- card (Isracard-shaped)
merchants = [
    ("שופרסל דיל", "מזון וצריכה", 120, 520),
    ("רמי לוי שיווק השקמה", "מזון וצריכה", 90, 640),
    ("פז ילו", "דלק", 180, 320),
    ("ארומה תל אביב", "מסעדות", 35, 140),
    ("פרטנר תקשורת", "תקשורת", 99, 99),
    ("נטפליקס", "פנאי", 54.90, 54.90),
    ("סופר פארם", "פארמה", 40, 260),
    ("הולמס פלייס", "ספורט", 289, 289),
]


def card_rows(year, month, last_day, count):
    out = []
    for _ in range(count):
        name, sector, lo, hi = rnd.choice(merchants)
        amount = round(rnd.uniform(lo, hi), 2)
        out.append((d(year, month, rnd.randint(1, last_day)), name, amount, sector))
    # The same subscription every month helps the recurring-charge features later.
    out.append((d(year, month, 7), "ספוטיפיי", 23.90 if month < 12 else 26.90, "פנאי"))
    return sorted(out)


all_card = card_rows(2026, 10, 31, 18) + card_rows(2026, 11, 30, 20) + card_rows(2026, 12, 20, 14)
refund = (d(2026, 12, 12), "סופר פארם", -45.00, "פארמה")
all_card.append(refund)
all_card.sort()

wb = Workbook()
ws = wb.active
ws.title = "עסקאות בארץ"
ws.append(["פירוט עסקאות"])
ws.append(["כרטיס ישראכרט המסתיים ב-4321 (דוגמה)"])
ws.append([])
ws.append(["תאריך רכישה", "שם בית העסק", "סכום עסקה", "מטבע עסקה", "סכום חיוב", "מטבע חיוב",
           "מס' שובר", "פירוט נוסף", "ענף"])
for i, (date, name, amount, sector) in enumerate(all_card):
    note = "תשלום 2 מתוך 3" if name == "הולמס פלייס" and date.month == 11 else ""
    ws.append([date.strftime("%d/%m/%Y"), name, amount, "₪", amount, "₪", str(700000 + i), note, sector])
ws.append(["", "סה\"כ לחיוב", None, None, round(sum(a for _, _, a, _ in all_card), 2), "₪"])
abroad = wb.create_sheet("עסקאות בחו\"ל")
abroad.append(["כרטיס ישראכרט המסתיים ב-4321 (דוגמה)"])
abroad.append(["תאריך רכישה", "שם בית העסק", "סכום עסקה", "מטבע עסקה", "סכום חיוב", "מטבע חיוב",
               "מס' שובר", "פירוט נוסף", "ענף"])
abroad.append(["14/12/2026", "AMAZON MKTPLACE", 25.00, "USD", 91.75, "₪", "800001", "", "קניות ברשת"])
abroad.append(["17/12/2026", "BUDAPEST CAFE", 12.50, "EUR", None, None, "800002", "", "מסעדות"])  # not billed yet
wb.save(OUT / "isracard_synthetic.xlsx")

# A second card as a Windows-1255 CSV, the encoding older Israeli exports use.
with open(OUT / "isracard_card2_synthetic.csv", "w", encoding="cp1255", newline="") as f:
    w = csv.writer(f)
    w.writerow(["כרטיס המסתיים ב-8765 (דוגמה)"])
    w.writerow(["תאריך רכישה", "שם בית העסק", "סכום עסקה", "סכום חיוב", "ענף"])
    for date, name, amount, sector in card_rows(2026, 12, 20, 5):
        w.writerow([date.strftime("%d/%m/%y"), name, f"{amount:.2f}", f"{amount:.2f}", sector])

print("wrote", sorted(p.name for p in OUT.iterdir()))
print("bank opening balance 2026-09-30:", 8250.40, "closing:", balance, "lines:", len(rows))

# ---------------------------------------------------------------- bank PDF (Leumi printout-shaped)
# Text PDF laid out like a bank's "account statement" printout: header row on every page, the
# shekel sign as its own text piece, and a footer line. Rows are newest first.
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas

pdfmetrics.registerFont(TTFont("DejaVu", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"))
c = canvas.Canvas(str(OUT / "leumi_synthetic.pdf"))
COLS = {"date": 500, "desc": 415, "credit": 300, "debit": 190, "balance": 80}


def heb(text):
    """reportlab writes characters in the order given; PDF readers return Hebrew runs reversed,
    so Hebrew is written in visual order, as the bank's printout software does."""
    return text[::-1] if any("\u0590" <= ch <= "\u05ff" for ch in text) else text


def header(y):
    c.setFont("DejaVu", 9)
    c.drawString(505, y, heb("תאריך"))
    c.drawString(408, y, heb("סוג תנועה"))
    c.drawString(311, y, heb("זכות"))
    c.drawString(197, y, heb("חובה"))
    # The real printout splits this header into touching pieces: "י" + "תרה", a small gap, "מצטברת".
    w = lambda t: pdfmetrics.stringWidth(t, "DejaVu", 9)
    x_tara = 109
    c.drawString(x_tara + w("תרה"), y, heb("י"))
    c.drawString(x_tara, y, heb("תרה"))
    c.drawString(x_tara - 3 - w("מצטברת"), y, heb("מצטברת"))


def money(x, value, y):
    c.drawString(x + 12, y, f"{value:,.2f}")
    c.drawString(x, y, "₪")


pdf_rows = list(reversed(rows))
per_page = 15
for page_start in range(0, len(pdf_rows), per_page):
    c.setFont("DejaVu", 9)
    c.drawString(420, 790, heb("תאריך הפקה:") + " 20.12.2026")
    if page_start == 0:
        c.drawString(470, 750, heb("דף חשבון (דוגמה)"))
    y = 700
    header(y)
    for (date, _vd, desc, _ref, debit, credit, bal) in pdf_rows[page_start:page_start + per_page]:
        y -= 23
        c.drawString(COLS["date"], y, date.strftime("%d.%m.%Y"))
        c.drawString(COLS["desc"], y, heb(desc[:14]))
        if credit:
            money(COLS["credit"], credit, y)
        if debit:
            money(COLS["debit"], debit, y)
        money(COLS["balance"], bal, y)
    c.drawString(200, 60, heb("לא כולל תנועות שבוצעו היום ותנועות הממתינות לביצוע"))
    c.drawString(40, 40, f"{page_start // per_page + 1}/2")
    c.showPage()
c.save()
print("wrote leumi_synthetic.pdf")
