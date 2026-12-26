---
name: finance-categorize
description: Puts payees with no category into spending categories, with the user's approval, so later imports follow the same choice. Works from the household's finance server when connected, or from statement files read with the bundled reader (then only as a proposal, nothing saved). Use when the dashboard shows a large uncategorized share, after an import, or when the user asks to fix or change categories.
metadata:
  version: "0.4.0"
---

# Categorizing payees

## Where the data comes from

This skill needs **the payees that have no category, with how much and how often each was paid**. Use
the first of these that you have, and say in one line which one it was:

1. **The finance server** (`list_uncategorized_payees`, `set_payee_categories`): the choice is saved,
   past rows change, and later imports follow it.
2. **No server: statement files**, read with `node skills/finance-import/scripts/read-statement.mjs
   <file>...` (see finance-import). Card files carry the card company's own category; bank rows
   carry none. Without a server you can only **propose** categories: say that nothing is saved and that
   later files will need the same choices again, and give the approved list as plain text the user can
   keep. Or another connected source that holds the household's transactions with payees.
3. **Neither**: ask for the files.

Take each figure from one source only, and use the totals the server or the reader gives; never add
amounts up yourself.

## Steps

1. **In:** the payees with no category. Server: `list_uncategorized_payees` (default 90 days; each row
   has the payee, total in agorot, negative = spending, and count). Reader: `payeesWithoutCategory` (payee, total, rows),
   which it works out from the bank lines and any card lines that came without a category.
2. **Out:** one short list, payee → proposed category, the biggest first. Reuse category names that
   already exist (server: `get_dashboard` → `expensesByCategory.rows`, or earlier transactions; reader:
   the card files' categories) before inventing new ones. Keep names short and in the user's language.
3. Mark any payee you are unsure about with a question mark instead of guessing. A private person's
   name (a transfer to someone) is not a store; ask what it was.
4. **Stop** for the user's approval or corrections. Never categorize without it.
5. **Server only:** apply the approved list with one `set_payee_categories` call (up to 100 pairs), or
   `set_payee_category` for one. Each updates past transactions and adds or retargets a rule. A payee
   not found comes back with an error; the rest still go through.
   - Wallet apps (Bit, PayBox) never get a payee rule: each payment goes to someone else, so the server
     refuses it. Categorize those rows one at a time with `categorize_transactions`, and leave the rest
     in לבירור for the user.
   - Money coming in (salary, grants, benefits, interest, dividends) goes in an income category: pass
     `income: true`. An income category keeps it counted as income; a spending category would count it
     as a refund.
   - When one payee mixes kinds of spending (a voucher site selling groceries and cinema tickets), set
     the payee's usual category, then fix single rows with `categorize_transactions`. It adds no rule.
   - Money no statement covers, such as payments made from a Bit balance, can go in an account of its
     own with `add_transactions`, only with the user's approval. Leave out anything already on a
     statement, or it counts twice.
   - Leave out payees with money both in and out that the user hasn't explained.
6. **Out:** how many transactions changed (server), or the approved list as text (no server); offer the
   refreshed dashboard.

## Suggested category names (Hebrew)
מזון וצריכה, מסעדות וקפה, דלק ותחבורה, חשבונות בית (חשמל, מים, ארנונה, גז), תקשורת, ביטוחים, בריאות ופארם,
ביגוד, פנאי ומנויים, ספורט, חינוך, מתנות, דיור (משכנתא/שכירות), עמלות בנק, משיכת מזומן.

Bank exports without categories usually have a few recurring descriptions covering most rows: debit
card purchases, card bills (already handled), salary, mortgage, standing orders, cash withdrawals, bank
fees. Start with those. Debit card purchases show only the bank's description, not the store, so they
get one category until a debit card statement is brought in.

Card files already carry the issuer's sector (ענף) as the category. Keep those unless the user wants to
merge them into their own names.
