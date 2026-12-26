---
name: finance-insurance
description: Shows the household's insurance picture from the insurance-portfolio file of Israel's Capital Market Authority (הר הביטוח) - monthly premiums by company, coverage by kind, possible duplicate coverage and policies ending soon - from the household's finance server, or with no server from the file itself, read with the bundled reader. Use when the user uploads that file, asks what insurance they have or pay for, or asks about duplicate insurance.
metadata:
  version: "0.4.0"
---

# Insurance picture

## Where the data comes from

This skill needs **the list of the household's insurance coverages and premiums**. Use the first of
these that you have, and say in one line which one it was:

1. **The finance server** (`get_insurance`), when the file was brought in there (finance-import). The
   picture stays on the server.
2. **No server: the file itself**, read with `node skills/finance-import/scripts/read-statement.mjs
   <file>` (see finance-import). It prints the same picture under `insurance`, with ID and policy
   numbers turned into short tags, and keeps nothing. Or another connected source that lists the same
   coverages.
3. **Neither**: ask for the file (below).

Take each figure from one source only, and quote the totals the server or the reader gives; never add
premiums up yourself.

## Getting the file
The file comes from the Capital Market Authority's site (harb.cma.gov.il): the user signs in there and
downloads the list of policies as Excel. On the server, a new file replaces the picture; the server
keeps no ID or policy numbers, only tags that group coverages by person and by policy.

## Showing it
Amounts are agorot per month; divide by 100.
1. One line: the monthly total and how many companies, with the file's date (`asOf`). If the file is
   older than about six months, say so.
2. By company: monthly premium and number of coverages.
3. By kind (`byCategory`): one line per kind, naming the company and whether it is the health fund's
   plan (`block: "shaban"`) or a policy.
4. `endingSoon`: name each coverage whose period ends within 60 days, with the date. Say that group
   policies are often renewed by the employer or group, and that the user can check with the employer
   or the company. Do not say it will lapse.
5. `possibleOverlaps`: present each as something to check, never as a confirmed duplicate. Read its
   `note`: a coverage named "משלים שב״ן" is built to top up the health fund's plan, so holding both is
   normal.

## Limits
- This is a summary of what the file lists, not insurance advice. Never tell the user to cancel or
  switch a policy; switching is their step, with their agent or the company.
- The file lists coverages and premiums only. It does not show the terms, sums insured or exclusions,
  so say that comparing coverage depth needs the policy documents.
