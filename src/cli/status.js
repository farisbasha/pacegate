// `pacegate status`: the developer's own view. Usage, budgets, model rules, and what is monitored.
import { loadConfig, readCache, writeCache } from './hook.js';
import { request } from './client.js';
import { formatUsd, formatAmount } from '../shared/money.js';
import { configPath } from './paths.js';
import { fmtReset } from '../shared/windows.js';

function bar(pct, width = 20) {
  const n = Math.max(0, Math.min(width, Math.round((pct / 100) * width)));
  return '[' + '#'.repeat(n) + '-'.repeat(width - n) + ']';
}

export async function runStatus(argv = [], { log = console.log } = {}) {
  const json = argv.includes('--json');
  const cfg = loadConfig();
  if (!cfg) { log(`Pacegate is not set up on this machine (no ${configPath()}).`); process.exitCode = 1; return null; }
  const r = await request('GET', `${cfg.server_url}/api/v1/me`, { token: cfg.device_token, timeoutMs: 5000 });
  let me = r.ok ? r.json : null;
  const cache = readCache();
  if (me) { cache.decision = me; cache.fetched_at = Date.now(); writeCache(cache); }
  if (!me) {
    const msg = `Could not reach ${cfg.server_url}: ${r.json?.message || r.error || `HTTP ${r.status}`}`;
    if (cache.decision) {
      if (!json) { log(msg); log('Showing the last known state:'); }
      me = cache.decision;
    } else {
      log(json ? JSON.stringify({ error: msg }, null, 2) : msg);
      process.exitCode = 1; return null;
    }
  }
  if (json) { log(JSON.stringify(me, null, 2)); return me; }
  const lines = [];
  lines.push(`Pacegate · ${me.org_name || cfg.org_name} · ${me.user?.name || cfg.user?.name}${me.user?.team ? ` (team ${me.user.team})` : ''}`);
  lines.push(`Status: ${me.status === 'paused' ? `PAUSED by your admin${me.pause_message ? ` - ${me.pause_message}` : ''}` : me.decision === 'block' ? 'LIMIT REACHED' : me.decision === 'warn' ? 'near a limit' : 'ok'}`);
  if (me.usage) {
    lines.push('', 'Your usage (estimated from token counts at list prices):');
    for (const p of ['day', 'week', 'month']) {
      const u = me.usage[p];
      lines.push(`  ${p.padEnd(6)} ${formatUsd(u.usd).padStart(10)}  ${formatAmount('tokens', u.tokens).padStart(16)}  ${String(u.requests).padStart(6)} requests`);
    }
  }
  lines.push('', 'Budgets:');
  if (!me.budgets?.length) lines.push('  none');
  for (const b of me.budgets || []) {
    const pair = b.metric === 'usd' ? `${formatUsd(b.used)} / ${formatUsd(b.limit)}` : `${formatAmount('tokens', b.used)} / ${formatAmount('tokens', b.limit)}`;
    lines.push(`  ${bar(b.pct)} ${String(Math.round(b.pct)).padStart(3)}%  ${b.label}  ${pair}${b.hard ? '' : ' (soft)'}  resets ${me.timezone ? fmtReset(b.resets_at, me.timezone) : new Date(b.resets_at).toLocaleString()}`);
  }
  lines.push('', `Models: ${me.allowed_models ? me.allowed_models.join(', ') || 'none' : 'all allowed'}`);
  lines.push(`If the server is unreachable: ${cfg.strict || me.fail_mode === 'closed' ? 'prompts are BLOCKED (strict mode)' : 'Claude Code keeps working (guardrail mode)'}`);
  lines.push('', 'What your organization sees:', `  ${me.notice || cfg.notice}`);
  lines.push('  Collected: model, token counts (so estimated cost), message and session ids, timestamps, device name. Not collected: prompts, code, file contents.');
  lines.push('  How: Claude Code hooks read the token counts of each reply from your local session transcript after each turn.');
  log(lines.join('\n'));
  return me;
}
