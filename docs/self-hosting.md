# Running your own finance server

The server is one program with one data folder. It runs anywhere that can run a container or
Node 22: a home server, a small cloud machine, a hosting service, or the computer of an AI agent that
has one. Nothing in it depends on a particular host.

## What a host must give

| Need | Why |
| :- | :- |
| Runs all the time, and starts again after a restart | AI apps and the site reach it whenever they ask |
| Keeps its files across restarts and updates | the data folder holds every transaction, key and report |
| An https address reachable from outside | the site on a phone, and AI apps that connect from their own servers |
| A backup of the data folder, kept elsewhere | a lost disk would otherwise lose everything |

Without an outside address the server still works for whoever runs on the same machine (local mode,
below), but not for phones or other people.

## Run it

**Docker Compose** (the usual way):
```bash
git clone https://github.com/RafaelAbb/finance-plugin.git && cd finance-plugin
docker compose up -d --build
```
The data is in the `finance-data` volume. Settings, when you need any, go in `server/.env` (copy
`server/.env.example`), then `docker compose up -d` again.

**A container without Compose** (from the repository root):
```bash
docker build -t finance-server ./server
docker run -d --name finance --restart unless-stopped -p 127.0.0.1:8080:8080 -v finance-data:/data finance-server
```
Stay with the way you started: each keeps its data in a volume of its own, so a server started one way
looks empty when started the other. In this guide, `docker compose exec finance …` is then
`docker exec finance …`.

**Node 22** (no container):
```bash
cd server
npm ci && npm run build
DATA_DIR=/path/to/finance-data PORT=8080 node dist/index.js
```
Keep it running with whatever the machine uses for that (a service manager, the host's process
settings). `GET /health` answers when it is up.

## First start

With an empty data folder the server is a new, empty finance setup with one user: you, the owner. It
makes a one-time setup code and writes it to `first-key.txt` in the data folder (readable only by the
server's user). The log says where, never the code itself. The code does one thing: it makes the
owner's account.

1. Read the code: `docker compose exec finance cat /data/first-key.txt` (or open the file on the machine).
2. Open the server's address (`http://localhost:8080` on the machine itself). A server with no accounts
   opens on making the first one: paste the code, and pick your email and a password (at least 10
   characters). From then on you sign in with those.
3. Delete the file, which is of no use any more: `docker compose exec finance rm /data/first-key.txt`.
4. Upload bank and card files on `/upload`. Invite people and make keys for agents in the site's
   settings (the gear), as below.

## People and agents

People and agents get in differently:

- **People** sign in to the site with an email and a password. Nobody signs up on their own. An admin
  invites a person from the settings ("הזמנת אדם"): the server makes a one-time link (valid 7 days,
  view only unless the admin picks more), and the person picks their email and password in it.
- **Agents and apps** never use a person's account. Each gets a connection key of its own, made in the
  settings (an admin's "מפתח חדש", or a person's own "המפתחות שלי"), which starts view-only and lasts a
  year unless another term, or none, is picked. An app that
  signs in (OAuth, below) is approved on the server's approval page by a signed-in person, and also
  starts view-only. No agent's key or app's sign-in can manage people, keys, spaces or accounts:
  managing is done only by a person signed in to the site.

A forgotten password: an admin opens that person in the settings and makes a one-time link to pick a
new one (valid a day; the old password and every session stop when it is used). No email is sent;
the admin passes the link on. An admin who is locked out resets their own password from the machine:

- with a shell: `docker compose exec finance node dist/cli.js accounts reset-password you@example.com` (or
  `npm run cli -- accounts reset-password you@example.com` in `server/`) prints a new password once;
  change it in the settings after signing in. `accounts list` shows which emails exist.
- with no shell, only the host's variables: set `FINANCE_RESET_EMAIL` and `FINANCE_RESET_PASSWORD`,
  restart, sign in, then remove both. Each new pair is applied once.

### Updating a server that had personal keys (0.3.0 and earlier)

Nothing stops working when the new version starts. Every key, every space and every app connection
goes on as before.

- A person who opens the site with their saved key is asked once to pick an email and a password. The
  key makes their account; they stay the same person, with the same data and permissions. "First time
  here" on the sign-in page does the same with a key pasted by hand.
- Agents connected with a connection key or by OAuth go on unchanged.
- An agent or script that uses a **person's own key** also goes on, and the settings show which
  person's key is in use that way. Give that agent a connection key of its own, then press "לכבות
  מפתחות אישיים" in the settings. Only then do personal keys stop working as keys (for /mcp, the API
  and uploads). People keep signing in with their accounts.
- After a person has an account, their key no longer manages people or keys: that is done signed in.
- Every space switches on its own, from its own settings.

## Other households on the same server (spaces)

One server can hold several households, each with data of its own. The server's first data (in the data
folder itself) is the first space. Every other space has its own two database files and backups in
`spaces/<id>/` inside the data folder, and its own keys. A key works only in the space that issued it,
on the site, uploads, the API, AI connections and sign-in alike.

1. The owner (signed in, with full management in the first space) opens settings on the site (the gear),
   "הזמנת אדם למרחב חדש", gives it a name and gets a one-time link (shown once, valid 7 days).
2. The person invited opens the link. The page says that a new, empty space is being made for them,
   says honestly that the files sit on this server's machine, and asks for their email and a password.
   They become that space's admin.
3. From there they sign in, upload files, connect AI apps and invite people or make keys, inside their
   space.

The owner sees only that a space exists, its name, size and state, and can switch it off for a while or
remove it. Nothing inside it shows to the owner through the site, the API or AI connections, and the
server's log writes nothing about a space's data (a failed step shows as one line without details).
Removing moves the space's folder to `removed-spaces/`, where it can be put back by hand. The machine's
owner can still reach the files themselves, which is why the invitation page says so.

`FINANCE_SPACES=0` serves the first space alone, as before spaces existed; other spaces' folders stay
untouched until it is turned back on. Back up the whole data folder, `spaces/` included.

## Settings over HTTP

What the site's settings do, for scripts and tests. Managing (rows marked "signed in") needs a person's
signed-in session from the site; an agent's key is refused there. A request made with the session's
cookie that changes something must come from the site's own pages.

| Call | Who | Does |
|---|---|---|
| `GET /api/whoami` | any key, or signed in | the name, scopes and kind, whether signed in, the account's email, and whether this person still needs an account |
| `POST /api/auth/sign-in/email` `{"email","password"}` | anyone | signs in (a session cookie) |
| `POST /api/auth/sign-out`, `POST /api/auth/change-password` `{"currentPassword","newPassword"}` | signed in | signs out; changes the password |
| `POST /api/account/claim` `{"email","password"}` with a person's key or the setup code | that person | makes their account, once |
| `GET` then `POST /api/join/<link>` `{"email","password"}` | the person invited | the invitation, then their account |
| `POST /api/auth/reset-password` `{"token","newPassword"}` | whoever has a reset link | a new password; the old one and every session stop |
| `GET /api/admin/people` | admin, signed in | people, their emails, open invitations, and personal keys that agents still use |
| `POST /api/admin/people/invite` `{"name","scopes":[...]}` | admin, signed in | a one-time link to join this space (default view only) |
| `POST /api/admin/people/<name>/reinvite`, `/reset-link` | admin, signed in | a new invitation link; a one-time link to pick a new password |
| `POST /api/admin/person-keys` `{"allowed":false}` | admin, signed in | personal keys stop working as keys in this space |
| `POST /api/admin/keys` `{"name","scopes":[...],"kind":"connection","expiresInDays"}` | admin, signed in | a connection key, shown once (never with `admin`) |
| `DELETE /api/admin/keys/<name>` | admin, signed in | removes that key or person at once, with their account |
| `POST /api/me/keys` `{"name","scopes":[...],"expiresInDays"}` | a person, signed in | a key for their own agent, never more than their own (no `admin`) |
| `POST /api/spaces/invite` `{"name"}` | the server's owner, signed in | a one-time invitation link to a new, empty space |
| `POST /api/admin/demo` `{"on":false}` | the server's owner, signed in | hides the demo on the sign-in page |
| `GET /api/server-status` | admin | version, and a newer release if one is out |

Permission levels on the site: view only `["read"]`; view and edit `["read","categorize","import"]`;
full management (people only) `["read","import","reports","categorize","investments","admin"]`.

## https and an outside address

The server speaks plain http on its port, so out of the box only its own machine can reach it: the
container's port is published to `127.0.0.1`, and without a container the server listens there
(`FINANCE_HOST=all` opens it to the network, `FINANCE_HOST=<address>` to one address). Don't open the
port itself to others: the key would travel unprotected. Put it behind something that gives it an https address:
the host's own https, or a reverse proxy on the machine (for example Caddy:
`finance.example.com { reverse_proxy 127.0.0.1:8080 }`, which gets a certificate by itself). Point a
domain you own at the machine first.

Set `FINANCE_PUBLIC_URL` to that address. The server then also takes the caller's address from the proxy
in front of it (one proxy; `FINANCE_TRUST_PROXY` sets another number, or a list of proxy addresses), which
the limit on wrong keys counts by. With no public address it believes only a proxy on the same machine.
A hosting service that runs the code without the container needs `FINANCE_HOST=all`.

Every request but `/health`, the page files, the sign-in page and the demo needs a signed-in person or a
key, and wrong passwords and keys are slowed down. Still, anything that makes the server reachable from
the internet (a port opened on a home router, a public tunnel) lets anyone with the address try. Use a
long password, remove people and keys nobody uses, and close such an opening when you stop using it.

## AI apps that sign in instead of taking a key

Some AI apps can't send a key in a header and connect by signing in (OAuth). Set
`FINANCE_PUBLIC_URL` to the server's https address (for example `https://finance.example.com`) and
restart. In the app, add a connector or MCP server with the address `<server address>/mcp` and the
OAuth sign-in method; the app registers itself and opens the server's approval page. There the
person signs in (or is signed in already) and chooses view only or view and edit. The connection shows
in their settings on the site, can be removed there, never does more than they may, and stops as soon as
it or the person is removed or lowered. Revoking the app's token ends the whole connection, and a spent
refresh token used a second time ends it too. Apps that take a key still connect the way they did.

## Local mode

On a machine with no outside address, run it as above and connect from the same machine only, at
`http://127.0.0.1:8080` (the site) and `http://127.0.0.1:8080/mcp` (an AI app or agent on that machine).
What does not work in local mode: the site on a phone, other people, AI apps that connect from their
own servers, and anything while the machine is off.

## Backups and updates

- The server copies its ledger to `backups/` in the data folder once a day (14 days kept) and checks
  that the copy opens with the same counts. That copy is the ledger only; keys, edits and reports are
  in `finance.db`, and other spaces keep their own backups in `spaces/<id>/backups/`. Back up the
  whole data folder to another place, with the server stopped. With Docker Compose:
  ```bash
  docker compose stop
  docker compose cp finance:/data ./finance-backup-$(date +%F)     # then keep that folder elsewhere
  docker compose start
  ```
- To put such a copy back (this replaces what the server holds now):
  ```bash
  docker compose stop
  docker compose run --rm --no-deps -v "$PWD/finance-backup-2026-01-31:/from:ro" --user root finance \
    sh -c 'find /data -mindepth 1 -delete && cp -a /from/. /data/ && chown -R node:node /data'
  docker compose start
  ```
- To check a restore or an update row by row, set `FINANCE_CHECK_AGAINST=<file in backups/>`: at the
  next start the server compares the live ledger with that file (every row, balance, month and
  category) and logs the result as counts.
- To update: get the new code, rebuild, start again with the same data folder.

## Updating from git, and going back

Each start copies every database file in the data folder (before anything opens them) to
`backups/start-<time>/`; the newest 10 are kept. So whatever a new version changes in the stored data
can be undone.

To have a server follow the repository by itself, have the host deploy each new commit of `main`, and
have it wait until the repository's checks pass first (the CI workflow runs on every push to `main`; a
failed run should skip the deployment). A pull request reaches `main` only after review and passing
checks, so nothing runs on the server before that. How to set this on some hosts is in the appendix.

### Updating by hand

The server looks up the project's newest release once a day (a plain request to GitHub's public
releases page, carrying nothing about the household; `FINANCE_UPDATE_CHECK=0` switches it off). When a
newer version is out, the site's settings tell the server's owner, and so do `get_server_status` and
`get_data_health` for agents of the first space. To update:

1. Take the new code and start it with the same data folder: with Docker Compose, `git pull`, then
   `docker compose up -d --build`; with a container of your own, `git pull`, build the image again,
   `docker rm -f finance` (the volume stays) and the same `docker run` line; with Node, `git pull`, `npm ci && npm run build`, restart; on a host
   that deploys from git, deploy the newest commit of `main`.
2. Look at the log: the "start backup" line names the copy taken before this version opened the data.
3. Check `get_data_health` (or the site) shows the same accounts and dates as before.

If the host deploys every new version by itself, set `FINANCE_AUTO_UPDATE=1`, so nobody is asked.

To go back:

1. Run the previous version again: with Docker or Node, check out the earlier tag or commit and
   rebuild; on a host that deploys from git, deploy the earlier commit again (most hosts list earlier
   deployments and can redeploy one).
2. Only if the newer version changed stored data the older one can't read: stop the server, and copy
   the files from the newest `backups/start-<time>/` folder taken before the update back over the
   same paths in the data folder (on a hosted service, with its shell on the machine), then start it
   again. Data added after that copy is lost, so take a fresh copy of the folder first.
3. To prove a restore or an update changed nothing, start once with `FINANCE_CHECK_AGAINST=<a ledger
   backup file>` and read the "ledger check" lines in the log.

## Trying it with demo data

The sign-in page has a demo button: the same site over an invented household, for anyone, with no
account. It is a separate copy made in a temporary folder outside the data folder, with no keys and no
accounts, so it leads to no real space. It answers only the page's reads; a visitor's edits stay in
their own browser and are gone when the page closes, and it never reaches the internet for a visitor
beyond the cached dollar rate. The server's owner hides it in the settings ("דמו בדף הכניסה"), or
`FINANCE_DEMO=0` turns it off.

To try the whole server, `npm run demo -- ./demo-data` (in `server/`) fills a new folder with the same
invented household and a setup code. Start the server with `DATA_DIR=./demo-data`, open the site
and paste the code from `demo-data/first-key.txt`.

## Settings

Every setting is an environment variable. Only `DATA_DIR` matters for a first start; the rest are
optional. Settings that hold a household's own data (names, payees, amounts) belong in the host's
variables, never in the code.

| Variable | Default | What it does |
| :- | :- | :- |
| `PORT` | 8080 | the port it listens on |
| `FINANCE_HOST` | `127.0.0.1` (`all` in the container) | where it listens: this machine only, one address, or `all` |
| `FINANCE_TRUST_PROXY` | 1 with `FINANCE_PUBLIC_URL`, else a proxy on this machine | whose word is taken for the caller's address: a number of proxies, a list of addresses, or `0` |
| `DATA_DIR` | `./data` (`/data` in the container) | the data folder |
| `FINANCE_PUBLIC_URL` | none | the server's https address; turns on sign-in (OAuth) for AI apps that can't take a key, and is the address sign-in trusts |
| `BETTER_AUTH_SECRET` | made once, kept in the data folder | the secret that signs people's sessions (32 characters or more); set it only to manage it in the host's variables. Changing it signs everyone out |
| `FINANCE_RESET_EMAIL`, `FINANCE_RESET_PASSWORD` | none | a locked-out admin's way back with no shell: sets that account's password once at start; remove both after signing in |
| `FINANCE_DEMO` | on | `0` hides the demo on the sign-in page |
| `FINANCE_SPACES` | on | `0` turns spaces off: only the first space is served, other spaces' files stay as they are |
| `FINANCE_ALLOW_KEY_IN_URL` | off | accept the key at the end of the address (`/mcp/<key>`), for apps with no header or API-key field; the key then shows in request logs |
| `FINANCE_KEY_<NAME>` | none | a key kept in the host's variables (`fin_` and at least 32 random characters), for an agent or script; every scope but `admin`. Removing the variable revokes it |
| `FINANCE_ADMIN_KEYS` | none | names of variable keys (comma separated) that also get `admin`. Such a key belongs to a person: it can make that person's account once, and manages only until it does |
| `FINANCE_SPEND_ONLY_ACCOUNTS` | none | accounts that hold payments only (a payment app's balance): counted as spending, not as money held |
| `FINANCE_PAYEE_CATEGORIES` | none | JSON `[{"payee","category","income"?,"amount"?}]`, applied once each at start, like `set_payee_categories` |
| `FINANCE_MONTHLY_BUDGETS` | none | JSON `{"from_month","to_month","budgets":[{"category","amount"}]}` (shekels), applied once per value |
| `FINANCE_GROUP_RULES` | none | JSON `[{"in","match","group"}]`: payees of a category shown under another display group on the home page |
| `FINANCE_ESSENTIAL_CATEGORIES` | none | comma separated categories that `can_i_afford` treats as unavoidable (also settable with `set_essential_categories`) |
| `FINANCE_CASH_BUFFER_MONTHS` | 3 | months of spending kept as a cash buffer in the savings suggestions |
| `FINANCE_RENTAL` | none | JSON `{"incomeCategory","costCategories","costPayees","value"}` for a rented-out flat's view |
| `FINANCE_HOLDING_NAMES` | none | JSON `{"<symbol>": "<readable name>"}` for funds recorded under a code |
| `FINANCE_HOLDING_CLASSES` | none | JSON `{"<symbol or name>": "EQUITY"…}` for holdings with no class |
| `FINANCE_NEWS` | on | `0` stops every news request, so no holding's name or symbol goes to a news site (prices still ask by symbol) |
| `FINANCE_NEWS_TERMS` | none | JSON `{"<symbol or name>": "<search words>"}` for investment news |
| `FINANCE_BENCHMARKS` | Nasdaq 100, S&P 500, TA-125 | indices drawn beside the portfolio (also settable with `set_benchmarks`) |
| `FINANCE_CATEGORY_PLAN` | none | a one-time change to the category list, JSON `{id, steps}`; see the README |
| `FINANCE_CATEGORY_PLAN_REVERT` | none | the id of a category plan to take back |
| `FINANCE_CARD_BACKFILL` | none | a one-time fill of card bill dates for lines imported before they were recorded (gzip and base64 JSON; may be split as `FINANCE_CARD_BACKFILL_1`…`_n`) |
| `FINANCE_UPDATE_CHECK` | on | `0` stops the daily look for a newer release |
| `FINANCE_UPDATE_REPO` | the project's repository | `owner/repo` to look for releases of another copy |
| `FINANCE_AUTO_UPDATE` | off | `1` when the host deploys every new version by itself: nobody is asked to update |
| `FINANCE_CHECK_AGAINST` | none | a backup file in `backups/` (or `start-<time>/ledger.db`), or `start` for this start's own copy: compares the live ledger with it, row by row |
| `FINANCE_SELF_CHECK` | none | any new word runs the read tools once at start and saves their answers as reports (`clean` deletes them) |
| `FINANCE_SELF_CHECK_ONLY` | all | comma-separated report kinds the self check runs again |
| `FINANCE_DETAIL_LOGS` | off | `1` writes money totals, category amounts and account names to the log, for checking a deploy; off, the log holds counts only |
| `FINANCE_VERBOSE_LOGS` | off | `1` lets libraries print to the log (they can print file contents) |

## Appendix: host examples

These are the host's own settings for the general steps above. Hosts change their screens, so check
their documentation too.

**Railway**
- Follow the repository: the service's Settings, Source: the repository, branch `main`, and turn on
  **Wait for CI**.
- Keep the data: add a volume to the service, mounted at `/data`.
- Go back: the service's **Deployments** list, the earlier successful deployment, its menu, **Redeploy**.
- A shell on the machine, for restoring files or the CLI: `railway ssh`.

**Docker Compose on your own machine**
- Follow the repository: a scheduled `git pull && docker compose up -d --build` after checking that CI
  passed for that commit, or update by hand.
- Go back: `git checkout <earlier tag>` and `docker compose up -d --build`.

