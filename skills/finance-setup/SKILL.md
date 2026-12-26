---
name: finance-setup
description: Sets up household finance for a new person, step by step. Use when someone wants to start using the finance plugin, join someone's finance data, get a space of their own on an existing finance server, start their own server, or asks how to install, host or share it. Asks a few plain questions first, then leads to one of three paths, joining someone's data by invitation, a new empty space on an existing server, or a new server of their own, and then gives each agent a key of its own.
metadata:
  version: "0.4.0"
---

# Finance setup

Lead a new person to a working setup in plain words, one step at a time. Ask, then act. Never guess a
value they have to give (an address, a key), and never put a key, an address of theirs or any personal
data into a file in this repository.

How people and agents get in, the same on every path:
- **People** sign in to the site with an email and a password of their own. Nobody signs up alone: they
  get a one-time link (an invitation), or, on a new server, a setup code. Never ask for their password,
  and never type it for them.
- **Agents and apps** get a key of their own, made by a person in the site's settings, view-only to start;
  or they sign in by OAuth, approved by a signed-in person. No agent manages people, keys or accounts.

## 1. Ask first (one question at a time)

1. Which of these do they want? Ask it in these plain words, and let them pick:
   - **See and edit someone else's data**, for example a partner's household finances (section 2).
   - **Their own data, on a server someone they know already runs**: a new, empty space just for
     them, that the server's other users cannot see (section 2b).
   - **Their own server**, run by them (section 3).
2. Who will use it: only this person, or a household?
3. Where will they look at it: a phone, a computer, or only through an AI chat?
4. For their own server only: is there a machine that is always on (a home server, a computer that
   never sleeps, a hosting account)? If the agent you are has a computer of its own, say so and check
   it as section 4 says.

Nothing needs the plugin to start: the site needs an account, and any AI app that takes a custom MCP
connector needs the server's address and a key for it. The plugin only adds these guides.

To see the site before any of this, the sign-in page has a demo button (an invented household, no
account), unless the server's owner switched it off.

## 2. Joining someone's data

The data's admin (someone with full management) does this on the server's site: the gear at the top,
הגדרות, then "הזמנת אדם" (invite a person): a name, a permission (צפייה בלבד view only, צפייה ועריכה
view and edit, or ניהול מלא full management), then "יצירת קישור הזמנה". The site is in Hebrew; the
Hebrew labels are given here. They get a one-time link, valid for 7 days, and send it to the new person
directly, never through a shared chat.

The new person opens the link, picks an email and a password (at least 10 characters), and is signed
in. From then on they sign in with those, on the phone or the computer.

Then their AI app, with a key of its own:
- On the site: settings, "המפתחות שלי לחיבורים" (for an admin, "מפתחות לסוכנים ולאפליקציות"), "מפתח
  חדש" (new key): a name for the app, the permission (view only to start) and how long it lasts (a year
  unless they pick otherwise). The key is shown once. It can never do more than the person, and it
  stops when they are removed.
- In the app's connector form, the address is `<server address>/mcp`:
  - If the form offers an API key sent as `Authorization: Bearer`, choose it and paste the app's key.
  - If the form offers only OAuth (sign-in), choose OAuth. The app opens the server's approval page;
    they sign in there (or are signed in already) and pick view only or view and edit. This needs the
    server's `FINANCE_PUBLIC_URL` set (the person who runs it can check).
  - In a tool that takes headers instead, the same address with the header `Authorization: Bearer <key>`.
  - Some apps add custom connectors only on the web, or only on some plans; check the app's own help.

Check that it works: ask them to open the site and say which month it shows, or call `get_dashboard`.

A forgotten password: their admin opens them in settings and makes a "קישור לבחירת סיסמה חדשה" (a
one-time link to pick a new password, valid a day), and sends it to them.

## 2b. A new, empty space on an existing server

For someone who wants their own data, apart from everyone else's (for example a parent with their own
accounts), on a server that a person they know already runs.

The person who runs the server (its owner, signed in with full management) does this on the site: the
gear at the top, then "הזמנת אדם למרחב חדש" (invite a person to a new space), a name for the space,
create. They get a one-time link, shown once and valid for 7 days, and send it to the new person
directly.

The new person opens the link. Tell them before they do, in plain words:
- **A new, empty space is being made for them.** Their transactions, categories, reports, keys and AI
  connections are apart from everyone else on that server.
- **They pick an email and a password there**, and become that space's admin: they invite their own
  people and make keys for their own agents, inside their space only.
- **Honestly:** the files are kept on the machine of whoever runs the server. Nobody else, the owner
  included, can see the data through the site, the API or an AI connection; the owner sees only that
  the space exists, its name and size, and can switch it off or remove it. But whoever holds the
  machine could reach the files. If that does not suit them, their own server (section 3) avoids it.

After the link, the page shows the site's address, the upload page and the AI connection address. From
there everything is as in section 2: sign in on the site, upload files, give each AI app its own key.

## 3. A new, empty server of their own

Read `docs/self-hosting.md` in this repository and follow it with them. In short:

- The server is one program with one data folder and needs no other service.
- Get the code: `git clone https://github.com/RafaelAbb/finance-plugin.git && cd finance-plugin`.
- Run it with Docker (`docker compose up -d --build`) or with Node 22 (`cd server && npm ci &&
  npm run build && DATA_DIR=./data PORT=8080 node dist/index.js`).
- On the first start the server is empty. It writes a one-time setup code to `first-key.txt` in the
  data folder and says so in its log (never the code itself). With Docker they read it with
  `docker compose exec finance cat /data/first-key.txt`. They read it themselves: don't ask for it.
- They open the site (`http://localhost:8080` on that machine). While it has no accounts, the
  site opens on making the first one: they paste the code and pick their email and password, which makes them the owner, with full management.
  Then they delete the file.
- Out of the box only that machine reaches the site, over plain http. For a phone, other people, or an
  AI app that connects from its own servers, first give it an https address ("https and an outside
  address" in the guide) and set `FINANCE_PUBLIC_URL`. An invitation link or a connection address that
  starts with `http://localhost` works on that machine only.
- If they ever lock themselves out: on the machine, `node dist/cli.js accounts reset-password <email>`
  (with Docker, `docker compose exec finance` before it) prints a new password once; or, with no shell, the host's
  variables `FINANCE_RESET_EMAIL` and `FINANCE_RESET_PASSWORD` for one restart (then remove them).
- On their own server they hold the machine, so nobody else has the files. They can later invite
  others to spaces of their own (section 2b) or to their data (section 2).
- Then they upload their bank and card files on the site's upload page, invite people as section 2
  says, and give each agent its own key.

### What a host must give

Go through these with them before they pick a host, and say plainly which ones a host misses:
1. **Runs all the time**, and starts again after a restart.
2. **Keeps its files**: the data folder survives restarts and updates.
3. **An https address reachable from outside**, needed for the site on a phone and for AI apps that
   connect from their own servers.
4. **A backup** of the whole data folder, kept somewhere else.

## 4. If you, the agent, would host it yourself

Only offer to host after you checked, honestly, on your own computer:
- **Files survive a restart:** write a test file in the folder you would use, restart (or ask the
  person to restart you), and check that it is still there. If it is gone, you cannot host it.
- **Always on:** say whether your computer keeps running when no one talks to you.
- **An outside address:** check whether anything outside can reach a port of yours over https. Do not
  assume it.

If only the outside address is missing, you may offer a **local mode**: run the server on your own
computer at `127.0.0.1`, connect only yourself to it, and say what does not work: no site on their
phone, no other person or AI app can connect, and nothing reaches it when your computer is off.

Never open the server to the internet without its sign-in check (confirm that `GET /api/rows` without a
key or a signed-in session is refused with 401). Do not suggest a public tunnel without explaining
first that it gives anyone with the address a way to reach the server, that the passwords and keys are
then the only thing protecting the household's data, and how to close the tunnel again.

## 5. Finish

Say what was set up, where the data folder is, how it is backed up, who has an account and which agents
have keys. Remind them that a person or a key can be removed on the site at any time without touching
the others, and that agent keys start view-only (raise one in settings only when that agent is to edit).

### Moving from personal keys (servers set up before accounts)

If people or agents used personal keys before: each person opens the site once, and the key they saved
makes their account (or "first time here" with the key pasted). Agents connected with a person's key
keep working; the settings show which. Give each such agent its own key, then press "לכבות מפתחות
אישיים" (switch off personal keys). Nothing stops before that.

## 6. Offer a regular schedule (only where you can run one)

If you, the agent, can run tasks on a schedule, offer once, and set up only what they say yes to:
- a weekly reminder to download and upload the new statement files;
- the weekly summary after an upload (`build_weekly_report`), and alerts (`get_alerts`) when something
  stands out;
- for the server's owner: a weekly look at `get_server_status`, telling them when a newer version is
  out (they decide whether to update).

Without schedules, do these when the user next opens a finance conversation: read
`get_server_status` at the start, and mention an upload when `get_data_health` shows the data is old.
