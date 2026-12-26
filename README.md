# Finance plugin

A household finance server for Israeli bank and credit-card exports, with a phone-friendly site and an
MCP connection for AI agents. You download statement files by hand, upload them, and every person and
agent you allow reads the same numbers from your own server. No bank passwords anywhere.

<table>
<tr>
<td><img src="docs/screenshots/home.png" width="200" alt="Home screen: a ring of this month's spending by group, with a bar and amount for each group"></td>
<td><img src="docs/screenshots/home-category.png" width="200" alt="Home screen with one group picked: the ring highlights it and its transactions are listed"></td>
<td><img src="docs/screenshots/spending.png" width="200" alt="Spending screen: monthly totals as bars, and this month against last month per group"></td>
</tr>
<tr>
<td><img src="docs/screenshots/market.png" width="200" alt="Market screen: portfolio value, change since purchase, and the portfolio against three indices"></td>
<td><img src="docs/screenshots/settings.png" width="200" alt="Settings: people with their emails and invitations, keys for agents that start view-only, separate spaces, and the demo switch"></td>
<td><img src="docs/screenshots/invite.png" width="200" alt="Invitation page: a new, empty space for the person, who picks an email and password and becomes its admin, and an honest note about who holds the files"></td>
</tr>
<tr>
<td><img src="docs/screenshots/sign-in.png" width="200" alt="Sign-in page: email and password, a first-time setup with a key or setup code, and a button to try the demo"></td>
<td></td>
<td></td>
</tr>
</table>

<sub>Screenshots from the demo data (`npm run demo`): an invented household, invented numbers.</sub>

## What it does

- **Imports** Israeli bank and card statements: Leumi checking account (PDF printout, xlsx, CSV, or
  the HTML ".xls" some banks produce), Isracard and Max card exports, and an insurance-portfolio
  export. Overlapping files never count twice.
- **Shows where the money went**: this month by display group against the same days of last month,
  fixed charges (anything charged 3 months in a row) apart, month-by-month totals, a transactions
  table you can edit, spending pace, a cash forecast, recurring charges and "can I afford this?".
- **Follows investments**: holdings, value over time at each day's Bank of Israel dollar rate,
  indices beside it, funds with hand-entered prices, and headlines about what you hold.
- **Counts money once**: a card bill paid from the bank is the spending; the card's own lines only
  break it down. Investments, currency changes and transfers between your own accounts are shown apart.
- **Shares**: people sign in with an email and a password, by invitation; each agent gets a key of its
  own, view-only to start, and no agent can manage people or keys. AI apps can also connect by signing
  in (OAuth). Reports and alerts are kept on the server.
- **Separate households on one server** ("spaces"): the owner invites someone, who gets a new, empty
  space of their own and becomes its admin. Nobody else on the server can see it.
- **A demo on the sign-in page**: the site over an invented household, with no account.

## Licence

**PolyForm Noncommercial 1.0.0** ([LICENSE](LICENSE)): free to use, change and share for any
non-commercial purpose, such as your own household's finances. Commercial use is not allowed. This is
a source-available licence, not "open source" in the OSI sense. Third-party code keeps its own
licences ([NOTICE.md](NOTICE.md)).

## Try it in two minutes

```bash
cd server
npm ci
npm run dev                          # then open http://localhost:8080 and press the demo button
```
Or try the whole server on its own invented household: `npm run demo -- ./demo-data`, then
`DATA_DIR=./demo-data npm run dev`, open the site and paste the setup code from
`demo-data/first-key.txt`. The demo has no market data unless the machine can reach Yahoo Finance;
everything else works offline.

## Run your own

The server is one program with one data folder, and needs no other service. With Docker:
```bash
git clone https://github.com/RafaelAbb/finance-plugin.git && cd finance-plugin
docker compose up -d --build
docker compose exec finance cat /data/first-key.txt    # a one-time setup code, written on first start
```
Or with Node 22, in the same folder: `cd server && npm ci && npm run build && DATA_DIR=./data node dist/index.js`
(the code is then in `server/data/first-key.txt`).

Either way only that machine can reach it at first, because the server speaks plain http; an https
address in front opens it to a phone and to other people (docs/self-hosting.md).

Then open http://localhost:8080 on that machine, paste the setup code and pick your email and password: a
new server opens on that step by itself. Upload files on `/upload`, invite people and make keys for agents in settings. An https
address, backups, updates and every setting: [docs/self-hosting.md](docs/self-hosting.md).

## Connect an AI agent

Any MCP client works; the plugin is optional.

- **With a key** (most clients): a person makes a key for the agent in the site's settings (it starts
  view-only), then the address `<server>/mcp` and the key in the header `Authorization: Bearer fin_…`.
  In a connector form, pick "API key" sent as a Bearer token.
- **By signing in** (OAuth 2.1, PKCE, dynamic registration): set `FINANCE_PUBLIC_URL` to the server's
  https address, then add `<server>/mcp` with OAuth sign-in. The person approves on the server's page,
  signed in to their account, choosing view only or view and edit.
- **Address only** (no header field): `<server>/mcp/<key>` when `FINANCE_ALLOW_KEY_IN_URL=1`. The key
  then shows in request logs.
- **As a plugin** (clients that install plugins from a git repository): install this repository and
  fill in `server_url` (no trailing slash) and `api_key`. The skills in `skills/` teach the agent how
  to import, categorize, report and onboard someone new, and run the weekly routine. Each asks for a
  kind of data, not one source: with no server connected they work from the statement files themselves
  (with less: nothing is kept), and say so.

An agent with no other instructions can start from [AGENTS.md](AGENTS.md).

## Pages

| Address | What |
| :- | :- |
| `/` | where the money went this month, spending month by month and the transactions table, the market, settings |
| `/upload` | upload bank, card and insurance files |
| `/full` | the fuller dashboard: forecast, recurring charges, goals, pension, rental, insurance |
| `/demo` | the same site over an invented household, for anyone (the owner can hide it) |
| `/join/<link>` | the page an invited person opens to make their account |
| `/reset?token=…` | a one-time link from an admin to pick a new password |
| `/invite/<link>` | the page an invited person opens to make their own space |

People sign in once per device with their email and password. The pages can be added to a phone's
home screen.

## People, keys and permissions

People sign in with an account; agents and scripts use keys. What either may do is set by scopes:

| Scope | Allows |
| :- | :- |
| `read` | everything shown on the pages and in the read tools |
| `import` | uploading statement, insurance and pension files, adding rows by hand |
| `reports` | writing reports |
| `categorize` | categories, payee rules, table edits, budgets, goals, planned expenses |
| `investments` | investment activities, hand-entered prices, holding names, indices |
| `admin` | people, keys and (for the first space's owner) spaces: a person's only, signed in to the site |

Keys are `fin_<prefix>_<secret>`; the server keeps only a SHA-256 of each, and shows a key once, when
it is made. A person can make keys for their own AI apps, never with more than they may do and never
with `admin`. Keys can also be made from the command line:
`npm run cli -- keys create <name> --kind connection --scopes read,reports`. Passwords are kept by
[Better Auth](https://github.com/better-auth/better-auth) (MIT) in `accounts.db` in the data folder;
a forgotten password is reset with a one-time link from an admin, or from the machine
(`npm run cli -- accounts reset-password <email>`).

Updating a server from 0.3.0 changes nothing for keys or connections already in use; each person picks
an email and password the next time they open the site. See
[docs/self-hosting.md](docs/self-hosting.md#updating-a-server-that-had-personal-keys-030-and-earlier).

## MCP tools

About 60 tools, each listed only for keys with its scope. The main ones:

| Area | Tools |
| :- | :- |
| Files | `import_statement` (with `dry_run`), `add_transactions` |
| Where the money went | `get_spending_by_group`, `get_monthly_totals`, `get_category_breakdown`, `get_transactions`, `get_dashboard`, `get_spending_pace`, `can_i_afford` |
| Data quality | `get_data_health`, `list_accounts`, `list_uncategorized_payees`, `get_storage_check` |
| Categories | `set_payee_category(ies)`, `categorize_transactions`, `edit_transaction`, `rename_category`, `merge_categories`, `remove_category`, `set_spending_groups` |
| Planning | `get_recurring`, `get_forecast`, `get_planned_expenses`, `get_goals`, `get_budget_status`, `get_tax_checklist` |
| Investments | `get_portfolio`, `get_holdings`, `add_investment_activities`, `set_manual_prices`, `get_investment_news` |
| Insurance and pension | `get_insurance`, `get_pension`, `set_pension_products` |
| Reports | `write_report`, `get_last_report`, `list_reports`, `build_weekly_report`, `get_alerts` |

Scripts can use the same key: `curl --data-binary @file.xlsx -H "Authorization: Bearer fin_…" "<server>/api/import?file_name=file.xlsx"`.

## Tidying the category list

`rename_category`, `merge_categories` and `remove_category` move rows, payee rules, budgets and the
screen's settings together. A larger change can be set once in `FINANCE_CATEGORY_PLAN` (JSON
`{id, steps}` with steps `merge`, `split`, `group`, `payee`, `payeeRule`, `create`, `retire`): at start
the server backs up, applies it once, keeps every row's old category in `backups/`, and
`FINANCE_CATEGORY_PLAN_REVERT=<id>` takes it back.

A JSON file with `"kind": "finance-plan"` uploaded on `/upload` applies statement files, payee
categories, single-row categories and hand-entered rows in one go; uploading it twice changes nothing
more. Such plans hold a household's data: keep them on your own machine.

## Privacy and security

- Your data stays in your data folder. What the server sends out: the symbols of what you hold (to
  Yahoo Finance, for prices and headlines), their names or the search words you set (to Google News, for
  headlines; `FINANCE_NEWS=0` stops all news requests), the dollar-rate request, and a daily look at the
  project's releases. Never amounts, quantities, payees or anything that says who you are.
- No bank or card passwords: files are downloaded and uploaded by people.
- Keys are hashed and passwords are salted hashes; wrong keys and passwords are slowed down; every route
  and tool checks its scope; people, keys and accounts are managed only by a person signed in to the site.
- A file is read apart from the rest of the server, with a time and memory limit.
- The log holds counts, not names or amounts (money lines only with `FINANCE_DETAIL_LOGS=1`); a space's
  work writes no details at all.
- Whoever runs the machine holds the files. The invitation page says so.

## Develop

```bash
cd server && npm ci
npm run fixtures     # synthetic statement files (Python with openpyxl and reportlab)
npm test && npm run test:e2e && npm run typecheck
cd .. && python3 scripts/validate.py
```
How it fits together: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Tests: [docs/TESTING.md](docs/TESTING.md).
Never commit a real statement or anything personal; tests and examples use invented data only.

## Contributing

Pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md), and report security holes privately
([SECURITY.md](SECURITY.md)). Changes are listed in [CHANGELOG.md](CHANGELOG.md); releases follow semver.
How agents are prompted to act (updates, reminders): [docs/agents-acting.md](docs/agents-acting.md).
Maintainers: [docs/maintaining.md](docs/maintaining.md).

## Layout

```
.claude-plugin/   plugin.json (settings: server_url, api_key) and marketplace.json
.mcp.json         points an MCP client at <server_url>/mcp with the key
AGENTS.md         where an AI agent starts
skills/           setup, import, categorize, dashboard, reports, insurance, planned expenses, and the
                  weekly workflow; finance-import/scripts/read-statement.mjs reads files with no server
server/           the server (TypeScript, Node 22), its pages, tests, Dockerfile and demo script
docs/             architecture, self-hosting, testing, maintaining, agents, screenshots
.github/          CI, release workflow, issue and PR templates, rulesets for main and tags
scripts/          validate.py (plugin, skills and repo hygiene checks)
```

## Credits

File readers and card-bill patterns from [Penny](https://github.com/Sergey-Bar/Penny) (MIT); import
matching and category learning follow [Actual Budget](https://github.com/actualbudget/actual) (MIT);
the glass menu is [simple-liquid-glass](https://www.npmjs.com/package/simple-liquid-glass) (MIT); icons
from [Lucide](https://lucide.dev) (ISC). Details and licence texts in [NOTICE.md](NOTICE.md).
