---
name: finance-import
description: Brings in Israeli bank and credit card statement files (Leumi and other bank exports, Isracard and Max cards) and the insurance-portfolio file, previews them first, and reports what they hold. Saves them on the household's finance server when one is connected; with no server, reads the files with the bundled statement reader and says what that can't do. Use when the user uploads or mentions a bank, card or insurance file, asks to update the finances, or does the weekly upload.
metadata:
  version: "0.4.0"
---

# Bringing in statement files

Data comes only from files the user downloads. Never log in to a bank, never ask for a bank password,
and never suggest automatic bank login.

## Where the data comes from

This skill needs **statement files**: the bank's and the cards' transaction exports. Use the first of
these that you have, and say in one line which one it was:

1. **The finance server**, when its tools are connected (`import_statement`, `get_data_health`). The
   rows are saved there, overlapping files never count twice, and the other skills can use them.
2. **No server: the files themselves**, read with the statement reader that comes with this skill:
   `node skills/finance-import/scripts/read-statement.mjs <file>...` (in this plugin's folder; Node 22,
   nothing to install). It uses the server's own file parsers, prints JSON, and saves nothing. Tell the
   user plainly that nothing is kept: the next run needs the files again, and categories, rules and
   reports need a server (the finance-setup skill sets one up).
3. **Neither**: ask the user for the files (see below). Never type figures from a screenshot or from
   memory instead of a file.

Take each figure from one source only. Never add the server's numbers to the reader's, and never add
numbers up yourself: the server and the reader give the totals.

## Which files
- Bank (Leumi and others): checking-account transactions, as long a range as the bank allows. The xlsx,
  CSV, or the HTML table that banks save as `.xls`. The server also reads the account-statement PDF
  printout; the reader does not (it says so).
- Cards (Isracard, Max): the transactions export (xlsx or CSV), up to two years back. Every sheet is
  read; rows charged in dollars or euros from the card's foreign-currency wallet are left out, because
  the shekel cost of filling the wallet is its own row.
- Insurance: the portfolio export from the Capital Market Authority's site (see finance-insurance).
- An old binary `.xls` or a scanned (image) PDF cannot be read. Ask the user to save it as `.xlsx` or CSV.

## Steps with the server

1. **In:** each file's bytes (base64) and name. Call `import_statement` with `dry_run: true`. Leave
   `source` as `auto` unless detection picked the wrong institution.
2. **Out:** a preview per file: institution, date range, rows found, warnings. **Stop** if the range or
   the count looks wrong, and ask.
3. Call `import_statement` again without `dry_run`. Rows already there come back as `alreadyImported`.
4. **Out:** per file, one or two lines: new transactions, the date range, warnings in plain words.

## Steps with the reader (no server)

1. **In:** the file paths. Run the reader on all of them at once (so a file given twice counts once).
2. **Out:** from its JSON, per file: institution, kind, date range, rows, warnings (`files`); per month
   from the bank file: money in, money out and net (`bank`); per month from the card files: where the
   card money went by the card company's category (`cards`). Read `howToUse` and `cannot`, and say what
   the reader can't give.

## Reading results
- Amounts are integer agorot, from the server and the reader alike. Divide by 100: ₪1,234.50.
- The bank file is the truth for totals: a card bill the bank paid counts as spending once. Card lines
  only show where that card money went, by category; they are never added to the totals. On the server,
  the dashboard's `cardDetailCoverage` says what share of the card bills the card files explain.
- Buying securities and converting shekels to foreign currency are moves of money, not spending.
- `openingBalanceSet: true` (server) means the account's starting balance came from the file.
- `skippedRows` are titles, totals and blank lines. Mention them only if the number is large.

## After
Offer the dashboard (finance-dashboard) and, if many payees have no category, categorizing them
(finance-categorize). The weekly run of all three is finance-weekly.

## Privacy
The files hold personal financial data. Use them only for this. Never copy their contents into shared
memory, notes, a repository or another tool.
