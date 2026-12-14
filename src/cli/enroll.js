// `pacegate enroll <server-url> <code> [--strict] [--statusline] [--yes]`
import { readFileSync, writeFileSync, mkdirSync, renameSync, cpSync, rmSync, existsSync, chmodSync, accessSync, constants } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { hostname, userInfo } from 'node:os';
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { layout, managedDir } from './paths.js';
import { request } from './client.js';
import { pacegateHooks } from '../shared/managed-block.js';
import { mergeManaged } from './managed-settings.js';

const PKG_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

export function parseArgs(argv) {
  const opts = { positional: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--strict') opts.strict = true;
    else if (a === '--yes' || a === '-y') opts.yes = true;
    else if (a === '--statusline') opts.statusline = true;
    else if (a === '--managed-dir') {
      const directory = argv[i + 1];
      if (!directory?.trim() || directory.startsWith('-')) throw new Error('--managed-dir needs a folder');
      opts.managedDir = directory;
      i++;
    } else if (a.startsWith('--')) throw new Error(`Unknown option ${a}`);
    else opts.positional.push(a);
  }
  return opts;
}

export function readJsonFile(path) {
  if (!existsSync(path)) return null;
  const text = readFileSync(path, 'utf8');
  if (!text.trim()) return {};
  try { return JSON.parse(text); } catch (e) { throw new Error(`${path} is not valid JSON (${e.message}). Fix it first; Pacegate will not overwrite it.`); }
}

export function writeJsonAtomic(path, obj, mode = 0o644) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.pacegate-${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', { mode });
  renameSync(tmp, path);
  try { chmodSync(path, mode); } catch { /* windows */ }
}

export function requireAdmin(dir, isOverride) {
  if (isOverride) return;
  if (process.platform !== 'win32') {
    if (process.getuid && process.getuid() !== 0) {
      throw new Error(`Writing Claude Code managed settings (${dir}) needs admin rights. Re-run with sudo:\n  sudo npx -y pacegate@2 ${process.argv.slice(2).join(' ')}`);
    }
    return;
  }
  try {
    mkdirSync(dir, { recursive: true });
    accessSync(dir, constants.W_OK);
    const probe = join(dir, `.pacegate-probe-${process.pid}`);
    writeFileSync(probe, ''); rmSync(probe);
  } catch {
    throw new Error(`Writing ${dir} needs admin rights. Open an Administrator terminal and run the command again.`);
  }
}

export function detectClaudeVersion() {
  const candidates = ['claude'];
  const sudoUser = process.env.SUDO_USER;
  if (sudoUser) {
    const home = process.platform === 'darwin' ? `/Users/${sudoUser}` : `/home/${sudoUser}`;
    candidates.push(join(home, '.local', 'bin', 'claude'), join(home, '.claude', 'local', 'claude'));
  }
  for (const c of candidates) {
    try {
      const r = spawnSync(c, ['--version'], { timeout: 8000, encoding: 'utf8', shell: process.platform === 'win32' });
      const m = /(\d+\.\d+\.\d+)/.exec(r.stdout || '');
      if (r.status === 0 && m) return m[1];
    } catch { /* try next */ }
  }
  return null;
}

export function versionAtLeast(v, min) {
  if (!v) return false;
  const a = v.split('.').map(Number); const b = min.split('.').map(Number);
  for (let i = 0; i < 3; i++) { if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0); }
  return true;
}

async function confirm(question) {
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { return /^y(es)?$/i.test((await rl.question(question)).trim()); } finally { rl.close(); }
}

/** Copy the CLI runtime (no server) into the managed dir so hooks never depend on an npx cache. */
export function installApp(appDir) {
  if (resolve(appDir) === resolve(PKG_ROOT)) return; // re-enrolling from the installed copy itself
  if (existsSync(appDir)) rmSync(appDir, { recursive: true, force: true });
  mkdirSync(appDir, { recursive: true });
  cpSync(join(PKG_ROOT, 'bin'), join(appDir, 'bin'), { recursive: true });
  cpSync(join(PKG_ROOT, 'src', 'cli'), join(appDir, 'src', 'cli'), { recursive: true });
  cpSync(join(PKG_ROOT, 'src', 'shared'), join(appDir, 'src', 'shared'), { recursive: true });
  cpSync(join(PKG_ROOT, 'package.json'), join(appDir, 'package.json'));
}

export const SHIM_PATH = '/usr/local/bin/pacegate';
const SHIM_MARK = '# Installed by pacegate enroll';

/** Put `pacegate` on PATH (macOS/Linux) so developers can run `pacegate status`. Never overwrites a foreign file. */
export function installShim(nodePath, binPath, shimPath = SHIM_PATH) {
  if (process.platform === 'win32') return null;
  try {
    if (existsSync(shimPath) && !readFileSync(shimPath, 'utf8').includes(SHIM_MARK)) return null;
    mkdirSync(dirname(shimPath), { recursive: true });
    writeFileSync(shimPath, `#!/bin/sh\n${SHIM_MARK}\nexec "${nodePath}" "${binPath}" "$@"\n`, { mode: 0o755 });
    chmodSync(shimPath, 0o755);
    return shimPath;
  } catch { return null; }
}

export function removeShim(shimPath) {
  try { if (shimPath && readFileSync(shimPath, 'utf8').includes(SHIM_MARK)) rmSync(shimPath); } catch { /* gone */ }
}

export async function runEnroll(argv, { log = console.log } = {}) {
  const opts = parseArgs(argv);
  const [serverArg, code] = opts.positional;
  if (!serverArg || !code) throw new Error('Usage: pacegate enroll <server-url> <code> [--strict] [--statusline] [--yes]');
  let serverUrl;
  try { const u = new URL(serverArg); if (!/^https?:$/.test(u.protocol)) throw new Error(); serverUrl = u.origin + u.pathname.replace(/\/+$/, ''); } catch { throw new Error(`Not a valid http(s) URL: ${serverArg}`); }
  const L = layout(opts.managedDir || managedDir());
  requireAdmin(L.base, !!opts.managedDir);

  const existing = readJsonFile(L.managedSettings);
  const local = /^(localhost|127\.|\[::1\])/.test(new URL(serverUrl).host);
  if (serverUrl.startsWith('http:') && !local) log('WARNING: the server URL is plain http. Device tokens and usage metadata travel unencrypted. Use https in production.');

  const claudeVersion = detectClaudeVersion();
  log(`
Pacegate enrollment
  Server:           ${serverUrl}
  Managed settings: ${L.managedSettings}
  Mode:             ${opts.strict ? 'STRICT (fail closed: if the server cannot be reached, prompts are blocked)' : 'guardrail (fail open: if the server cannot be reached, Claude Code keeps working)'}
  Claude Code:      ${claudeVersion || 'not found on PATH (that is ok)'}

What this does:
  - Adds Claude Code hooks (managed settings, nothing else is changed). They check your budget before each
    prompt and tool call, and after each turn report token usage read from the session transcript.
    Sent: model, token counts, message and session ids, timestamps. NOT sent: prompt text, code, file contents.
  - Does not change Claude Code's telemetry or any env setting.${opts.statusline ? '\n  - Adds a status line segment with your usage.' : ''}
  - Does not read, store or send your Claude login or API keys.
  - The developer on this machine can see their own usage with: pacegate status
  Only enroll machines your organization manages, for developers who have their own Claude seat or a company credential.
`);
  if (!opts.yes && !(await confirm('Continue? [y/N] '))) { log('Cancelled.'); process.exitCode = 1; return; }

  const osUser = process.env.SUDO_USER || (() => { try { return userInfo().username; } catch { return null; } })();
  const { VERSION } = await import('../shared/version.js');
  const r = await request('POST', `${serverUrl}/api/v1/enroll`, {
    body: { code, device: { hostname: hostname().slice(0, 200), platform: process.platform, os_user: osUser, claude_version: claudeVersion, pacegate_version: VERSION, strict: !!opts.strict } },
    timeoutMs: 15000,
  });
  if (!r.ok) {
    const msg = r.json?.message || (r.error === 'timeout' ? 'the server did not answer in 15 s' : r.error || `HTTP ${r.status}`);
    throw new Error(`Enrollment failed: ${msg}`);
  }
  const reg = r.json;

  // 1. runtime copy + config
  installApp(L.app);
  const nodePath = process.execPath;
  const config = {
    server_url: serverUrl, device_id: reg.device_id, device_token: reg.device_token,
    user: reg.user, org_name: reg.org_name, fail_mode: reg.fail_mode, strict: !!opts.strict, notice: reg.notice,
    node_path: nodePath, claude_version: claudeVersion, installed_at: new Date().toISOString(), version: VERSION,
  };
  // World-readable on purpose: hooks run as the developer and need the token. It is device-scoped and revocable.
  writeJsonAtomic(L.config, config, 0o644);

  // 2. backup (first install only)
  const prevManifest = readJsonFile(L.manifest);
  if (existing && !prevManifest) {
    mkdirSync(L.backups, { recursive: true });
    writeJsonAtomic(join(L.backups, `managed-settings.${Date.now()}.json`), existing, 0o600);
  }

  // 3. merge managed settings
  const block = pacegateHooks(nodePath, L.bin, { strict: !!opts.strict, statusline: !!opts.statusline });
  if (claudeVersion && !versionAtLeast(claudeVersion, '2.1.251')) delete block.hooks.PreModelSwitch;
  if (opts.strict && claudeVersion && !versionAtLeast(claudeVersion, '2.1.295')) {
    log(`NOTE: Claude Code ${claudeVersion} ignores "onFailure": "block". Update Claude Code for strict mode to cover hook crashes.`);
  }
  const { settings, manifest } = mergeManaged(existing, block, L.bin, prevManifest);
  manifest.installed_at = config.installed_at;
  if (!opts.managedDir) manifest.shim = installShim(nodePath, L.bin) || manifest.shim || null;
  manifest.managed_settings = L.managedSettings;
  writeJsonAtomic(L.managedSettings, settings, 0o644);
  writeJsonAtomic(L.manifest, manifest, 0o644);

  log(`
Enrolled as "${reg.user?.name}" (${reg.org_name}). Device id ${reg.device_id}.

Notice for the developer: ${reg.notice}

Claude Code picks this up at its next start. Check with: ${manifest.shim ? 'pacegate doctor' : `"${nodePath}" "${L.bin}" doctor`}
If your organization also uses claude.ai server-managed settings, see "pacegate doctor": they take precedence over this file.`);
  if (manifest.statusline_prev) log('Your existing status line is kept: Pacegate shows its segment after it.');
  return { config, settings, manifest };
}
