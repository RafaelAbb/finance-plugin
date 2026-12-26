---
name: finance-reports
description: Writes and reads the household's shared finance reports (weekly summary, alerts), comparing each with the previous one. Reports are kept on the household's finance server when one is connected; with no server, writes the summary from statement files read with the bundled reader, for the user to keep. Use when a weekly import is done, when the user asks how the month or week went, or when another agent's latest report should be read or summarized.
metadata:
  version: "0.4.0"
---

# Finance reports

## Where the data comes from

This skill needs **this period's totals and the previous report**. Use the first of these that you
have, and say in one line which one it was:

1. **The finance server**: `get_dashboard` for the numbers, `get_last_report` for the previous report,
   `write_report` to keep the new one. Reports live there and are signed with the name of the key that
   wrote them, so agents can see who wrote what.
2. **No server: statement files**, read with `node skills/finance-import/scripts/read-statement.mjs
   <file>... [--month YYYY-MM]` (see finance-import). You can write the report and give it to the user,
   but it is not kept anywhere and has no previous report to compare with unless the user gives you that
   one too. Net worth and investments are not in the files: leave those parts out and say so.
3. **Neither**: ask for the files, or offer the finance-setup skill.

Take each figure from one source only, never mix two, and never add numbers up yourself: quote the totals
the server or the reader gives. Never write financial numbers to shared agent memory, notes or other
tools.

## Reading (server)
- `get_last_report` with `kind` (for example `weekly`) gives the newest one; `offset: 1` gives the one before it.
- `list_reports` shows titles, authors and dates.
- When summarizing a report someone else wrote, name the author and the date, and say if the data in it
  is older than the latest import.

## Writing a weekly report
1. **In:** the totals. Server: `get_dashboard`; note `dataUpTo`: the report covers data up to that date,
   not today. Reader: `bank` and `cards` for the month, and the files' `to` dates.
2. **In:** the previous report. Server: `get_last_report` with `kind: "weekly"`. Reader: only if the user
   gives it.
3. **Out:** the body, in the user's language, short, in this order:
   - One line: where the month stands (income vs expenses so far, and the net).
   - What changed since the last report: the two or three biggest category moves vs the same days last
     month, with amounts, as the tools give them.
   - Net worth now and its change since the last report (server only).
   - Investments: value and the week's market gain (server only). Information, not investment advice;
     never tell the user to buy or sell.
   - Anything that needs the user: missing card files, a large uncategorized share, an unusual charge.
   - The source in the last line: the server, or which files and their dates.
4. **Server:** call `write_report` with `kind: "weekly"`, a dated title, the Markdown body, and `data`
   holding the key numbers exactly as the tools returned them (income, expenses, net, netWorth,
   investmentsValue, topCategories), so the next report can compare exactly. **No server:** give the
   body to the user and say it is not kept.
5. Tell the user in one or two lines what stood out, and where the report is.

## Alerts (server)
Use `kind: "alert"` for a single finding that needs attention (for example a charge far above that
payee's usual amount). One finding per report, with the transaction date, payee and amount.

## Kinds
Lowercase words with dashes: `weekly`, `monthly`, `alert`, `review`. Reuse existing kinds (`list_reports`)
before inventing a new one.
