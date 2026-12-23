# Troubleshooting

Start with `pacegate doctor` on the developer's machine. Run it as the developer, **not with sudo**: it reads files in the developer's home folder. On Windows, run `npx -y pacegate@2 doctor`.

Each line starts with `OK`, `WARN`, `FAIL` or `INFO`. The command exits with status 1 if any line is `FAIL`. `pacegate doctor --json` prints the same results as JSON, which is handy for bug reports and MDM scripts.

- [Doctor messages](#doctor-messages)
- [Common problems](#common-problems)
- [Hooks not firing](#hooks-not-firing)
- [Fail open vs strict](#fail-open-vs-strict)
- [Server and Docker problems](#server-and-docker-problems)
- [Lost admin password](#lost-admin-password)
- [Filing a bug](#filing-a-bug)

---

## Doctor messages

### Enrollment

| Message | Meaning and fix |
|---|---|
| `FAIL Not enrolled` | No Pacegate config on this machine. Generate a code in **Enroll devices** and run `sudo npx -y pacegate@2 enroll <server-url> <code>`. |
| `OK Enrolled as <name> (<org>), device <id>, guardrail (fail open)` | Enrolled. `strict (fail closed)` means the machine was enrolled with `--strict`. |
| `FAIL Node used by the hooks is missing: <path>` | The Node.js that ran `enroll` was removed or upgraded (common with nvm, fnm and Homebrew upgrades). Hooks fail open while this is broken, or block in strict mode. Enroll again with a new code, ideally with a system-wide Node.js. |

### Managed settings

| Message | Meaning and fix |
|---|---|
| `OK Managed hooks: SessionStart, UserPromptSubmit, PreToolUse, ...` | Pacegate's hooks are in the managed settings file. |
| `FAIL Managed hooks: none` or `No readable .../managed-settings.json` | The file is missing, unreadable or was overwritten, for example by an MDM job. Enroll again. If your MDM tool manages this file, add Pacegate's hooks there (see [install.md](install.md#rolling-out-with-mdm)). |
| `FAIL Missing Pacegate hooks: Stop, SubagentStop` (or others) | Part of Pacegate's hooks were removed. Without `Stop` and `SubagentStop`, usage is not reported. Enroll again to repair. |
| `INFO Managed statusLine is Pacegate` / `is not Pacegate` | Informational. Pacegate adds a status line only with `--statusline`. |
| `INFO allowManagedHooksOnly is on` | Only managed hooks run on this machine. Pacegate's hooks are managed, so they still run. |
| `INFO Drop-in managed settings present: <files>` | Files in `managed-settings.d/` merge with the main file. Check that none sets `disableAllHooks`. |

<a id="higher-managed-source"></a>

### A higher managed source overrides the file

```
FAIL claude.ai server-managed settings outrank this machine's managed-settings.json
FAIL MDM profile (/Library/Managed Preferences/com.anthropic.claudecode.plist) outrank this machine's managed-settings.json
```

This is the most common reason for "Pacegate shows no usage".

Claude Code reads policy from claude.ai server-managed settings first, then from MDM (a configuration profile or registry policy), then from the `managed-settings.json` file. Under the default `"first-wins"` behaviour, **only the highest source that sets any policy is used**. The file, with Pacegate's hooks, is then ignored completely, so nothing is metered or enforced. This happens even if the console only sets something unrelated.

Fix, in the higher source (claude.ai admin console → managed settings, or your MDM profile):

```json
{ "managedSourcesBehavior": "merge" }
```

With `"merge"`, Claude Code adds the file's hooks to the higher source's policy. Only use it if every lower source on your machines is under your control. Alternatively, put Pacegate's hook block (from **Enroll devices**, with real paths) into the higher source. Developers have to approve hooks that come from the console. Restart Claude Code and run `pacegate doctor` again; the line becomes `OK ... present with managedSourcesBehavior "merge": Pacegate's hooks still apply`.

Other lines in this group:

| Message | Fix |
|---|---|
| `FAIL ... set disableAllHooks: Pacegate cannot meter or enforce` | Remove `disableAllHooks` from that source. |
| `INFO Could not read the MDM profile contents` | Doctor found a macOS profile but could not read it. Check it for `managedSourcesBehavior` and `disableAllHooks` yourself. |

Doctor reads claude.ai settings from `~/.claude/remote-settings.json` (the cached copy for the user running doctor) and detects MDM profiles on macOS only. On Windows and Linux, check MDM and registry policies yourself. Reference: [Claude Code managed settings](https://code.claude.com/docs/en/managed-settings).

### Server and usage

| Message | Meaning and fix |
|---|---|
| `OK Server <url>: up (<version>, <ms> ms)` | The server answered `/healthz`. |
| `FAIL Server <url>: unreachable (<error>)` | Network, DNS, TLS or firewall problem, or the server is down. Try `curl <url>/healthz` from the same machine. In open mode Claude Code keeps working and usage is queued; in strict mode prompts are blocked. |
| `FAIL Device token rejected: <message>` | The device was revoked, or the developer was deleted. Generate a new code and enroll again. |
| `WARN The server has not received usage from this device yet` | Normal right after enrolling. Start Claude Code, finish one prompt, and run doctor again. If it stays, look for a FAIL line above, usually [a higher managed source](#higher-managed-source). |
| `OK Last usage report received <time>` | Usage is arriving. |
| `OK Hook round trip (PreToolUse): <ms> ms, exit 0` | The hook ran against the server. `WARN` means it took 2 seconds or more or failed: check the network path to the server. |
| `WARN <n> usage batch(es) waiting to be sent` | Reports could not be delivered yet. They are retried after each turn. If the number keeps growing, check the server line above. |
| `OK Usage queue empty (last report <time>)` | All usage was delivered. |
| `INFO Decision cache: <path>` | Where the last server decision is cached for this user. |

### Claude Code

| Message | Fix |
|---|---|
| `WARN Claude Code not found on PATH` | Informational if Claude Code is installed somewhere else. Pacegate works with any Claude Code that reads managed settings. |
| `WARN Claude Code <version>` with an update hint | Update to 2.1.295 or later for strict mode to cover hook crashes, and 2.1.251 or later for model-switch rules. |

---

## Common problems

**`sudo: npx: command not found`**
Node.js is installed per user (nvm, fnm, asdf), so `sudo` can't see it. Install Node.js system-wide, or run `sudo env "PATH=$PATH" npx -y pacegate@2 enroll ...`.

**`Enrollment failed: This enrollment code is unknown, already used, or expired.`**
Codes are single use and valid for 24 hours. Generate a new one. Copy the whole code, including `PG-`.

**`Writing Claude Code managed settings (...) needs admin rights.`**
Run with `sudo` on macOS and Linux, or in an Administrator terminal on Windows.

**`... is not valid JSON ... Pacegate will not overwrite it.`**
The existing `managed-settings.json` is broken. Fix the file (or restore it from your MDM), then enroll again.

**Prompts are blocked but the developer thinks they shouldn't be**
Run `pacegate status` to see which budget is at 100 % and when it resets. Budgets apply together: the developer's own, their team's and the organization's. Resets happen at midnight in the organization's timezone (Settings). Raise the limit, make it soft, or pause and resume in the dashboard; the change applies on the next prompt.

**"model ... is not allowed for you"**
A model rule applies (on the developer or their team). Switch with `/model`, or change the rule in the dashboard.

**Usage shows in the dashboard a few seconds late**
Expected. Usage is reported at the end of each turn (and every 15 seconds during long turns), not during a response.

**Estimated costs don't match the invoice**
Pacegate estimates from token counts and list prices. Differences come from contracted prices (set custom prices in **Settings → Pricing**), from seat plans where usage inside the allowance isn't billed per token, from usage on machines that are not enrolled, and from usage before enrollment, which is never counted.

**"Pacegate: cannot reach your usage server ... strict mode"**
The machine is in strict mode and the server couldn't be reached for more than 5 minutes. Fix connectivity, or choose **Open** under **Settings → Enforcement → When the server is unreachable** (machines enrolled with `--strict` stay strict until enrolled again without it).

**"This device was revoked by your admin"**
The device token no longer works. Enroll again with a new code, or uninstall.

**Developers don't see the status line**
The status line is added only with `enroll --statusline`. If `allowManagedHooksOnly` is set, only managed status lines run (Pacegate's is managed).

**The dashboard page says the dashboard isn't built**
You are running from a source checkout. Run `npm run build:dashboard`, or use the npm package or Docker image, which include the built dashboard.

**The live feed doesn't update behind a reverse proxy**
The proxy is buffering the server-sent events stream at `/api/live`. Turn buffering off for that path (`proxy_buffering off;` in nginx). The bundled Caddy configuration already does this.

**Enroll commands in the dashboard show `http://localhost:8787`**
Set **Settings → Organization → Public server URL** to the address developers use.

<a id="hooks-not-firing"></a>

## Hooks not firing

Symptoms: no usage in the dashboard, limits and pauses have no effect, `WARN The server has not received usage from this device yet` stays.

1. **Restart Claude Code.** Claude Code reads managed settings at startup. A session that was open during `enroll` does not have the hooks until it is restarted.
2. **Run `pacegate doctor`** as the developer. Fix every `FAIL` first. The usual ones are [a higher managed source](#higher-managed-source) and `Missing Pacegate hooks`.
3. **Ask Claude Code which settings it loaded.** Inside a session, `/status` lists the `Setting sources`; with several managed sources it names the one it used and the ones it skipped. `claude doctor` in a terminal lists settings entries Claude Code rejected.
4. **Check for `disableAllHooks`.** If any settings source sets it, no hook runs, Pacegate's included. Doctor flags it on claude.ai and MDM sources; check user and project settings yourself.
5. **Check the managed file is valid JSON.** If another tool rewrote `managed-settings.json` (an MDM job, a config manager), Pacegate's block may be gone. Enroll again, or add the hooks to the file that tool manages.
6. **Run a hook by hand.** Doctor does this for you (`Hook round trip (PreToolUse)`). To see the raw behaviour, pipe a synthetic payload, as the developer: `echo '{"session_id":"test","tool_name":"Read"}' | pacegate hook tool; echo "exit $?"`. No output and exit 0 means "allow". A block prints a JSON `permissionDecision: "deny"`. This does not read any Claude Code login or credential.

If usage is missing but hooks fire, check that the transcript path exists: Pacegate meters from the session transcript files that Claude Code names in each `Stop`/`SubagentStop` hook payload, so sessions that Claude Code does not write transcripts for cannot be metered.

<a id="fail-open-vs-strict"></a>

## Fail open vs strict

Pacegate decides on the server. When the server cannot be reached (network, DNS, TLS, server down, no answer within about 1.5 seconds), the hook falls back:

| Mode | When the server is unreachable |
|---|---|
| **Open** (default, "guardrail") | Claude Code keeps working. The last known `block` decision (for example a hit budget or a pause) still applies for 5 minutes. Usage reports wait in a local queue and are sent after the next turn. |
| **Strict** (`enroll --strict` on the machine, or **Strict** under **Settings → Enforcement** for everyone) | Prompts are blocked once the last good answer is older than 5 minutes. A recent `allow` still counts during that grace period. With Claude Code 2.1.295 or later, a hook that crashes or times out also blocks (`onFailure: "block"`); older versions ignore that and treat a crash as allow. |

A machine that was enrolled with `--strict` stays strict until it is enrolled again without it, whatever the dashboard says. Developers can see their mode with `pacegate status`.

Other cases:

- **Not enrolled or config missing:** the hooks do nothing and never interfere, in either mode.
- **Device revoked (`401`/`403`):** open mode allows silently; strict mode blocks with a message to ask the admin for a new enroll code.
- **Hook output is invalid or the hook is too slow:** Claude Code treats a non-blocking hook failure as "continue". Only strict mode on 2.1.295 or later turns that into a block.

<a id="server-and-docker-problems"></a>

## Server and Docker problems

**`needs Node.js >= 22.5 with node:sqlite`**
The server stores data with Node's built-in `node:sqlite`. Use Node.js 22.5 or later (22.13+ needs no flag; between 22.5 and 22.12 Pacegate restarts itself with `--experimental-sqlite`). The Docker image already has a suitable Node. This applies to `server`, `demo-seed` and `admin`; the developer-side hooks only need a working Node.js and are plain JavaScript.

**`EADDRINUSE` / "address already in use"**
Something else listens on port 8787. Pick another: `--port 9000` or `PORT=9000` for the npm server, and `-p 9000:8787` for `docker run` (the container port stays 8787; with Compose set `PACEGATE_PORT=9000`). Then use the new port in the enroll URL and in **Settings → Organization → Public server URL**.

**Container starts but the dashboard is unreachable**
`docker ps` should show `(healthy)`; if not, read `docker logs pacegate`. Check the `-p` mapping, that the host firewall or cloud security group allows the port, and from another machine `curl http://<host>:8787/healthz`. Binding to `127.0.0.1` (for example `PACEGATE_PORT=127.0.0.1:8787` with a proxy) is intentionally not reachable from other machines.

**The data is gone after recreating the container**
Data lives in `/data` inside the container. Always mount a volume (`-v pacegate-data:/data`) or a host folder. A host folder must be writable by the image's unprivileged `node` user (uid 1000).

**Cannot sign in: no admin exists / password ignored**
`ADMIN_PASSWORD` only creates the first admin on an empty database and is ignored afterwards. Without it, read the setup token from the log (`docker logs pacegate`) and open `/setup`. Forgotten password: [reset it](#lost-admin-password).

**HTTPS behind a proxy: client IPs or the cookie `Secure` flag look wrong**
Set `PACEGATE_TRUST_PROXY=1` (only if the proxy is the sole way in), or `PACEGATE_SECURE_COOKIE=1`. See [install.md](install.md).

**Enrollment says it cannot reach the server**
Run `curl <server-url>/healthz` from the developer machine. A corporate proxy or TLS inspection that the machine's Node.js does not trust also causes this; the error text names the cause (`timeout`, certificate, refused).

<a id="lost-admin-password"></a>

## Lost admin password

Passwords are stored as hashes, so nobody can look one up. Anyone with access to the server host can set a new one:

```sh
# npm install
npx pacegate@2 admin reset-password <username> --data /path/to/data

# Docker Compose
docker compose -f docker/compose.yml exec pacegate node bin/pacegate.js admin reset-password <username>

# docker run
docker exec pacegate node bin/pacegate.js admin reset-password <username>
```

It prints a new temporary password once, signs that admin out everywhere and records the reset in the audit log. Sign in and change the password under **Settings → Admins**. Changing `ADMIN_PASSWORD` does **not** reset anything once an admin exists.

## Filing a bug

Open an issue at https://github.com/farisbasha/pacegate/issues/new/choose and include:

- `pacegate doctor` output (or `pacegate doctor --json`),
- `pacegate --version`, `claude --version`, the OS, and how the server runs (Docker, Compose, npm),
- what you expected and what happened.

Doctor output contains your server URL, developer and organization names, hostname and file paths. Replace anything private before posting. Never post device tokens, enrollment codes or the contents of `config.json`.
