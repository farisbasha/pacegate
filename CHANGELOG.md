# Changelog

All notable changes to this project are documented here. The project follows [Semantic Versioning](https://semver.org/).

## Unreleased

### Changed
- `daily.csv` has a new `email` column after `user`, as in `requests.csv`. `team` and the columns after it move one place to the right, so update any script that reads the file by position (#35).

### Fixed
- Usage of the current calendar month is kept by the retention clean-up, so hard monthly budgets block even with fewer than 31 days of retention (#33).
- Developers with the same name get their own rows in `daily.csv` (#34) and their own points in `/api/usage/timeseries?group=user`, which now also returns `user_id` (#36).
- Malformed URL encoding in a path parameter returns 400 instead of 500 (#32).
- The CLI reports request setup errors, such as an invalid token or body, instead of crashing (#31).
- A malformed session cookie is ignored instead of causing a 500 (#30).

## 2.0.1 (2026-12-21)

- `pacegate <command> --help` prints help instead of running the command (#14).
- `--managed-dir` without a folder is rejected with a clear error (#12).
- README: a 30-second local demo (`demo-seed` + `server`) at the top. npm description and keywords say what Pacegate is in the words people search for.

## 2.0.0 (2026-12-12)

**claude-code-limiter is now Pacegate.** This is a new product built from scratch, with a different purpose: per-developer budgets, model rules and a live usage dashboard for Claude Code teams where every developer has their own seat or a company-owned credential.

### Why

Version 1.x was marketed for sharing one Claude subscription between several people. Anthropic's Consumer Terms don't allow sharing an account, and Team seats are for one named person. Pointing that out in issue #4 was right, and 2.0 removes every sharing feature. Anthropic's terms also don't allow "Claude Code" in a third-party product name, hence the new name.

### Breaking changes

Everything. There is no in-place upgrade and no data migration. See [docs/migrating-from-1x.md](docs/migrating-from-1x.md).

- New package `pacegate` (replaces `@howincodes/claude-code-limiter` and `@howincodes/claude-code-limiter-server`), new command `pacegate`, new Docker image `ghcr.io/farisbasha/pacegate`, repository renamed to `farisbasha/pacegate`.
- `setup --code --server` is now `enroll <server-url> <code>`. The old `sync` and `serve` commands are gone; the server is `pacegate server`.
- The default port is 8787 (was 3000), and the dashboard is served at `/` (was `/dashboard`).
- Usage is measured in tokens and estimated USD per Claude reply, not in prompt counts or "credits".
- Requires Node.js 22.5 or later.

### Removed

- Everything built for sharing one account: the "share one subscription" positioning, credits with model weights, plan detection (`subscriptionType`) and the check that required a logged-in claude.ai account.
- The kill switch that ran `claude auth logout`. It is replaced by **pause**, which blocks prompts with a message. Pacegate never logs anyone out and never touches credentials.
- `allowManagedHooksOnly` set by default, and the root watchdog (launchd, systemd, scheduled task) that restored files every 5 minutes.
- Overwriting existing managed hooks during install, and deleting whole hook events during uninstall.
- The unauthenticated WebSocket feed, the reflected-origin CORS, the default `changeme` admin password, and the hook config path that an environment variable could redirect.
- The unused vanilla dashboard, the `better-sqlite3` native dependency and the `uuid` dependency.

### Added

- **Hooks-only metering.** After each turn, hooks read the token counts and model of every Claude reply from the local session transcript, including subagents and `/compact` summaries, and report them in the background. No prompt content is read or sent. Claude Code's telemetry settings are not touched.
- **Estimated cost** from a built-in table of Anthropic list prices (cache writes, cache reads, long-prompt tiers, fast mode, US inference region, web search), with custom per-model prices. Unknown models are priced at the highest known rate.
- **Budgets** per developer, team (per member or pooled) and organization, in USD or tokens, per day, week or month, in the organization's timezone; warning threshold; hard or soft.
- **Enforcement** through `UserPromptSubmit` (allow, warn or block with a reason), `PreToolUse` (stops a running turn once a hard budget is reached or when paused) and `PreModelSwitch` (model rules).
- **Model allow-lists** per developer and team.
- **Developer transparency:** `pacegate status`, a monitoring notice at session start, an optional status line segment, and clear block messages that say when the budget resets.
- **`pacegate doctor`**, which explains what is wrong, including when claude.ai server-managed settings or an MDM profile override the managed settings file.
- **Fail mode** per organization (open by default) and an opt-in strict mode per machine (`enroll --strict`, using `onFailure: "block"`).
- **New dashboard:** overview with burn rate and live feed, developers, teams, budgets, alerts, enrollment with MDM snippets, settings, audit log. Light and dark, mobile friendly, new brand.
- **Alerts** to Slack-compatible and JSON webhooks for warn, block, pause and runaway sessions.
- **Admin accounts** with scrypt-hashed passwords, rate-limited sign-in, CSRF protection, session expiry, audit log, CSV export, retention setting, and deletion of a developer with all their data.
- **Single-use, expiring enrollment codes** and per-device revocable tokens, all stored hashed.
- `pacegate admin reset-password` for lost admin passwords, and `pacegate demo-seed` to try the dashboard with fictional data.
- Prometheus `/metrics` and `/healthz`.
- Admin API details for scripting: `/api/activity?types=` filters the feed, `/api/requests` rows carry the transcript time (`event_ts`) next to the receive time, and a warning is recorded once per budget and window whether it starts from new usage or from a hook decision.
- The dashboard's `index.html` is served with `no-cache` and an `ETag`, so an upgrade shows up on the next page load; hashed assets stay cached as immutable.
- Zero runtime dependencies (`node:sqlite`, `node:http`); Docker image runs as non-root; CI with tests, dashboard build, package check and Docker smoke test.

### Fixed

- #3: the dashboard returned 404 because the built files were never shipped. The npm package and Docker image now include the built dashboard, and CI checks it.
- #2: the README pointed to a Dockerfile path that did not exist, and the Docker image was not published. The Dockerfile now lives at `docker/Dockerfile`; CI builds and smoke-tests the image, and it is published to GHCR as `ghcr.io/farisbasha/pacegate`.
- Hooks could not write their cache in a real install, so pause and offline limits did not work; a server that could not be reached held prompts for about 5 seconds and then let them through.
- Budget windows always used UTC midnight, and the client could backdate usage.
- `--yes` was ignored, and enrollment printed `Registered as "undefined"`.

### Thanks

- **@lukas085** for issue #4, which pointed out that the 1.x premise broke Anthropic's terms. This release exists because of it.
- **@sircoderin** for issues #2 and #3.
- **@torrentpien** for PR #5, the first fix for the dashboard path (#3).
- **@brandonzylstra** for PR #1, which fixed the README diagrams.

## 1.x

Released as `@howincodes/claude-code-limiter` and `@howincodes/claude-code-limiter-server`. No longer maintained. The 1.x code and README remain in the git history (last commit before 2.0: `89ccaed`).
