# Configuration

Almost everything is configured in the dashboard. Each setting below also lists its API field (see [api.md](api.md)). Server start-up options (port, data directory, proxy trust, metrics) are in [install.md](install.md#npm--nodejs).

Changes apply to the next prompt on every developer machine: the prompt hook always asks the server. Tool calls in a turn that is already running use a local cache for up to 20 seconds, and the status line refreshes every 30 seconds.

- [Budgets](#budgets)
- [Teams](#teams)
- [Model rules](#model-rules)
- [Pause and resume](#pause-and-resume)
- [Alerts](#alerts)
- [Pricing](#pricing)
- [Fail mode and strict mode](#fail-mode-and-strict-mode)
- [Privacy and retention](#privacy-and-retention)
- [Organization settings](#organization-settings)
- [Admins](#admins)
- [Export and metrics](#export-and-metrics)

---

## Budgets

**Dashboard: Budgets** (API `/api/budgets`)

A budget is a limit on usage in a time window.

| Field | Values | Meaning |
|---|---|---|
| Scope | `user`, `team`, `org` | Whom it applies to: one developer, the members of a team, or everyone |
| Per member | on or off (team and org only) | **On:** each member gets this limit. **Off:** the limit is shared (pooled) by all members together. User budgets are always per person. |
| Metric | `usd` or `tokens` | Estimated US dollars, or tokens (input + output + cache read + cache write) |
| Period | `day`, `week`, `month` | Resets at midnight in the organization's timezone. Weeks start on Monday (ISO weeks). |
| Limit | number | In USD or tokens |
| Warn at | 1 to 100 %, or empty | Empty uses the organization default (Settings, default 80 %) |
| Hard | on or off | **On:** prompts are blocked at 100 %. **Off (soft):** the developer is only warned, at the warn threshold and above. |

How budgets combine:

- **Every** budget that matches a developer applies: their own, their team's, and the organization's. The strictest one decides.
- A developer is **blocked** when any hard budget is at 100 % or more, and **warned** when any budget is at or above its warn threshold.
- Usage counts toward a window by the time the **server received it**, not the time on the developer's machine. Usage arrives at the end of each turn, or later if the machine was offline.

What the developer sees:

- **Warn:** the prompt runs, and Claude Code shows one line such as `Pacegate: 85% of your $10.00/day used ($8.50 / $10.00 estimated).`
- **Block:** the prompt is not sent, and Claude Code shows the reason, for example:
  `Pacegate: Daily budget reached (Your budget · $10.00/day): $10.50 / $10.00 estimated. Resets Sun, Dec 13, 00:00 (UTC). Ask your admin if you need more.`
- Tool calls in a running turn are denied once a hard budget is reached, so an agent stops mid-turn instead of running on.

Examples:

| Goal | Budget |
|---|---|
| Everyone gets $20 a day | org · per member · usd · day · 20 |
| The Platform team shares $1,000 a month | team Platform · pooled · usd · month · 1000 |
| A warning only, never a block | any budget with Hard off |
| A tighter limit for one person | user · usd · day · 5 (it applies on top of the team and org budgets) |

On Team and Enterprise seats, usage within the seat allowance is not billed per token. There, a dollar budget is a usage-equivalent measure for fairness and visibility, not money spent.

## Teams

**Dashboard: Teams** (API `/api/teams`)

A team has a name, an optional model rule, and members (set on each developer). Team budgets are on the Budgets page. Deleting a team leaves its members without a team and deletes the team's budgets.

## Model rules

**Dashboard: a developer's page, or Teams** (API field `allowed_models`)

An allow-list of model patterns.

- A pattern **without** `*` matches when the model id contains it, ignoring case: `sonnet` matches `claude-sonnet-4-6` and `us.anthropic.claude-sonnet-4-6-v1:0`.
- A pattern **with** `*` must match the whole id: `claude-haiku-*`.
- A developer's own rule replaces the team's rule. With no rule on the developer, the team rule applies. With neither, every model is allowed.
- An empty list means no model is allowed.

When rules apply:

- `/model` switches to a disallowed model are refused (needs Claude Code 2.1.251 or later).
- Prompts are blocked once the session's model is known and not allowed. The model is known from the session start (when Claude Code reports it), a `/model` switch, or the session's first usage report. So a session started on a disallowed default model is usually blocked from its second prompt on, and its tool calls are denied once the model is known.
- The block message lists the allowed models and asks the developer to switch with `/model`.

Model rules are checked by hooks. Pacegate does not write Claude Code's `availableModels` setting.

## Pause and resume

**Dashboard: a developer's page → Pause** (API `POST /api/users/:id/pause`, `/resume`)

Pausing blocks the developer's prompts and tool calls within seconds, with your optional message:

```
Pacegate: your Claude Code access is paused by your admin. Message: Back on Monday
```

`pacegate status` shows `PAUSED by your admin`, and the status line shows `Pacegate: PAUSED by admin`. Pause never logs anyone out and never touches credentials. To end someone's access for good, remove their seat or revoke their key at the provider.

## Alerts

**Dashboard: Alerts** (API settings field `alerts`)

| Setting | Default | Meaning |
|---|---|---|
| Webhooks | none | Up to 20 URLs. Kind `slack` (Slack-compatible incoming webhook, also works with many chat tools) or `json`. Choose events per webhook: `warn`, `block`, `pause`, `runaway`. |
| Runaway session: amount | $20 | A single session spending more than this (estimated)... |
| Runaway session: minutes | 30 | ...within this many minutes triggers a `runaway` alert. 0 turns it off. |

- Each budget alert fires once per developer, budget and window.
- Webhook calls time out after 5 seconds and don't follow redirects. Failures appear in the activity feed as "Alert failed".
- Use **Send test** on the Alerts page to check a webhook.

### Webhook payloads

Pacegate sends both kinds as `POST` requests with `Content-Type: application/json` and `User-Agent: pacegate`. Calls time out after 5 seconds and do not follow redirects.

For `slack`, the body contains only `text`, prefixed with `Pacegate: `:

```json
{"text":"Pacegate: Session spent $25.00 (estimated) in the last 30 min"}
```

For `json`, an example `runaway` body is:

```json
{"event":"runaway","org":"Example Org","user":{"id":7,"name":"Avery"},"budget":null,"message":"Session spent $25.00 (estimated) in the last 30 min","ts":"2026-12-12T10:15:00.000Z"}
```

`event` is `warn`, `block`, `pause`, or `runaway`. `user` is an object with `id` and `name`, or `null`. `budget` is the evaluated budget object for `warn`/`block`; otherwise it is `null`. `ts` is an ISO 8601 timestamp.

All alerts and blocks also appear in the dashboard's activity feed.

## Pricing

**Dashboard: Settings → Pricing** (API settings field `pricing`; built-in table at `GET /api/pricing`)

Dollar amounts are **estimates**: token counts multiplied by a built-in table of Anthropic list prices, in USD per million tokens. The table was checked against Anthropic's pricing page on 12 Dec 2026. It covers:

- input, cache writes (5-minute and 1-hour), cache reads and output, per model;
- the higher Haiku 5.5 rate for prompts over 100k tokens;
- fast mode prices for the models that have them;
- the 1.1x US inference-region multiplier for Claude 4.6 and later models;
- web search at $10 per 1,000 searches.

Model ids from the Anthropic API, Amazon Bedrock and Google Vertex AI are all recognized (for example `claude-sonnet-4-6`, `us.anthropic.claude-sonnet-4-6-v1:0`, `claude-opus-4-1@20250805`).

**Custom prices** replace the built-in table for matching models, for example when you have contracted rates:

```json
{
  "opus":      { "input": 4, "output": 20, "cache_read": 0.4, "cache_write": 5, "cache_write_1h": 8 },
  "sonnet-4-6": { "input": 2.4, "output": 12, "cache_read": 0.24, "cache_write": 3 }
}
```

- Keys match when the model id contains them, ignoring case. The **longest** matching key wins, so `sonnet-4-6` beats `sonnet`.
- Values are USD per million tokens. A field you leave out counts as 0, except `cache_write_1h`, which defaults to `cache_write`.
- A cost is calculated when the usage arrives. Price changes apply to new usage, not to history.

**Unknown models** (not in the table and with no custom price) are still counted in tokens. For budgets they are priced at the highest rate in the table for each column, so a new model never looks free. They are flagged in the dashboard.

## Fail mode and strict mode

**Dashboard: Settings → Enforcement → When the server is unreachable: Open or Strict** (API settings field `fail_mode`: `open` or `closed`), and `pacegate enroll --strict` per machine.

What happens when a developer's machine cannot reach the server:

| Mode | Behaviour |
|---|---|
| `open` (default) | Claude Code keeps working. Usage reports wait in a local queue and are sent later. A block the machine received in the last 5 minutes still applies. |
| `closed` | Prompts are blocked with a message that names the server and suggests `pacegate doctor`. If the machine got an "allow" from the server in the last 5 minutes, it keeps working until that grace period ends. |

- The organization setting applies to every machine, through the cached server reply.
- `pacegate enroll --strict` makes that machine always `closed`, whatever the organization setting. It also adds `"onFailure": "block"` to the prompt, tool and model-switch hooks, so a hook that crashes or times out blocks instead of letting the action through (Claude Code 2.1.295 or later).
- Usage reporting never blocks anything, in any mode.
- A revoked device follows the same rule: in `closed` mode its prompts are blocked; in `open` mode limits are no longer enforced on it.
- Developers can see which mode applies in `pacegate status`.

Strict mode is still a guardrail: someone with admin rights on the machine can change managed settings.

**Warn threshold:** Settings → Enforcement also sets the default warn percentage (`warn_pct`, 1 to 100, default 80) for budgets that don't set their own.

## Privacy and retention

**Dashboard: Settings → Privacy and data**

| Setting | API field | Default | Meaning |
|---|---|---|---|
| Keep usage data for (days) | `retention_days` | 90 | 7 to 3650. Usage rows, sessions and activity older than this are deleted automatically, except usage rows of the current calendar month, which budgets need. The first check runs 5 seconds after start, then every 6 hours. The audit log is kept for the longer of this and 365 days. |
| Collect project names | `collect_project` | off | When on, the name of the folder Claude Code runs in (the last part of the path only, such as `api-server`) is stored per session. |
| Notice | `notice` | see below | Shown to developers at the start of their first session, in `pacegate status` and at enrollment. 1 to 1000 characters. |

Default notice:

> Your organization monitors Claude Code usage metadata (estimated cost, tokens, model, session counts) with Pacegate. No prompt text or file contents are collected. Run `pacegate status` (or `npx -y pacegate@2 status`) to see your own usage.

To erase one developer and all their data now, use **Delete developer** on their page. See [privacy.md](privacy.md).

## Organization settings

**Dashboard: Settings → Organization**

| Setting | API field | Default | Meaning |
|---|---|---|---|
| Organization name | `org_name` | `My team` | Shown to developers |
| Timezone | `timezone` | `UTC` | IANA name such as `Europe/Berlin`. Sets when days, weeks and months start for budgets and charts. |
| Public server URL | `server_url` | empty (uses the address the dashboard was opened with) | Used in the enroll commands. Set it when the server is behind a proxy. |
| Licensing confirmation | `licensed_confirm` | set at setup | Confirms that every enrolled developer has their own seat or a company credential. A banner stays on until this is confirmed. |

## Admins

**Dashboard: Settings → Admins**

- Every admin has the same rights. There are no roles in 2.0.
- Passwords need at least 10 characters and are stored as scrypt hashes.
- Sessions last 12 hours from the last activity, up to 7 days. Changing your password signs out your other sessions.
- After 5 failed sign-ins in 15 minutes, for the same IP address or username, sign-in is paused for that IP address or username.
- You cannot delete yourself or the last admin.
- Lost password: see [troubleshooting.md](troubleshooting.md#lost-admin-password).

## Export and metrics

- **CSV export** (Settings → Export, and the Audit log page): every request, daily totals per developer, and the audit log. Each export is itself recorded in the audit log.
- **Prometheus:** `GET /metrics` returns `pacegate_up`, `pacegate_usage_usd`, `pacegate_usage_tokens` (per developer and period), `pacegate_budget_used_ratio`, `pacegate_user_paused` and `pacegate_devices`. It needs an admin session or `Authorization: Bearer $PACEGATE_METRICS_TOKEN`. Turn it off with `PACEGATE_METRICS=0`.
- **Health:** `GET /healthz` returns `{"ok": true, "version": "...", "db": "ok", "uptime_s": 123}`, or 503 if the database check fails.
