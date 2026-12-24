# CLI reference

One package, one command: `pacegate`. Node.js 22.5 or later.

```
pacegate server [--port 8787] [--host 0.0.0.0] [--data ./data]   run the server
pacegate admin reset-password <username> [--data ./data]         (server host) set a new temporary admin password
pacegate demo-seed [--data ./data] [--username admin] [--password <pw>]
                                                                 fill an EMPTY database with fictional demo data
pacegate enroll <server-url> <code> [--strict] [--statusline] [--yes] [--managed-dir <dir>]
                                                                 enroll this machine (admin rights)
pacegate status [--json]                                         your usage, budgets and what is monitored
pacegate doctor [--json]                                         diagnose the install
pacegate uninstall [--yes] [--managed-dir <dir>]                 remove Pacegate from this machine (admin rights;
                                                                 --yes is required without a terminal)
pacegate hook <session-start|prompt|tool|model-switch|usage>    (internal) Claude Code hook
pacegate usage-flush [transcript.jsonl...]                       (internal) report new usage from transcripts
pacegate statusline                                              (internal) Claude Code status line
pacegate refresh                                                 (internal) refresh the status line cache
pacegate --version

--managed-dir <dir>  write to <dir> instead of the system managed settings folder (testing; no admin rights
                     needed, no /usr/local/bin/pacegate; Claude Code does not read it unless it is the real folder)
```

How to run it:

- **Server host:** `npx pacegate@2 <command>`, or inside the Docker image: `docker exec pacegate node bin/pacegate.js <command>`.
- **Developer machine, before enrolling:** `npx -y pacegate@2 <command>`.
- **Developer machine, after enrolling:** `pacegate <command>` on macOS and Linux (enrollment adds `/usr/local/bin/pacegate`). On Windows, keep using `npx -y pacegate@2 <command>`.

`pacegate help`, `--help` and `-h` print the usage. `--help` and `-h` after a command also print the usage without running it, for example `pacegate admin reset-password --help` or `pacegate server -h`. `pacegate --version` (also `-v`, `version`) prints the version. An unknown command prints the usage and exits with status 2.

---

## Server commands

### `pacegate server`

Runs the API, the dashboard and the database in one process.

| Flag | Env | Default |
|---|---|---|
| `--port <n>` | `PORT` | `8787` |
| `--host <addr>` | `HOST` | `0.0.0.0` |
| `--data <dir>` | `DATA_DIR` | `./data` (relative to the current directory) |

The database is `<data>/pacegate.db`. Other environment variables (`ADMIN_PASSWORD`, `ADMIN_USERNAME`, `PACEGATE_TRUST_PROXY`, `PACEGATE_SECURE_COOKIE`, `PACEGATE_METRICS`, `PACEGATE_METRICS_TOKEN`) are described in [install.md](install.md#npm--nodejs).

On first start with an empty database and no `ADMIN_PASSWORD`, it logs:

```
First-run setup: open http://localhost:8787/setup and enter this setup token: <token>
```

It stops cleanly on `SIGTERM` and `SIGINT`.

### `pacegate admin reset-password <username>`

Run on the server host against the server's data directory (`--data`, else `DATA_DIR`, else `./data`). Sets a new random temporary password for that admin, prints it once, signs that admin out everywhere and records the reset in the audit log. It is safe to run while the server is running.

```sh
npx pacegate@2 admin reset-password admin --data /var/lib/pacegate
docker compose -f docker/compose.yml exec pacegate node bin/pacegate.js admin reset-password admin
```

### `pacegate demo-seed`

Fills an **empty** database with fictional developers, teams, budgets and about a month of usage, so you can try the dashboard. It refuses to run if the database already has developers, teams, budgets or usage. Don't run it against your real data directory.

- With no admin yet, it creates one: `--username` (default `admin`) and `--password` (default: a random password, printed at the end).
- If an admin already exists (for example one created from `ADMIN_PASSWORD`), pass that admin's `--username` and `--password`.

```sh
npx pacegate@2 demo-seed --data ./demo-data
npx pacegate@2 server --data ./demo-data
```

---

## Developer machine commands

### `pacegate enroll <server-url> <code>`

Enrolls this machine for the developer the code was generated for. Needs admin rights: `sudo` on macOS and Linux, an Administrator terminal on Windows.

| Option | Effect |
|---|---|
| `--yes`, `-y` | Skip the confirmation prompt. Without a terminal and without `--yes`, enrollment is cancelled. |
| `--strict` | Fail closed on this machine: prompts are blocked when the server can't be reached (after a 5-minute grace period), and the prompt, tool and model-switch hooks get `"onFailure": "block"`. |
| `--statusline` | Add Pacegate's status line segment. An existing managed status line keeps running first. |
| `--managed-dir <dir>` | For testing: write to `<dir>` instead of the system managed settings folder. No admin rights needed and no `/usr/local/bin/pacegate`. Claude Code only reads the real folder. When this flag is present, the folder argument is required. |

- `<server-url>` must be `http://` or `https://`. Plain `http` to anything other than `localhost` prints a warning.
- `<code>` is the enrollment code from the dashboard (`PG-` followed by groups of letters and digits). It is single use and expires 24 hours after it was generated.
- It prints what it will change, what is collected, and the developer notice. [install.md](install.md#what-enrollment-changes) describes every file it writes.
- Re-running with a new code updates the install and keeps everything else in the managed settings.
- If `claude --version` reports a version older than 2.1.251, the model-switch hook is left out. With `--strict` and a version older than 2.1.295, it prints a note that hook crashes are not covered.

Exit status: 0 on success; 1 when cancelled, when the code is invalid, used or expired, when the server can't be reached within 15 seconds, or without admin rights.

### `pacegate status`

The developer's own view. Run it as the developer, without sudo.

```
Pacegate · Acme · Dana Lee (team Platform)
Status: ok

Your usage (estimated from token counts at list prices):
  day          $3.20       1.1M tokens      41 requests
  week        $18.75       6.4M tokens     230 requests
  month       $61.40      21.0M tokens     801 requests

Budgets:
  [######--------------]  32%  Your budget · $10.00/day  $3.20 / $10.00  resets Sun, Dec 13, 00:00 (Europe/Berlin)
  [#######-------------]  37%  Team Platform · $50.00/week each  $18.75 / $50.00 (soft)  resets Mon, Dec 14, 00:00 (Europe/Berlin)

Models: sonnet, haiku
If the server is unreachable: Claude Code keeps working (guardrail mode)

What your organization sees:
  Your organization monitors Claude Code usage metadata (estimated cost, tokens, model, session counts) with Pacegate. ...
  Collected: model, token counts (so estimated cost), message and session ids, timestamps, device name. Not collected: prompts, code, file contents.
  How: Claude Code hooks read the token counts of each reply from your local session transcript after each turn.
```

- `Status` is `ok`, `near a limit`, `LIMIT REACHED` or `PAUSED by your admin` (with the admin's message).
- `(soft)` marks a budget that only warns.
- Reset times are shown in your organization's timezone (the one budgets use, set in the dashboard), labelled with it, the same as in block messages.
- If the server can't be reached, it says so and shows the last known state.
- `--json` prints the raw server reply (the `GET /api/v1/me` shape in [api.md](api.md)), or the last known reply when the server can't be reached. If nothing is cached it prints `{"error": "..."}` and exits with status 1.

Exit status: 1 when the machine is not enrolled, or when the server can't be reached and nothing is cached.

### `pacegate doctor`

Checks the install and explains what is wrong. Run it as the developer, without sudo. Every line starts with `OK`, `WARN`, `FAIL` or `INFO`; a FAIL or WARN line comes with the fix. [troubleshooting.md](troubleshooting.md) explains each message.

```
INFO Node v22.22.0 at /usr/local/bin/node
OK   Enrolled as Dana Lee (Acme), device 12, guardrail (fail open)
OK   Hook runtime: /usr/local/bin/node
OK   Managed hooks: SessionStart, UserPromptSubmit, PreToolUse, PreModelSwitch, Stop, SubagentStop, PreCompact, SessionEnd
OK   Server https://pacegate.example.com: up (2.0.0, 38 ms)
OK   Last usage report received 2026-12-12T10:42:07.118Z
OK   Hook round trip (PreToolUse): 52 ms, exit 0
INFO Decision cache: /Users/dana/Library/Caches/pacegate/state.json (updated 2026-12-12T10:42:09.003Z)
OK   Usage queue empty (last report 2026-12-12T10:42:07.040Z)
OK   Claude Code 2.1.346
```

- `--json` prints the results as a JSON array of `{ "level", "title", "detail" }`.
- The hook round-trip check sends one real tool check to the server, under the session id `doctor`.

Exit status: 1 if any line is FAIL, otherwise 0.

### `pacegate uninstall`

Removes Pacegate from this machine. Needs admin rights. In a terminal it asks for confirmation unless `--yes` is given. Without a terminal (scripts, MDM) it changes nothing unless `--yes` is given, the same as `enroll`. `--managed-dir <dir>` works as for `enroll`.

Exit status: 0 when removed or not installed; 1 when cancelled or without admin rights.

- Removes only Pacegate's hook entries (and its status line, putting back the previous one) from the managed settings file. Other settings are kept.
- Deletes the `pacegate/` folder and the `/usr/local/bin/pacegate` script.
- If the file didn't exist before Pacegate and is now empty, deletes it.
- Doesn't contact the server: revoke the device in the dashboard as well.

---

## Internal commands

Claude Code runs these through the hooks. You don't need to run them yourself.

| Command | Run by | What it does |
|---|---|---|
| `pacegate hook session-start` | `SessionStart` | Shows the monitoring notice (once per notice text) and any warning; records the session's model |
| `pacegate hook prompt` | `UserPromptSubmit` | Asks the server: allow, warn (one-line message) or block (with reason). Server time limit 1.5 s. |
| `pacegate hook tool` | `PreToolUse` | Denies the tool call when paused, over a hard budget, or on a disallowed session model. Uses a local decision cache younger than 20 s, otherwise asks the server. |
| `pacegate hook model-switch` | `PreModelSwitch` | Refuses a switch to a disallowed model |
| `pacegate hook usage` | `Stop`, `SubagentStop`, `PreCompact`, `SessionEnd` | Starts `usage-flush` in the background and exits at once without output |
| `pacegate usage-flush [files]` | the usage hook | Reads new lines from the given session transcripts (and the session's subagent and model-call logs), queues the usage records and sends them to the server |
| `pacegate statusline` | Claude Code status line (with `--statusline`) | Prints `$3.20 / $10.00 today · 68% week (est.)` from the local cache, never waiting for the network |
| `pacegate refresh` | the status line | Fetches the developer's current state from the server in the background and updates the local cache |

The hooks are designed never to break Claude Code: an internal error makes them exit 0 without output. In strict mode, a server that can't be reached blocks the prompt instead.

The hooks read their configuration from the fixed install location only, never from environment variables, so a developer can't point them somewhere else.
