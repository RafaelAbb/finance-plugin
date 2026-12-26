---
name: finance-weekly
description: The household's weekly finance routine, run as a workflow of other skills in order - bring in the week's statement files (finance-import), put new payees into categories (finance-categorize), then write the weekly report (finance-reports) - stopping for the user's approval where each step needs it. Works with the household's finance server, or with no server from the files alone. Use when the user does the weekly upload, says "weekly finances", or on a weekly run they set up.
metadata:
  version: "0.4.0"
---

# The weekly finance routine

A workflow: it runs other skills in order and adds nothing of its own. Each step says what it takes in,
what it gives out, and where it stops for the user. A later step quotes the numbers an earlier step gave;
it never works them out again, and never adds numbers up itself.

## Where the data comes from

Decide the source once, at the start, and use it for every step: **the finance server** when its tools
are connected, otherwise **the statement files** the user gives, read with the reader that comes with
finance-import. Say in one line which it is. With files only, say before step 1 what that run can't do:
nothing is kept, categories are a proposal, and the report has no net worth, investments or comparison
with last week unless the user gives last week's report.

## Steps

### 1. Bring in the files (finance-import)
- **In:** this week's bank and card files from the user (as long a range as the bank allows; overlaps
  are safe).
- **Out:** per file, the institution, date range, new rows and warnings; the latest date across the
  files ("data up to").
- **Stops:** on the server, after the preview, if a range or a count looks wrong. If a card file is
  missing for a month the bank paid, say so and ask whether to go on without it.

### 2. Categories for new payees (finance-categorize)
- **In:** the payees with no category, for the dates step 1 brought in (server:
  `list_uncategorized_payees` with `days` covering step 1's range; files: `payeesWithoutCategory`).
- **Out:** the approved list, payee → category; on the server, how many rows changed.
- **Stops:** always, for the user's approval of the list. If the user wants to skip this week, go on; the
  report then says how much is uncategorized.

### 3. The weekly report (finance-reports)
- **In:** the totals (server: `get_dashboard` after step 2; files: the reader's `bank` and `cards` for
  the month), step 1's "data up to" and any missing files, step 2's count of changed rows.
- **Out:** the report, written as finance-reports says, quoting step 1 and step 2 where it mentions
  them ("12 new rows up to 24.12; 5 payees categorized"). On the server it is saved with `write_report`
  (`kind: "weekly"`); with files only, it goes to the user and is not kept.
- **Stops:** no; tell the user what stood out in one or two lines.

## After
Where you can run tasks on a schedule, offer once a weekly reminder to download the files, and set it up
only on the user's yes.
