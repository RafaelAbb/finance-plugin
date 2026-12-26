# Architecture

One server program with one data folder. Everything a household's agents and people see comes from it.

```mermaid
flowchart TB
  person["A person (browser or home-screen app)"] -->|"pages, signed in with email and password"| server
  agent["Any AI agent or app (MCP)"] -->|"key in a header, or OAuth sign-in"| server
  script["Scripts (curl)"] -->|"/api/import, /api/… + a connection key"| server
  subgraph server["Finance server (server/)"]
    front["Front door: routes each request to the space of its key, token or account"]
    mcp["MCP: about 60 tools, filtered by the key's scopes"]
    pages["Pages: / home, /demo, /full, /upload, /join, /reset, /invite"]
    parse["File reading: xlsx, CSV, HTML .xls, text PDF"]
    model["Tracking, forecasts, alerts, investments math"]
    auth["Accounts (Better Auth), keys, scopes, OAuth, spaces"]
  end
  server -->|writes| data[("Data folder: finance.db, ledger.db, backups/, spaces/<id>/")]
  server -->|"prices by symbol"| yahoo["Yahoo Finance (public prices)"]
  server -->|"dollar rate"| boi["Bank of Israel rates (through Frankfurter)"]
  server -->|"headlines by holding name or search words"| news["Google News RSS"]
```

## Where data lives

| Data | File | Written by |
| :- | :- | :- |
| Transactions, accounts, categories, payee rules, monthly budgets | `ledger.db` | imports, category changes, hand-entered rows |
| Investment activities, holding names and classes, hand-entered prices | `ledger.db` | `add_investment_activities`, `set_manual_prices` |
| Keys (SHA-256 only), key events, invitations (hashed), OAuth clients and tokens (hashed) | `finance.db` | the site's settings, the CLI, sign-ins |
| People's accounts: email, password hash, sessions (one file for the whole server) | `accounts.db` | sign-in, invitations, the CLI |
| Edits made in the transactions table (the file's values stay underneath) | `finance.db` | the site, `edit_transaction` |
| Reports and alerts, goals, planned expenses, insurance coverages, pension products | `finance.db` | agents and imports |
| Daily ledger copies (14 kept), each tested by opening it | `backups/` | the server |
| Other households (spaces): the same two files and backups each | `spaces/<id>/` | that space only |

Nothing leaves the server except the market-data and news requests above, which carry the symbols of what
is held, and for news a holding's name or the search words set for it (`FINANCE_NEWS=0` stops the news
requests), and the daily look at the project's releases.

## Requests and keys

- People sign in with an email and a password (`src/accounts.ts`, on Better Auth, MIT): a session
  cookie, 30 days. Each account belongs to one space and names one person in that space's keys table,
  whose row still decides what they may do; removing the person ends the account. Nobody signs up on
  their own: an account is made from a person's key once (or the first start's setup code), from an
  invitation to join a space, or from an invitation to a new space. A change made with the cookie must
  come from the site's own pages. Passwords are reset with a one-time link an admin makes, or from the
  machine (the CLI, or two settings read once at start); no email is sent.
- Agents and scripts carry a key (`Authorization: Bearer fin_…`) or an OAuth access token (`fot_…`).
  Keys are `fin_<prefix>_<secret>` with 256 random bits; the server keeps their SHA-256 and compares in
  constant time. `/mcp` never takes a session cookie.
- Scopes: `read`, `import`, `reports`, `categorize`, `investments`, `admin`. MCP tools and HTTP routes
  check the scope; a key only sees the tools it may call.
- Kinds: a **person** row is a person (who signs in with their account) and may make **connection**
  keys for their own AI apps, never with more than they may and never `admin`; those stop when the
  person is removed or lowered. `admin` (people, keys, spaces) is a person's only, and only from a
  signed-in session; on a server updated from personal keys, a person's key manages until that person
  makes an account. Whether personal keys still work as keys is a setting of each space
  (`person_keys`: on for servers that had them, off for new ones); while on, their use on /mcp is noted
  so the settings can point at the agent to move to its own key.
- OAuth (`src/oauth.ts`): dynamic client registration, PKCE, a 5-minute one-time code, 1-hour access
  tokens and 90-day rotating refresh tokens. The person approves on the server's page, signed in; the
  approval makes a connection key, and every token checks that key (by its id) on each use. The tokens
  of one approval share a grant: revoking one, or reusing a spent refresh token, ends them all. App
  registrations nothing uses are removed after a day.
- Spaces (`src/spaces.ts`, `src/front.ts`): each space has its own store, ledger, service and app.
  The front door finds the space whose store issued the key (or the space an OAuth token was approved
  in) and hands the request to that space's app only. Work done for a space writes no details to the
  server's log (`src/log.ts`).
- Wrong keys from one address are slowed down after 20 tries in 10 minutes; a valid key always gets in.
  Sign-in and password resets have Better Auth's own limits per address.
- The demo (`src/demo.ts`): an invented household in a temporary folder outside the data folder, with
  no keys and no accounts, served at `/demo` to anyone. It answers only the page's reads; edits stay in
  the visitor's browser.

## Import

1. A file arrives as base64 (`import_statement`) or raw bytes (`/api/import`, `/upload`).
2. `parse/table.ts` reads the bytes, not the name: xlsx, the HTML tables some banks save as `.xls`, CSV
   in UTF-8, UTF-16 or Windows-1255, or a text PDF statement (`parse/pdf.ts`, columns found from each
   page's header). Parsers have size, row, column and cell limits.
3. `parse/statement.ts` finds the header rows, maps columns by their Hebrew header words and returns
   transactions in agorot, each with a stable imported id (a hash of source, card, date, amount, payee,
   reference and the n-th identical row), so overlapping uploads never count twice.
4. The bank account is the source of truth for money that left. A bank line that pays a card bill is
   spending (`תשלום כרטיס אשראי`); card statements go to a `פירוט <issuer>` detail account that only
   breaks that money down, and is never added again. Card lines are tied to the bill that pays them by
   the card's charge date.
5. Money that moves rather than goes (buying securities, changing shekels to foreign currency, moving
   between the household's own accounts, a loan received) goes to movement categories, shown apart.
6. `ledger/own.ts` stores the rows: a row already there (same account and imported id, or the same
   amount within 7 days, same payee first) is matched, not doubled, and keeps its own payee, category
   and notes. Payee rules (a payee, or a payee and amount) set the category of new rows. This matching
   and the category learning follow Actual Budget's logic (MIT; `src/vendor/actual`, see NOTICE.md).

## What the screens and tools compute

- **Tracking** (`model/tracking.ts`, the home page): where the money went this month, by display group,
  compared with the same days of last month. A charge seen 3 months in a row is a fixed charge.
- **Months, pace, forecast, recurring** (`model/*.ts`): monthly totals, spending pace, the bank balance
  projected 30–90 days with recurring charges and card bills, and `can_i_afford`.
- **Investments** (`invest/own.ts`): quantities from activities, daily prices from Yahoo (or the last
  hand-entered price for a fund with no feed), dollars at each day's Bank of Israel rate, cost at
  average cost. Written for this server.
- **Reports and alerts** (`reports/*.ts`): weekly summary, price jumps and stale prices, headlines.
- **Data health**: each account's date range, card months with bills no statement explains, and
  uncategorized spending, so a missing file shows before a total is trusted.

## Code map

```
server/src/index.ts       start-up: stores, keys, spaces, daily backups, settings applied once
server/src/front.ts       the front door (spaces) and the invitation page
server/src/accounts.ts    people's accounts (Better Auth), resets, invitations made into accounts
server/src/account-pages.ts  the join and reset pages
server/src/demo.ts        the invented household (npm run demo, and the site's demo)
server/src/app.ts         HTTP routes and pages for one space
server/src/mcp/tools.ts   the MCP tools and the server's instructions to agents
server/src/service.ts     everything the routes and tools share
server/src/ledger/        the ledger (own.ts), table edits (edited.ts), backups and checks (care.ts)
server/src/invest/own.ts  investments
server/src/parse/         reading statement, insurance and PDF files
server/src/model/         the money math, as pure functions
server/src/store/db.ts    keys, reports, edits and the rest of finance.db
server/src/oauth.ts       sign-in for AI apps
server/src/spaces.ts      separate households on one server
server/assets/            the pages (home.html/js, full.html/js), icons, the glass menu
```
