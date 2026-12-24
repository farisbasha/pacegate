#!/usr/bin/env node
// Pacegate CLI entry. Keep this file tiny: hooks and statusline must start fast (no sqlite, no server code).
const [, , cmd, ...rest] = process.argv;

const HELP = `pacegate - budgets, model rules and a live usage dashboard for Claude Code teams

Usage:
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
                       A folder argument is required.
`;

/**
 * Load a server-side module (needs node:sqlite). Before Node 22.13 node:sqlite is behind --experimental-sqlite:
 * re-exec with the flag if needed (returns null in this process then).
 */
async function loadServer(file) {
  const origEmit = process.emitWarning;
  process.emitWarning = (w, ...a) => (String(w?.message ?? w).includes('SQLite') ? undefined : origEmit.call(process, w, ...a));
  try { await import('node:sqlite'); } catch {
    if (!process.execArgv.includes('--experimental-sqlite')) {
      const { spawn } = await import('node:child_process');
      const c = spawn(process.execPath, ['--experimental-sqlite', ...process.argv.slice(1)], { stdio: 'inherit' });
      for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => c.kill(s));
      c.on('exit', (code) => process.exit(code ?? 1));
      return null;
    }
    console.error(`pacegate ${cmd} needs Node.js >= 22.5 with node:sqlite.`);
    process.exit(1);
  }
  try { return await import(`../src/server/${file}`); } catch (e) {
    if (e.code === 'ERR_MODULE_NOT_FOUND') { console.error(`The server is not part of this installed copy. Run it with: npx pacegate ${cmd}`); process.exit(1); }
    throw e;
  }
}

const COMMANDS = ['server', 'admin', 'demo-seed', 'enroll', 'status', 'doctor', 'uninstall', 'hook', 'statusline', 'usage-flush', 'refresh'];

async function main() {
  if (COMMANDS.includes(cmd) && (rest.includes('--help') || rest.includes('-h'))) {
    process.stdout.write(HELP);
    return;
  }
  switch (cmd) {
    case 'hook': return (await import('../src/cli/hook.js')).runHook(rest[0]);
    case 'statusline': return (await import('../src/cli/statusline.js')).runStatusline();
    case 'refresh': return (await import('../src/cli/hook.js')).runRefresh();
    case 'usage-flush': {
      const { loadConfig } = await import('../src/cli/hook.js');
      return (await import('../src/cli/usage.js')).runUsageFlush(rest, loadConfig());
    }
    case 'server': return (await loadServer('index.js'))?.startServer(rest);
    case 'demo-seed': return (await loadServer('demo-seed.js'))?.runDemoSeed(rest);
    case 'admin': return (await loadServer('admin-cli.js'))?.runAdminCli(rest);
    case 'enroll': return (await import('../src/cli/enroll.js')).runEnroll(rest);
    case 'uninstall': return (await import('../src/cli/uninstall.js')).runUninstall(rest);
    case 'status': return (await import('../src/cli/status.js')).runStatus(rest);
    case 'doctor': return (await import('../src/cli/doctor.js')).runDoctor(rest);
    case '--version': case '-v': case 'version': {
      const { VERSION } = await import('../src/shared/version.js');
      console.log(VERSION); return;
    }
    case undefined: case 'help': case '--help': case '-h':
      process.stdout.write(HELP); return;
    default:
      process.stderr.write(`Unknown command: ${cmd}\n\n${HELP}`);
      process.exitCode = 2;
  }
}

main().catch((e) => {
  if (cmd === 'hook' || cmd === 'statusline' || cmd === 'usage-flush') process.exit(0); // never break Claude Code (fail-closed is handled inside the hook)
  console.error(e?.message || e);
  process.exit(1);
});
