# Testing

All test data is synthetic. Never put a real statement in this repo; `.gitignore` blocks the usual
folders, and `scripts/validate.py` fails on files that look like exports or keys.

## Layers

| Layer | What | Where | Needs |
| :- | :- | :- | :- |
| Unit | File reading (dates, headers, columns, signs, PDF, HTML limits), imports and matching, card bills, tracking and the other money math, accounts (sign-in, invitations, claims with a key, reset links, the move off personal keys, password-guess limits), keys, scopes, OAuth (one grant ends as a whole), spaces (every route tried with another space's key), the demo (no real route answers a demo visitor), odd query values | `server/test/unit` | Node 22 |
| End to end | A fresh server over HTTP through MCP with real keys: dry run, import, overlapping files, card files, balances against the files, the dashboard, categorizing, a manual fund with prices, shared reports, a revoked key | `server/test/e2e` | Node 22 |
| Repo checks | Plugin manifest, skills, no secrets or exports, the dashboard template copy | `scripts/validate.py` | Python 3 |

## Run

```bash
cd server
npm ci
npm run fixtures        # writes the synthetic files to test/fixtures/generated/ (needs Python with openpyxl and reportlab)
npm test                # unit tests
npm run test:e2e        # end to end
npm run typecheck
cd .. && python3 scripts/validate.py
```

## Synthetic files

`test/fixtures/make_fixtures.py` writes:
- `leumi_synthetic.xlsx`: a checking account, newest first, title rows, debit, credit and balance
  columns, date cells; three months with salary, rent income and card bills.
- `leumi_december_synthetic.xls`: the same December as an HTML table saved as `.xls` (overlap test).
- `leumi_synthetic.pdf`: a text PDF statement.
- `isracard_synthetic.xlsx`: one card, domestic and abroad sheets, a sector column, a refund, a totals
  row and a foreign row not billed yet.
- `isracard_card2_synthetic.csv`: a second card in Windows-1255 with two-digit years.

`npm run demo -- <folder>` makes a whole demo household (see docs/self-hosting.md), for trying the
pages by hand.

## When a new bank's file arrives

Try it locally only, outside the repo, against a test data folder:
```bash
DATA_DIR=/tmp/test-data npm run cli -- import /path/outside/the/repo/file.xlsx
```
If a column is not recognized, add its header word to `parse/statement.ts`, add a synthetic row in that
shape to the fixture generator and a unit test. Never commit the real file.
