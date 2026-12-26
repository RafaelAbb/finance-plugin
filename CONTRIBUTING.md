# Contributing

Thanks for helping. Bug reports, fixes for new statement formats, and improvements to the screens
are all welcome.

## Never share real financial data

Not in issues, pull requests, tests, fixtures, screenshots, logs or discussions: no real statements,
names, payees, amounts, account or card numbers, keys or server addresses. When a file from your bank
is not read correctly, describe its columns and header words, or make a small invented file in the
same shape. Tests and screenshots use invented data only (`npm run fixtures`, `npm run demo`).

## Set up

```bash
cd server
npm ci
npm run fixtures     # synthetic statement files (Python with openpyxl and reportlab)
npm run demo -- ./demo-data && DATA_DIR=./demo-data npm run dev   # try the site with invented data
```

## Before you open a pull request

```bash
cd server && npm run typecheck && npm test && npm run test:e2e
cd .. && python3 scripts/validate.py
```

- Keep a change to one thing, and add or update a test for it.
- A new bank or card format: add its header words in `server/src/parse/statement.ts`, a synthetic
  file in the same shape to `server/test/fixtures/make_fixtures.py`, and a test.
  Then rebuild the skills' reader (`npm run build:skill-reader`), so it reads the new format too.
- Pages: keep the rules the screens follow (an open sheet freezes the page behind it and closes on a tap
  outside; pulling down at the top reloads; sheets that slide up close by dragging their top edge).
- Settings that hold a household's own data go in environment variables, never in code.
- Log lines hold counts, not names or amounts.
- Note user-visible changes under "Unreleased" in `CHANGELOG.md`.

## Writing a skill

Every skill in `skills/`, now and later, follows these rules:

- **Ask for a kind of data, not one source.** A skill says what it needs (statement files, the payees
  with no category, this month's totals) and takes it from the first source it has: the finance server
  when its tools are connected; otherwise a file the user gives, read with the statement reader
  (`skills/finance-import/scripts/read-statement.mjs`), or another connected source that holds that kind
  of data; otherwise it asks the user.
- **Say which source was used and what it can't give.** One line to the user. The reader prints what it
  can't do under `cannot`.
- **One source per figure.** Never add a figure from one source to a figure from another (the server's
  total and a file's, or a card total and the bank's money out, which already holds the card bill).
- **No figures made up or worked out by the agent.** Totals come from the server's tools or from the
  reader. When the reader lacks a total a skill needs, add it to `server/src/skill-reader/`, rebuild
  with `npm run build:skill-reader`, and test it in `server/test/unit/skill-reader.test.ts`.
- **Workflows are skills too.** A workflow (like `finance-weekly`) runs other skills in order and adds
  nothing of its own. For each step it states what goes in, what comes out, and where it stops for the
  user's approval. A later step quotes the numbers an earlier step gave, instead of working them out
  again.
- The reader is built from the server's own parsers into one file that runs on Node 22 with no install.
  CI checks that the built file matches its source.

The idea of chaining skills into workflows comes from Anthropic's knowledge-work-plugins (Apache-2.0);
no text from it is copied here.

## How a pull request is reviewed

CI runs the tests, the type check, the build, the repo checks, a secret scan and a dependency check.
A first-time contributor's run waits for a maintainer to approve it. Then the code owner reviews; every
conversation needs to be resolved, and pull requests are squash-merged into `main`.

## Licence of contributions

By contributing you agree that your contribution is licensed under the project's licence,
[PolyForm Noncommercial 1.0.0](LICENSE), and that you have the right to contribute it.

## Security

Never report a security hole in a public issue. See [SECURITY.md](SECURITY.md).
