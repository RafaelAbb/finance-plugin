# Security

## Reporting a hole

Please report it privately: on this repository's **Security** tab, choose **Advisories**, then
**Report a vulnerability**. Don't open a public issue, and don't include anyone's real financial data;
an invented example that shows the problem is enough.

You can expect an answer within a week. Once a fix is released, the advisory is published with credit
to you, unless you prefer otherwise.

## Supported versions

Only the latest release gets fixes. Self-hosted servers update by pulling the new code and rebuilding.

## What is in scope

The server in `server/`: sign-in with keys and OAuth, permissions (scopes), the separation between
spaces, file uploads and parsing, the pages, and anything that could expose a household's data.
Whoever runs a server holds its data folder; protecting the machine itself is up to them.
