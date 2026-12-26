# Maintaining the repository

For whoever looks after the GitHub repository. Contributors don't need any of this.

## Releases

Versions follow [semver](https://semver.org): a fix raises the last number, a new feature the middle
one, a change that breaks a self-hosted server's data or settings the first one.

1. Move the "Unreleased" notes in `CHANGELOG.md` under a new `## [x.y.z] - <date>` heading, and set the
   same version in `server/package.json`, `.claude-plugin/plugin.json` and the skills' `version`.
   Merge that through a pull request.
2. Actions > **Release** > Run workflow, on `main`, with the version (without the `v`). It checks that
   the version matches everywhere, runs the tests, then makes the tag `vx.y.z` and a GitHub release
   whose notes are that version's CHANGELOG section.

## Rules for `main` and for version tags

`.github/rulesets/main.json` and `.github/rulesets/version-tags.json` can be imported as they are:
Settings > Rules > Rulesets > New ruleset > Import a ruleset. Or by command, with the GitHub CLI:

```bash
gh api -X POST repos/OWNER/REPO/rulesets --input .github/rulesets/main.json
gh api -X POST repos/OWNER/REPO/rulesets --input .github/rulesets/version-tags.json
```

`main`:
- no direct pushes: every change comes through a pull request;
- no force pushes and no deleting the branch; linear history;
- the CI checks `test`, `validate`, `secret-scan` and `dependency-review` pass, on the latest `main`;
- one approval from a code owner, and approvals are dismissed when new commits are pushed;
- every review conversation resolved;
- squash merge only.

The repository admin role may merge a pull request without the approval (bypass for pull requests
only), so a sole maintainer can merge their own pull requests after the checks pass. Direct pushes
stay blocked for everyone.

Version tags (`v*`): only the admin role and the Release workflow (GitHub Actions) may create them;
nobody may move or delete one.

## Repository settings

| Setting | Where |
|---|---|
| Private vulnerability reporting: on | Settings > Advanced Security |
| Dependabot alerts and security updates: on | Settings > Advanced Security |
| Secret scanning and push protection: on | Settings > Advanced Security |
| Workflow permissions: read repository contents only; Actions may not create or approve pull requests | Settings > Actions > General |
| Approval for fork pull request workflows: "Require approval for first-time contributors" | Settings > Actions > General |
| Actions must be pinned to a full-length commit SHA | Settings > Actions > General |
| Merge button: squash only; delete head branches after merge | Settings > General |
| Rulesets from `.github/rulesets/` | Settings > Rules > Rulesets |

CI never uses `pull_request_target`, every action is pinned to a commit, and its token is read-only,
so a pull request from a fork runs with no secrets and no write access.

## Deploying your own server from this repository

A server that deploys from `main` with "wait for CI" on gets a change only after it was reviewed,
merged and passed its checks. See "Updating from git, and going back" in
[self-hosting.md](self-hosting.md).
