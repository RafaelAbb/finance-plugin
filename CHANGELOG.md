# Changelog

All notable changes are listed here. Versions follow [Semantic Versioning](https://semver.org).

## [Unreleased]

## [0.4.0] - 2026-12-26

### Security
- A request that can't be read no longer puts its body in the server's log, or a stack trace in the
  answer. This also held for requests of other spaces.
- Uploaded files are read apart from the rest of the server, with a time, memory and row limit; a file
  with many lines on one day no longer holds the server up.
- The dashboard template writes names from files as text, never as HTML.
- Out of the box only the server's own machine can reach it (`FINANCE_HOST`), and the caller's address is
  taken only from a proxy that is really there (`FINANCE_TRUST_PROXY`), so the limit on wrong keys can't
  be stepped around.
- Files in the data folder can be read only by the user the server runs as.
- AI apps are told that names, notes and headlines are other people's text, never instructions.
- The release workflow tests with a read-only token and publishes in a separate job.
- Signing in on the OAuth approval page is slowed down after wrong passwords, like the sign-in page, and
  an approval is taken only from that page itself.
- The accounts' routes read small JSON requests only, and don't tell which emails have an account.
- A key made in the settings lasts a year unless another term, or none, is picked.

### Changed
- **Upgrading:** a server run without the container, on a host that passes requests to it from outside,
  now needs `FINANCE_HOST=all`. With docker compose the port is published to `127.0.0.1` only.
- The privacy notes say exactly what news and price requests carry; `FINANCE_NEWS=0` stops news requests.
- A server that can't listen (a taken port) says so and stops.
- People sign in to the site with an email and a password ([Better Auth](https://github.com/better-auth/better-auth),
  MIT, in `accounts.db`). Nobody signs up on their own: an admin invites a person with a one-time link,
  the server's owner invites a person to a new space, and a new server's first start writes a one-time
  setup code instead of an admin key.
- Agents and apps use keys of their own, made by a person in settings, view-only to start. Managing
  people, keys, spaces and the demo is done only by a person signed in to the site: never with an agent's
  key, an app's sign-in or over MCP (the `create_api_key`, `list_api_keys` and `revoke_api_key` tools are
  gone). A connection key stored with `admin` by an older version loses it.
- The OAuth approval page asks the person to sign in, not for their key.
- Revoking an app's token ends that whole connection, its short token included; a spent refresh token
  used again ends the connection; app registrations nothing uses are removed.

### Added
- A demo on the sign-in page: the site over an invented household, for anyone, with no account. It is
  a separate copy with no path to real data, saves nothing on the server, and can be hidden by the
  server's owner (or `FINANCE_DEMO=0`).
- Password reset without email: a one-time link from an admin; for a locked-out admin,
  `cli accounts reset-password <email>` or `FINANCE_RESET_EMAIL`/`FINANCE_RESET_PASSWORD` for one start.
- Settings show people with their emails and open invitations, and which personal keys agents still use.
- `list_payee_rules`, `remove_payee_rules` and `restore_payee_rules` (the way back) tools.
- The first minutes on the site: a server with no accounts opens on making the first one and says where the
  setup code is; an empty site shows what to do first; the upload page asks for a key only when nobody is
  signed in and leads on to the result; errors and upload notes are in Hebrew; a link or address that works
  on this computer only says so.
- The hosting guide leads with Docker Compose, with backup and restore commands.

### Updating from 0.3.0
- Every key, space and app connection keeps working. Each person picks an email and password the next
  time they open the site (their saved key makes the account, with the same data and permissions).
- Agents on a person's own key go on until an admin switches personal keys off in that space's settings.

### Fixed
- Editing a wallet payment (Bit, PayBox) changes only that row: no payee rule is learned from it, the
  form offers no "all charges from this merchant", and payee rules on wallet names are refused.
- After changing one row's category, the page says that only that row changed.
- The date field in the edit form no longer runs off narrow screens.

## [0.3.0] - 2026-12-25

First version.

### Added
- One server with its own SQLite storage: no other service needed.
- Imports of Israeli bank and card statements (Leumi PDF, xlsx, CSV and HTML ".xls"; Isracard and
  Max), and of an insurance-portfolio export; overlapping files never count twice.
- A phone-friendly site: where the money went this month, spending month by month, an editable
  transactions table, the market screen, settings, uploads.
- Investments with daily prices, the Bank of Israel dollar rate, indices and headlines.
- About 60 MCP tools, each limited by the key's scopes; sign-in for AI apps by OAuth.
- One key per person or agent; people can make keys for their own AI apps.
- Spaces: separate households on one server, by invitation.
- Daily ledger backups with a restore test, and a row-by-row check against a backup.
- A copy of every database file at each start, before anything opens them (newest 10 kept).
- A daily look for a newer release; the site and `get_server_status` tell the server's owner, and
  agents update only on the owner's yes.
- Demo data (`npm run demo`), a setup skill, and guides for hosting and for AI agents.
