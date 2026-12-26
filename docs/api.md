# HTTP API

The dashboard is built on this API, and you can script against it too: export data, create developers and budgets, pause someone from a chat bot. It is served by `pacegate server` on the same origin as the dashboard. The dashboard's `index.html` is sent with `Cache-Control: no-cache` and an `ETag`; hashed files under `/assets/` are cached as immutable.

Status: 2.0. Endpoints under `/api/v1/` are used by the CLI on developer machines and change only with a major version.

- [Conventions](#conventions)
- [Authentication](#authentication)
- [Public endpoints](#public-endpoints)
- [Settings](#settings)
- [Teams](#teams)
- [Developers (users)](#developers-users)
- [Budgets](#budgets)
- [Enrollment and devices](#enrollment-and-devices)
- [Usage and analytics](#usage-and-analytics)
- [Audit and export](#audit-and-export)
- [Alerts](#alerts)
- [Live feed](#live-feed)
- [Device API](#device-api)

---

## Conventions

- JSON in and out. Timestamps are ISO-8601 UTC strings (`"2026-12-12T10:15:00.000Z"`). Ids are integers unless noted.
- Money is **estimated USD**: token counts times list prices or your custom prices, as a number with up to 6 decimals (`"usd": 3.214567`).
- Errors use the HTTP status and the body `{"error": "<code>", "message": "<text>", "fields": {"<field>": "<problem>"}}` (`fields` only on validation errors). Codes: `bad_request`, `validation`, `unauthorized`, `forbidden`, `csrf`, `not_found`, `conflict`, `rate_limited` (with a `Retry-After` header and `retry_after_s`), `setup_required`, `payload_too_large`, `unsupported_media_type`, `internal`.
- Before first-run setup, admin endpoints answer 409 `setup_required`.
- Lists that can grow take `?limit=` (default 50, max 500) and `?before=<id>`, and return `{"items": [...], "next_before": <id|null>}`.
- `period` is `day`, `week` (ISO week, starting Monday) or `month`, in the organization's timezone.
- No CORS headers are sent. Call the API from a server or script, not from another website.

## Authentication

**Admin endpoints** (`/api/...`) use a session cookie:

```sh
# sign in and keep the cookie
curl -c jar -H 'Content-Type: application/json' -H 'X-Pacegate: 1' \
  -d '{"username":"admin","password":"..."}' https://pacegate.example.com/api/auth/login

# read
curl -b jar https://pacegate.example.com/api/overview

# write: every non-GET admin request needs the X-Pacegate header (CSRF protection)
curl -b jar -H 'Content-Type: application/json' -H 'X-Pacegate: 1' \
  -d '{"message":"Back on Monday"}' https://pacegate.example.com/api/users/7/pause
```

| Method | Path | Notes |
|---|---|---|
| POST | `/api/auth/login` | `{"username","password"}` → `{"admin": Admin}` and the `pg_session` cookie. 401 on bad credentials. 5 failures in 15 minutes per IP address or username → 429. |
| POST | `/api/auth/logout` | 204. Ends the session on the server. |
| GET | `/api/auth/me` | `{"admin": Admin, "settings": Settings}` or 401 |
| POST | `/api/auth/password` | `{"current_password","new_password"}` → 204. Signs out this admin's other sessions. |
| GET | `/api/admins` | `{"items": [Admin]}` |
| POST | `/api/admins` | `{"username","password"}` → 201 Admin |
| DELETE | `/api/admins/:id` | 204. You cannot delete yourself or the last admin (409). |

`Admin = {"id", "username", "created_at", "last_login_at"}`. Sessions last 12 hours from the last request, up to 7 days. The cookie is `HttpOnly`, `SameSite=Strict`, and `Secure` over HTTPS.

**Device endpoints** (`/api/v1/...`) use `Authorization: Bearer <device token>`. See [Device API](#device-api).

## Public endpoints

| Method | Path | Notes |
|---|---|---|
| GET | `/healthz` | `{"ok": true, "version": "2.0.0", "db": "ok", "uptime_s": 123}`; 503 with `"ok": false` if the database check fails |
| GET | `/metrics` | Prometheus text. Needs an admin session or `Authorization: Bearer $PACEGATE_METRICS_TOKEN`. 404 when `PACEGATE_METRICS=0`. |
| GET | `/api/setup/status` | `{"needs_setup": bool, "setup_mode": "token" or "env"}` |
| POST | `/api/setup` | First run only: `{"setup_token", "username", "password", "org_name", "timezone", "licensed_confirm": true}` → 201 and a session cookie. 409 once setup is done. |

`licensed_confirm` must be `true`. It records that every developer you enroll has their own Claude seat or uses a company-owned credential.

## Settings

`GET /api/settings` → Settings. `PATCH /api/settings` with any subset → Settings.

```jsonc
{
  "org_name": "Acme",
  "timezone": "Europe/Berlin",
  "fail_mode": "open",
  "warn_pct": 80,
  "retention_days": 90,
  "collect_project": false,
  "pricing": null,
  "alerts": {
    "webhooks": [{ "id": "a1b2", "url": "https://hooks.slack.com/...", "kind": "slack", "events": ["warn", "block", "pause", "runaway"] }],
    "runaway_usd": 20,
    "runaway_minutes": 30
  },
  "notice": "Your organization monitors Claude Code usage metadata ...",
  "licensed_confirmed_at": "2026-12-12T09:00:00.000Z",
  "server_url": "https://pacegate.example.com"
}
```

Ranges: `fail_mode` `open` or `closed`; `warn_pct` 1 to 100; `retention_days` 7 to 3650; `notice` 1 to 1000 characters; `timezone` an IANA name; up to 20 webhooks, `kind` `slack` or `json`. `pricing` is `null` (built-in table) or custom prices, see [configuration.md](configuration.md#pricing). Send `"licensed_confirm": true` to set `licensed_confirmed_at`. Meaning of each field: [configuration.md](configuration.md).

## Teams

`Team = {"id", "name", "allowed_models": ["sonnet"] or null, "member_count", "created_at"}`

| Method | Path | Body / result |
|---|---|---|
| GET | `/api/teams` | `{"items": [Team]}` |
| POST | `/api/teams` | `{"name", "allowed_models"?}` → 201 Team |
| PATCH | `/api/teams/:id` | `{"name"?, "allowed_models"?}` → Team |
| DELETE | `/api/teams/:id` | 204. Members are left without a team; the team's budgets are deleted. |

## Developers (users)

```js
{
  "id": 7, "name": "Dana Lee", "email": "dana@example.com",
  "team_id": 1, "team_name": "Platform",
  "status": "active",
  "pause_message": null, "paused_at": null,
  "allowed_models": null,
  "effective_models": ["sonnet", "haiku"],
  "created_at": "...", "last_seen_at": "...",
  "devices": 1,
  "usage": { "day": Usage, "week": Usage, "month": Usage },
  "budgets": [BudgetState],
  "state": "ok"
}
```

- `status`: `active` or `paused`. `state`: `ok`, `warn`, `block` or `paused` (the worst of all budgets, or paused).
- `allowed_models`: the developer's own rule; `null` inherits the team rule; `[]` allows no model. `effective_models` is what applies (`null` means all).
- `Usage = {"usd", "tokens", "input_tokens", "output_tokens", "cache_read_tokens", "cache_creation_tokens", "requests"}`, where `tokens` is the sum of the four token counts.

| Method | Path | Body / result |
|---|---|---|
| GET | `/api/users?team_id=&q=` | `{"items": [User]}` |
| GET | `/api/users/:id` | User, plus `device_list: [Device]` and `by_model: [{"model", "usd", "tokens", "requests", "unknown_price"}]` for the current month |
| POST | `/api/users` | `{"name", "email"?, "team_id"?, "allowed_models"?}` → 201 User |
| PATCH | `/api/users/:id` | same fields → User |
| POST | `/api/users/:id/pause` | `{"message"?}` → User. Prompts and tool calls are blocked within seconds. |
| POST | `/api/users/:id/resume` | → User |
| DELETE | `/api/users/:id` | 204. Erases the developer and all their requests, sessions, devices and activity. The audit log keeps the name. |

## Budgets

```js
Budget = {
  "id": 3, "scope": "team", "subject_id": 1, "per_member": true,
  "metric": "usd", "period": "day", "limit": 10,
  "warn_pct": null, "hard": true, "created_at": "..."
}
BudgetState = Budget + {
  "used": 8.2, "pct": 82.0, "state": "warn", "effective_warn_pct": 80,
  "window_start": "...", "resets_at": "...", "label": "Team Platform · $10.00/day each"
}
```

- `scope` `user`, `team` or `org`; `subject_id` is the user or team id (`null` for `org`).
- `per_member`: for team and org budgets, `true` gives each member the limit, `false` pools it.
- `metric` `usd` or `tokens`. `warn_pct` `null` uses the organization default. `hard: false` only warns.

| Method | Path | Result |
|---|---|---|
| GET | `/api/budgets` | `{"items": [Budget]}` |
| POST | `/api/budgets` | 201 Budget |
| PATCH | `/api/budgets/:id` | Budget |
| DELETE | `/api/budgets/:id` | 204 |

## Enrollment and devices

`POST /api/users/:id/enroll-codes` with `{}` → 201:

```jsonc
{
  "code": "PG-7Q4M-X2KD-9TRA-WB3H-HJ6N-PZ8C-W1",
  "expires_at": "...",
  "commands": {
    "mac": "sudo npx -y pacegate@2 enroll https://pacegate.example.com PG-...",
    "linux": "sudo npx -y pacegate@2 enroll https://pacegate.example.com PG-...",
    "windows": "npx -y pacegate@2 enroll https://pacegate.example.com PG-...   (run in an Administrator terminal)"
  },
  "mdm": { "note": "...", "managed_settings_json": { "hooks": { "...": "the hook entries enroll writes" } } }
}
```

Codes are random (130 bits), single use, valid for 24 hours, and stored hashed, so they are shown only once.

| Method | Path | Result |
|---|---|---|
| GET | `/api/enroll-codes` | `{"items": [{"id", "user_id", "user_name", "created_at", "expires_at", "used_at"}]}` |
| DELETE | `/api/enroll-codes/:id` | 204 |
| GET | `/api/devices?user_id=` | `{"items": [Device]}` |
| DELETE | `/api/devices/:id` | 204. Revokes the device token; the machine's hooks then follow the fail mode. |

```js
Device = {
  "id": 3, "user_id": 7, "user_name": "Dana Lee", "hostname": "danas-mbp", "platform": "darwin", "os_user": "dana",
  "claude_version": "2.1.346", "pacegate_version": "2.0.0", "strict": false, "fail_mode": "open",
  "created_at": "...", "last_seen_at": "...", "last_usage_at": "...", "revoked_at": null
}
```

## Usage and analytics

| Method | Path | Result |
|---|---|---|
| GET | `/api/overview` | Totals for day, week and month; burn rate (USD per hour, last 60 minutes); active developers today; active sessions in the last hour; developers near a limit; paused developers; top developers today; usage by model today; the last 20 activity events. `"estimated": true`. |
| GET | `/api/usage/timeseries?days=30&user_id=&team_id=&group=model\|user\|none&bucket=day\|hour` | `{"bucket", "points": [{"t", "key", "usd", "tokens", "requests"}]}`. Day buckets are dates in the organization's timezone; `days` max 366; hour buckets max 7 days. With `group=user`, `key` is the name and each point also has `user_id`, because two developers can share a name. |
| GET | `/api/pricing` | The built-in price table, fast-mode prices, the unknown-model rate, the web search price, the US region multiplier, and your custom prices. USD per million tokens. |
| GET | `/api/sessions?user_id=&limit=&before=` | `{"id", "user_id", "user_name", "device_id", "project", "first_at", "last_at", "usd", "tokens", "requests", "models"}`; `before` is a `last_at` timestamp. `project` is `null` unless project collection is on. |
| GET | `/api/requests?user_id=&session_id=&limit=&before=` | One row per Claude reply: `"id", "ts", "event_ts", "user_id", "user_name", "session_id", "model", "usd", "input_tokens", "output_tokens", "cache_read_tokens", "cache_creation_tokens", "cache_creation_1h_tokens", "web_search_requests", "duration_ms", "query_source", "price_source"`. `ts` is when the server received the record (budgets use it); `event_ts` is the reply's time from the transcript, or `null` (shown for information only, a client could set it). `before` is a row `id`. |
| GET | `/api/activity?limit=&before=&user_id=&types=` | `{"items": [Activity], "next_before"}`. `types` is an optional comma-separated list of activity types, such as `types=block,warn`; an unknown type is a 400. |

- `query_source`: `main`, `subagent`, or a side call such as `compact`.
- `price_source`: `builtin`, `custom` or `unknown` (a model not in the table, priced at the highest known rate).
- `duration_ms` is always `null` (transcripts don't record it).
- `Activity = {"id", "ts", "type", "user_id", "user_name", "message", "details"}`, where `type` is one of `block`, `warn`, `pause`, `resume`, `enroll`, `revoke`, `model_denied`, `runaway`, `alert_failed`. A `warn` row is written once per developer, budget and window, either when usage crosses the warning threshold or when a hook decision first returns a warning (for example after an admin lowered a limit); the two paths share one key, so there are never duplicates.
- `GET /api/usage/extras` is kept for compatibility and always returns an empty list.

## Audit and export

| Method | Path | Result |
|---|---|---|
| GET | `/api/audit?limit=&before=` | `{"id", "ts", "admin_id", "admin_username", "action", "target", "details", "ip"}`. Actions such as `user.create`, `user.pause`, `budget.update`, `settings.update`, `device.revoke`, `login.success`, `login.failure`, `user.delete`, `export.requests`. |
| GET | `/api/export/requests.csv?from=YYYY-MM-DD&to=YYYY-MM-DD&user_id=` | Columns: `ts,user,email,team,session_id,model,estimated_usd,input_tokens,output_tokens,cache_read_tokens,cache_creation_tokens,duration_ms` |
| GET | `/api/export/daily.csv?from=&to=` | Columns: `day,user,email,team,estimated_usd,tokens,requests`. One row per developer and day; developers with the same name get a row each, and `email` tells them apart |
| GET | `/api/export/audit.csv` | Columns: `ts,admin,action,target,details,ip` |

Every export is recorded in the audit log.

## Alerts

- `POST /api/alerts/test` with `{"webhook_id"}` → `{"ok": true, "status": 200}` or `{"ok": false, "error": "..."}`.
- Alerts fire once per developer, budget and window. Their history is in `/api/activity`.
- Payloads: [configuration.md](configuration.md#alerts).

## Live feed

`GET /api/live` (admin session) is a server-sent events stream (`text/event-stream`). A `: ping` comment is sent every 25 seconds. Use `EventSource` and its default reconnect.

| Event | Data |
|---|---|
| `hello` | `{"ts", "server_version"}` |
| `request` | One Claude reply was ingested: `{"ts", "user_id", "user_name", "session_id", "model", "usd", "tokens", "input_tokens", "output_tokens", "price_source"}`. They arrive in bursts at the end of each turn. |
| `activity` | An `Activity` |
| `user` | `{"user_id"}`: that developer changed, so fetch `/api/users/:id` again |
| `settings` | `{}`: settings changed |

## Device API

Used by `pacegate enroll`, the hooks and `pacegate status`. Documented so you can see exactly what a developer machine sends. Authentication is `Authorization: Bearer <device token>`, except for enrollment.

**`POST /api/v1/enroll`** (no auth; 10 failed attempts per IP address in 15 minutes → 429)

```js
// request
{ "code": "PG-...", "device": { "hostname": "danas-mbp", "platform": "darwin", "os_user": "dana",
  "claude_version": "2.1.346", "pacegate_version": "2.0.0", "strict": false } }
// 201
{ "device_id": 12, "device_token": "pgd_...", "user": { "id": 7, "name": "Dana Lee" },
  "org_name": "Acme", "fail_mode": "open", "notice": "...", "server_url": "https://pacegate.example.com" }
```

An unknown, used or expired code gets 400 `invalid_code`.

**`POST /api/v1/decide`**: asked by the hooks.

```js
// request
{ "event": "prompt", "session_id": "uuid", "model": null, "to_model": null, "project": null }
// response
{
  "decision": "block",
  "reason": "Pacegate: Daily budget reached (Your budget · $10.00/day): $10.50 / $10.00 estimated. Resets ...",
  "tool_decision": "block", "tool_reason": "...",
  "status": "active", "budgets": [BudgetState], "allowed_models": ["sonnet", "haiku"],
  "fail_mode": "open", "notice": "...", "collect_project": false,
  "statusline": "$10.50 / $10.00 today · 26% week (est.)",
  "timezone": "Europe/Berlin", "ttl_s": 20, "server_time": "..."
}
```

- `event`: `prompt`, `tool`, `model_switch` or `session_start`.
- `decision` (`allow`, `warn` or `block`) is for this event. `tool_decision` says whether tool calls should continue: only a pause, a hard budget or a disallowed session model stops them.
- `project` (the working folder's name) is stored only when project collection is on.
- `timezone` is the organization's timezone (budget windows and reset times use it). `ttl_s` is how long the tool hook reuses this reply for the same session (20 seconds).

**`GET /api/v1/me`**: used by `pacegate status`, `pacegate doctor` and the status line. Returns the same fields as `decide` (with `decision` reflecting what the next prompt would get, without model rules), plus `pause_message`, `user: {"id", "name", "team"}`, `org_name`, `timezone`, `usage: {"day", "week", "month"}` and `device: {"id", "created_at", "last_usage_at"}`. It updates the device's last-seen time; no activity is recorded.

**`POST /api/v1/usage`**: sent by the background usage reporter after each turn. Body up to 2 MB and 1000 records.

```json
{ "records": [ {
  "id": "msg_01...",
  "request_id": "req_01...",
  "session_id": "uuid", "sidechain": false, "kind": "main",
  "model": "claude-sonnet-4-6", "ts": "2026-12-12T11:57:27.392Z",
  "input_tokens": 1000, "output_tokens": 17, "cache_read_tokens": 100, "cache_creation_tokens": 30,
  "cache_creation_1h_tokens": 20, "web_search_requests": 0,
  "speed": "standard", "inference_geo": null
} ] }
```

- `id` (the Claude API message id) is the de-duplication key per device. Sending the same id again is ignored, or updates the row if the counts are higher.
- `kind` is `main`, `subagent` or a side-call source such as `compact`. `project` is added only when project collection is on.
- The response is `{"accepted", "updated", "duplicates", "skipped"}`. Invalid and all-zero records are skipped.
- The server calculates the cost. Budget windows use the time the server received the record.
- No prompt text, tool input, file content or file path is ever part of a record.

The OpenTelemetry endpoints of the 2.0 pre-releases (`/v1/logs`, `/v1/metrics`, `/v1/traces`) were removed before 2.0.0. Pacegate uses Claude Code hooks only.
