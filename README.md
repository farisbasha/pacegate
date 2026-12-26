<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/pacegate-lockup-dark.svg">
    <img alt="Pacegate" src=".github/assets/pacegate-lockup-light.svg" width="300">
  </picture>
</p>

<p align="center">
  <b>Per-developer budgets, model rules and a live usage dashboard for Claude Code teams.</b><br>
  Self-hosted. One container. No proxy, no SSO, nothing in the request path.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/pacegate"><img src="https://img.shields.io/npm/v/pacegate?color=4F5BEF&label=npm" alt="npm version"></a>
  <a href="https://github.com/farisbasha/pacegate/actions/workflows/ci.yml"><img src="https://github.com/farisbasha/pacegate/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/farisbasha/pacegate/pkgs/container/pacegate"><img src="https://img.shields.io/badge/docker-ghcr.io%2Ffarisbasha%2Fpacegate-4F5BEF?logo=docker&logoColor=white" alt="Docker image"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-4F5BEF" alt="MIT license"></a>
</p>

<p align="center">
  <img src=".github/assets/pacegate-hero.png" alt="Pacegate: budgets and a live dashboard for your team's Claude Code usage" width="820">
</p>

Pacegate gives an engineering lead one place to see what each developer's Claude Code usage costs, set daily, weekly or monthly budgets per developer and team, restrict models, and pause someone with a message. It works through Claude Code's own hooks and managed settings. Developers see their own usage and limits at any time.

**Try the dashboard in 30 seconds** (Node.js 22.5+, fictional demo data, nothing is enrolled):

```sh
npx -y pacegate@2 demo-seed --data ./pacegate-demo   # prints the admin password
npx -y pacegate@2 server --data ./pacegate-demo      # open http://localhost:8787
```

Ready for your team? Go to the [Quick start](#quick-start-about-5-minutes).

Pacegate was called **claude-code-limiter** until version 1.x. Version 2.0 is a rename and a full rebuild. See [Migrating from claude-code-limiter 1.x](#migrating-from-claude-code-limiter-1x).

## Who it's for

Teams where **every developer is individually licensed**:

- each developer has their own Claude **Team or Enterprise seat**, or
- developers use a **company-owned credential** under the company's commercial agreement: a company API key or Claude Console workspace, **Amazon Bedrock** or **Google Vertex AI**.

Mixed fleets are fine. One server covers seat users and API or cloud users together.

> [!WARNING]
> **Pacegate is not a way to share one account.** Anthropic's Consumer Terms say: *"You may not share your Account login information, Anthropic API key, or Account credentials with anyone else. You also may not make your Account available to anyone else."* Team plan seats are assigned to one named person ([Claude Help Center](https://support.claude.com/en/articles/12004354)). Pacegate has no feature for sharing or pooling an account or a seat. First-run setup asks the admin to confirm that every enrolled developer has their own seat or a company credential. Version 1.x was marketed for sharing a subscription. That was wrong, and 2.0 removes it.
>
> Sources: [Consumer Terms](https://www.anthropic.com/legal/consumer-terms) (section 2), [Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance). This is not legal advice. If you are unsure whether your setup is allowed, ask Anthropic sales or your own counsel.

## Features

| Feature | What you get |
|---|---|
| **Budgets** | Per developer, per team (each member or pooled) and organization-wide. Estimated USD or tokens, per day, week (ISO, Monday) or month, in your organization's timezone. Warning threshold (default 80%) and hard or soft limits. |
| **Enforcement** | A hook checks each prompt before it runs: allow, warn (a one-line notice) or block with a clear reason. Once a hard budget is reached or the developer is paused, tool calls in the current turn are denied too. |
| **Model rules** | Allow-lists per developer or team, such as `sonnet` and `haiku`. Disallowed `/model` switches are refused (Claude Code 2.1.251 or later). |
| **Pause** | Pause a developer with a message ("Back on Monday"). It takes effect within seconds. Pacegate never logs anyone out and never touches credentials. |
| **Live dashboard** | Spend today, this week and this month; burn rate; who is near a limit; per-model breakdown; sessions; live activity feed. Light and dark, works on mobile. |
| **Developer transparency** | `pacegate status` shows each developer their own usage, budgets, model rules and what is collected. A notice appears at the start of their first session. Optional status line segment. |
| **Alerts** | Slack-compatible or JSON webhooks on warn, block, pause and runaway sessions (a session spending more than $X in N minutes). |
| **Admin basics** | Several admin accounts, audit log, CSV export, retention setting, erase a developer and all their data, Prometheus `/metrics`, `/healthz`. |
| **Small footprint** | One npm package, zero runtime dependencies, SQLite built into Node.js (`node:sqlite`). Docker image runs as a non-root user. |

## Screenshots

<p align="center">
  <img src="docs/images/overview-light.png" alt="Overview page: estimated spend today, this week and this month, burn rate, developers near a limit and the live feed" width="820">
</p>
<p align="center">
  <img src="docs/images/developers-dark.png" alt="Developers page in dark mode: usage bars, budget state and model rules per developer" width="820">
</p>
<p align="center">
  <img src="docs/images/developer-terminal-block.png" alt="What a developer sees in Claude Code when a daily budget is reached" width="680">
</p>

## Quick start (about 5 minutes)

You need:

- a host the developer machines can reach (HTTPS for anything beyond a local test), with Docker, or Node.js 22.5 or later;
- Node.js 22.5 or later on each developer machine (the hooks run on it; `node --version` to check);
- admin rights (`sudo`, or an Administrator terminal on Windows) on each developer machine for the one-time enroll, because it writes Claude Code's managed settings file;
- every developer has their own seat or company credential (see [Who it's for](#who-its-for)).

To look around first without enrolling anything, fill a scratch database with sample data: `npx pacegate@2 demo-seed --data ./demo-data`, then start the server on it (see [docs/cli.md](docs/cli.md#pacegate-demo-seed)).

**1. Start the server**

```sh
docker run -d --name pacegate --restart unless-stopped \
  -p 8787:8787 -v pacegate-data:/data \
  -e ADMIN_PASSWORD='choose-a-long-password' \
  ghcr.io/farisbasha/pacegate:2
```

Or with Docker Compose (add `--profile https` and `DOMAIN=...` for automatic HTTPS with Caddy, see [docs/install.md](docs/install.md#docker-compose-with-https-caddy)):

```sh
git clone https://github.com/farisbasha/pacegate.git && cd pacegate
ADMIN_PASSWORD='choose-a-long-password' docker compose -f docker/compose.yml up -d
```

Or with Node.js 22.5+: `ADMIN_PASSWORD='choose-a-long-password' npx pacegate@2 server --port 8787 --data ./pacegate-data`

`ADMIN_PASSWORD` (at least 10 characters) creates the admin account `admin` on first start. Without it, the server prints a one-time setup token in its log and you create the admin at `/setup`. For HTTPS with Caddy, Docker Compose, and running behind your own proxy, see [docs/install.md](docs/install.md).

**2. Set up in the dashboard**

Open `http://<host>:8787`, sign in, and in **Settings** set your organization name and timezone, and confirm that every developer you enroll has their own seat or a company credential. Add developers under **Developers**, and set limits under **Budgets**.

**3. Enroll each developer machine**

In **Enroll devices**, generate a code for a developer. Codes are single use and expire after 24 hours. Then run the command it shows on that developer's machine, with admin rights:

```sh
# macOS / Linux
sudo npx -y pacegate@2 enroll https://pacegate.example.com PG-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XX

# Windows: in an Administrator terminal
npx -y pacegate@2 enroll https://pacegate.example.com PG-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XX
```

Enrollment prints exactly what it changes and asks for confirmation (`--yes` skips the prompt for scripted rollouts). Claude Code picks up the hooks at its next start. For Jamf, Intune and other MDM tools, see [docs/install.md](docs/install.md#rolling-out-with-mdm).

**4. Check it**

On the developer machine, as the developer (not with sudo):

```sh
pacegate status    # your usage, budgets, model rules and what is collected
pacegate doctor    # diagnose the install; any FAIL line comes with a fix
```

On macOS and Linux, enrollment puts a `pacegate` command in `/usr/local/bin`. On Windows, use `npx -y pacegate@2 status`.

Then start Claude Code (restart it if it was already open), send one prompt, and run `pacegate doctor` again. `OK Last usage report received ...` means metering works end to end. Nothing showing up? See [Troubleshooting](#troubleshooting).

## How it works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/pacegate-how-it-works-dark.svg">
  <img alt="How Pacegate works: Claude Code talks to the model provider directly. On the developer machine, the pacegate hook asks the Pacegate server before each prompt (allow, warn or block) and reports token counts after each turn. Admins set budgets and watch usage in the browser." src=".github/assets/pacegate-how-it-works-light.svg">
</picture>

- **Hooks only.** `pacegate enroll` adds hook entries to Claude Code's managed settings file and nothing else. It adds a `statusLine` only with `--statusline`. It writes no `env` values and does not touch telemetry or OpenTelemetry settings.
- **Before each prompt**, the `UserPromptSubmit` hook asks the server for a decision: allow, warn or block. The server call is capped at 1.5 seconds, including connect. The `PreToolUse` hook usually answers from a 20-second local cache, so tool calls are not slowed down.
- **After each turn**, the `Stop`, `SubagentStop`, `PreCompact` and `SessionEnd` hooks start a background process. It reads the new lines of the local session transcript, takes the token counts and model of each Claude reply (including subagents and `/compact` summaries), and sends them to the server. The hook itself prints nothing and returns at once. If the server is unreachable, reports wait in a local queue and are sent later.
- **Costs are estimates**, calculated on the server from token counts and a built-in table of Anthropic list prices (checked 12 Dec 2026). You can set custom per-model prices. A model missing from the table is priced at the highest known rate, so it never looks free. Every dollar figure is labelled "estimated".
- **Nothing in the request path.** Claude Code talks to Anthropic, Bedrock or Vertex directly. Pacegate never sees, stores or forwards prompts, responses, API keys or login tokens, and never runs `claude auth logout`.
- **No prompt content.** Collected: model, token counts, message, request and session ids, timestamps, and device details (hostname, OS user, versions). The project folder name is collected only if you turn it on. Prompt text, code, file contents and file paths are never sent.

Details: [docs/configuration.md](docs/configuration.md) and [docs/privacy.md](docs/privacy.md).

## Developer transparency

Pacegate is meant to be visible to the people it measures.

- Enrollment prints what is installed and what is collected, and asks for confirmation.
- At the start of a developer's first session, Claude Code shows the organization's monitoring notice (you can edit it in **Settings**). It is shown again whenever the text changes.
- `pacegate status` shows the developer their own usage for today, this week and this month, every budget that applies with its reset time, their model rules, what happens when the server is down, and the notice.
- Warnings and blocks say which budget, how much is used, and when it resets.
- The optional status line shows `$3.20 / $10.00 today · 68% week (est.)`, after any status line the developer already had.

We recommend telling developers before you enroll their machines. [docs/privacy.md](docs/privacy.md) has notice text you can adapt.

## Privacy and data

| Collected | Not collected |
|---|---|
| Per Claude reply: model, input, output and cache token counts, web search count, message, request and session ids, timestamp | Prompt text, responses, code, file contents, file paths, tool inputs |
| Per device: hostname, platform, OS user name, Claude Code and Pacegate versions, enrollment and last-seen times | Claude login tokens, API keys, cloud credentials |
| Developer name and optional email (entered by an admin) | Anything from developers' own `settings.json` |
| Project folder name, **only if** you turn on "collect project" | |

- **Retention:** usage, sessions and activity older than `retention_days` (default 90, from 7 to 3650) are deleted automatically. Usage of the current calendar month is always kept, because budgets need it. The audit log is kept for the longer of the retention period and 365 days.
- **Deletion:** deleting a developer in the dashboard erases them and all their usage, sessions, devices and activity immediately. The audit log keeps a "developer deleted" entry with the name.
- **Self-hosted:** data stays in one SQLite file on your server. Pacegate sends nothing to its authors or anyone else. The only outbound calls are the webhooks you configure.

Full inventory, a template notice for employees and notes on legal bases: [docs/privacy.md](docs/privacy.md).

## Limits and known caveats

- **A guardrail, not DRM.** Hooks run on the developer's machine. Anyone with admin rights on that machine can edit managed settings, and a developer can edit their own transcript files. Use Pacegate for visibility, fairness and early warnings. For a hard money ceiling, also set the provider-side limits: Console workspace spend limits, Team or Enterprise spend limits, or cloud budgets.
- **Usage is counted after each turn**, so a long turn can go past a budget before the next prompt is blocked. Once a hard budget is reached, tool calls in a running turn are denied.
- **Seat plans:** on Team and Enterprise seats, usage within the seat allowance is not billed per token. There, dollar budgets are a usage-equivalent measure, not your invoice.
- **claude.ai server-managed settings and MDM profiles take precedence over the file.** Under Claude Code's default `"first-wins"` behaviour, if your organization delivers any policy through the claude.ai admin console or an MDM profile, Claude Code ignores the managed settings file completely, Pacegate's hooks included. Then nothing is metered or enforced. Fix: add `"managedSourcesBehavior": "merge"` to that higher source, or deploy Pacegate's hook entries through it. `pacegate doctor` detects this and says so. See [docs/troubleshooting.md](docs/troubleshooting.md#higher-managed-source).
- **Fail mode.** By default Claude Code keeps working when the server is unreachable (fail open). Strict mode (`enroll --strict` on a machine, or **Strict** under Settings → Enforcement for everyone) blocks prompts instead, after a 5-minute grace period. Developers see which mode applies in `pacegate status`.
- **Model rules** apply when the session's model is known: on a `/model` switch, or after the session's first usage report. So a disallowed default model is usually blocked from the second prompt onward.
- **Claude Code compatibility:** the hook events, payload fields, output formats and managed-settings behaviour Pacegate relies on were re-checked against the Claude Code documentation for 2.1.357 (no changes were needed).
- **What was tested:** usage metering (including subagents and `/compact`), prompt blocking, warnings and pause were checked end to end with a real Claude Code 2.1.346 on macOS. The tool-call, model-switch and status line hooks are covered by automated tests but have not yet been watched firing in a live session. Linux, Windows and MDM rollouts follow the documented managed-settings paths but have had less real-world testing. Please [report problems](https://github.com/farisbasha/pacegate/issues/new/choose) with `pacegate doctor` output.
- **Not covered:** Claude Code calls that are written neither to the transcript nor to its model-call log are not metered. None were found in testing.

## Troubleshooting

Run `pacegate doctor` on the developer machine first, as the developer and without `sudo`. Every `FAIL` line comes with a fix, and `--json` gives the same output for a bug report. The full list of messages is in [docs/troubleshooting.md](docs/troubleshooting.md).

| Symptom | Most likely cause |
|---|---|
| Dashboard shows no usage from a machine | A claude.ai server-managed or MDM policy outranks the managed settings file, so Claude Code ignores Pacegate's hooks. Add `"managedSourcesBehavior": "merge"` to that higher source. Doctor reports this as `FAIL ... outrank this machine's managed-settings.json`. |
| Hooks seem not to run | Claude Code was not restarted after enroll, the managed file was overwritten, or a source sets `disableAllHooks`. See [Hooks not firing](docs/troubleshooting.md#hooks-not-firing). |
| Claude Code works while the server is down | Intended. The default is fail open: usage waits in a local queue. Strict mode (`enroll --strict`, or Settings → Enforcement) blocks prompts after a 5-minute grace period instead. See [Fail open vs strict](docs/troubleshooting.md#fail-open-vs-strict). |
| `needs Node.js >= 22.5 with node:sqlite` | The server (and `demo-seed`) need Node.js 22.5 or later. Use the Docker image, or upgrade Node. |
| `Node used by the hooks is missing` | The Node that ran enroll was removed (nvm, Homebrew upgrade). Enroll again with a new code. |
| Server will not start, or is unreachable | Port 8787 in use, wrong `-p` mapping, or a volume problem. See [Server and Docker problems](docs/troubleshooting.md#server-and-docker-problems). |

## Configuration

Everything is set in the dashboard: budgets, teams, model rules, pause, alerts, pricing, fail mode, retention, the developer notice, admins. Server options are command-line flags and environment variables.

- [docs/configuration.md](docs/configuration.md): every setting and its default
- [docs/cli.md](docs/cli.md): every command and flag
- [docs/install.md](docs/install.md): server, HTTPS, developer machines, MDM, uninstall
- [docs/api.md](docs/api.md): HTTP API
- [docs/troubleshooting.md](docs/troubleshooting.md): `pacegate doctor` output explained
- [docs/privacy.md](docs/privacy.md): data inventory and employee notice

## How it compares

All of these are reasonable tools. They solve different problems.

| | **Pacegate** | **Claude apps gateway** (Anthropic) | **LiteLLM proxy** | **ccusage** |
|---|---|---|---|---|
| What it is | Hooks on each machine and one small server | Self-hosted gateway built into the `claude` binary | General LLM proxy with virtual keys | Local CLI that reads your transcripts |
| In the request path | No | Yes | Yes | No |
| Team and Enterprise seats | Yes | No: it replaces the claude.ai sign-in | Not its focus: built around API and cloud keys | Yes, for one person |
| API key, Bedrock, Vertex | Yes | Yes | Yes | Yes, for one person |
| Per-user budgets | Day, week or month; USD or tokens; soft and hard | Day, week or month; USD caps per user, group and org | Budgets per key, team and user | No |
| How strong the limit is | Client-side guardrail | Enforced on the server | Enforced in the proxy | None |
| Team view | Yes, live dashboard | Spend in `/usage` and the status line, Admin API | Admin UI | No (personal) |
| Needs | Docker or Node.js 22.5+, no external database | OIDC identity provider, PostgreSQL, Linux, private network | A proxy deployment (see its docs) | Nothing |

If your organization uses API keys or cloud credentials and already has an identity provider, the **Claude apps gateway** gives stronger, server-side enforcement. Use it. Pacegate is for teams that want something lighter, have seat users, or mix seats and keys. **ccusage** is a great personal tool and works alongside Pacegate. The comparison is based on each project's documentation as of December 2026; tell us if something is out of date.

## FAQ

**Does Pacegate see my prompts or code?**
No. Hooks read only the token counts and model of each reply. Prompt text, responses, code and file contents never leave the machine. The project folder name is sent only if the admin turns it on.

**Does it slow Claude Code down?**
The prompt check waits for the server, capped at 1.5 seconds; on a nearby server it typically takes tens of milliseconds. Tool checks use a local cache. Usage reporting runs in a detached background process.

**What happens when the server is down?**
By default, Claude Code keeps working and usage reports wait in a local queue. In strict mode, prompts are blocked after a 5-minute grace period.

**Can a developer get around it?**
Someone with admin rights on their machine can. Pacegate is a guardrail for people who are on the same side; it is not tamper-proof. Use provider-side spend limits as the hard ceiling.

**Are the dollar amounts my bill?**
No. They are estimates from token counts and list prices, or your custom prices. On seat plans they measure usage, not money spent.

**Can I use it for my own Pro or Max account?**
Only for yourself, on your own machine. Pacegate must never be used to let several people use one account.

**Does it log developers out or delete keys?**
No. "Pause" blocks prompts with a message. To remove someone's access for good, use the native controls: remove their seat or revoke their key.

**Why the new name?**
Anthropic's terms don't allow "Claude Code" in third-party product names, and 1.x was built around sharing an account. 2.0 is a different product with a different purpose, so it got a new name.

## Migrating from claude-code-limiter 1.x

2.0 is a fresh install. Nothing is migrated: the usage model changed from prompt counts and "credits" to token counts and estimated cost, and the account-sharing features were removed.

1. On each developer machine, remove 1.x first: `sudo npx @howincodes/claude-code-limiter uninstall`. Answer the prompt (1.x ignores `--yes`).
2. Start a Pacegate 2.0 server, then add developers and budgets again.
3. Enroll each machine with `pacegate enroll`.

Step-by-step instructions, including the 1.x watchdog and what 1.x uninstall removes: [docs/migrating-from-1x.md](docs/migrating-from-1x.md).

## Contributing and security

- Bugs and ideas: [open an issue](https://github.com/farisbasha/pacegate/issues/new/choose). For bugs, include `pacegate doctor` output with private details removed.
- Pull requests: see [CONTRIBUTING.md](CONTRIBUTING.md).
- Security problems: please report them privately. See [SECURITY.md](SECURITY.md).
- Release notes: [CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE)

---

Pacegate is an independent open-source project. It is not affiliated with, endorsed by or sponsored by Anthropic. Claude and Claude Code are trademarks of Anthropic.
