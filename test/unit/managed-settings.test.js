import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeManaged, unmergeManaged } from '../../src/cli/managed-settings.js';
import { pacegateHooks, hookCommand, isPacegateCommand } from '../../src/shared/managed-block.js';

const BIN = '/Library/Application Support/ClaudeCode/pacegate/app/bin/pacegate.js';
const block = (strict = false, statusline = false) => pacegateHooks('/usr/local/bin/node', BIN, { strict, statusline });

const companyExisting = () => ({
  permissions: { deny: ['Bash(rm -rf /)'] },
  env: { HTTPS_PROXY: 'http://proxy:3128', OTEL_LOGS_EXPORTER: 'none', CLAUDE_CODE_ENABLE_TELEMETRY: '1' },
  hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: '/opt/acme/check.sh' }] }] },
  statusLine: { type: 'command', command: '/opt/acme/status.sh' },
  companyAnnouncements: ['hello'],
});

test('merge writes only hook entries: env, telemetry and statusLine untouched', () => {
  const orig = companyExisting();
  const { settings, manifest } = mergeManaged(orig, block(), BIN);
  assert.deepEqual(Object.keys(settings).sort(), Object.keys(orig).sort(), 'no new top-level keys');
  assert.deepEqual(settings.env, orig.env);
  assert.deepEqual(settings.statusLine, orig.statusLine);
  assert.deepEqual(settings.permissions, orig.permissions);
  assert.equal(settings.hooks.PreToolUse.length, 2);
  assert.equal(settings.hooks.PreToolUse[0].hooks[0].command, '/opt/acme/check.sh');
  for (const e of ['SessionStart', 'UserPromptSubmit', 'PreModelSwitch', 'Stop', 'SubagentStop', 'PreCompact', 'SessionEnd']) assert.ok(settings.hooks[e][0].hooks[0].command.includes(BIN), e);
  assert.match(settings.hooks.Stop[0].hooks[0].command, / hook usage$/);
  assert.equal(settings.allowManagedHooksOnly, undefined, 'never set');
  assert.equal(manifest.env_prev, undefined);
  assert.equal(manifest.file_existed, true);
  assert.deepEqual(unmergeManaged(settings, manifest), orig);
});

test('--statusline wraps the existing one; re-enroll without it gives it back', () => {
  const first = mergeManaged(companyExisting(), block(false, true), BIN);
  assert.ok(first.settings.statusLine.command.includes(BIN));
  assert.deepEqual(first.manifest.statusline_prev, { type: 'command', command: '/opt/acme/status.sh' });
  const again = mergeManaged(first.settings, block(false, true), BIN, first.manifest);
  assert.deepEqual(again.manifest.statusline_prev, { type: 'command', command: '/opt/acme/status.sh' }, 'keeps the ORIGINAL previous value');
  assert.equal(again.settings.hooks.UserPromptSubmit.length, 1, 'no duplicate hooks');
  const off = mergeManaged(again.settings, block(), BIN, again.manifest);
  assert.deepEqual(off.settings.statusLine, { type: 'command', command: '/opt/acme/status.sh' });
  assert.deepEqual(unmergeManaged(off.settings, off.manifest), companyExisting());
});

test('re-enroll over a pre-release install never touches env; uninstall restores what that install changed', () => {
  const orig = { env: { HTTPS_PROXY: 'p', OTEL_LOGS_EXPORTER: 'none' } };
  const old = { env: { HTTPS_PROXY: 'p', OTEL_LOGS_EXPORTER: 'otlp', OTEL_EXPORTER_OTLP_ENDPOINT: 'https://pg' }, hooks: {} };
  const oldManifest = { env_prev: { OTEL_LOGS_EXPORTER: 'none', OTEL_EXPORTER_OTLP_ENDPOINT: null }, file_existed: true };
  const { settings, manifest } = mergeManaged(old, block(), BIN, oldManifest);
  assert.deepEqual(settings.env, old.env, 'enroll writes no env at all');
  assert.deepEqual(manifest.env_prev, oldManifest.env_prev);
  assert.deepEqual(unmergeManaged(settings, manifest), { env: orig.env });
});

test('fresh file: only hooks; unmerge returns null so the file can be deleted', () => {
  const { settings, manifest } = mergeManaged(null, block(), BIN);
  assert.deepEqual(Object.keys(settings), ['hooks']);
  assert.equal(manifest.file_existed, false);
  assert.equal(unmergeManaged(settings, manifest), null);
});

test('unmerge keeps keys an admin added after install', () => {
  const { settings, manifest } = mergeManaged(null, block(), BIN);
  settings.model = 'sonnet';
  settings.hooks.Stop.push({ hooks: [{ type: 'command', command: 'echo stop' }] });
  const out = unmergeManaged(settings, manifest);
  assert.deepEqual(out, { model: 'sonnet', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo stop' }] }] } });
});

test('strict mode adds onFailure: block to gate hooks only, never to usage hooks', () => {
  const b = block(true);
  assert.equal(b.hooks.UserPromptSubmit[0].hooks[0].onFailure, 'block');
  assert.equal(b.hooks.PreToolUse[0].hooks[0].onFailure, 'block');
  assert.equal(b.hooks.PreModelSwitch[0].hooks[0].onFailure, 'block');
  for (const e of ['SessionStart', 'Stop', 'SubagentStop', 'PreCompact', 'SessionEnd']) assert.equal(b.hooks[e][0].hooks[0].onFailure, undefined, e);
  assert.equal(block(false).hooks.UserPromptSubmit[0].hooks[0].onFailure, undefined);
  assert.equal(b.statusLine, undefined, 'statusLine only on request');
});

test('hook command quotes paths with spaces and uses an absolute node', () => {
  assert.equal(hookCommand('/usr/bin/node', BIN, 'hook', 'prompt'), `"/usr/bin/node" "${BIN}" hook prompt`);
  assert.equal(hookCommand('/a"b', '/c$d'), '"/a\\"b" "/c\\$d"');
});

test('recognises Pacegate commands without removing unrelated hooks', () => {
  assert.equal(isPacegateCommand(`node "${BIN}" hook prompt`, BIN), true);
  assert.equal(isPacegateCommand('/opt/acme/check.sh', BIN), false);
  assert.equal(isPacegateCommand('node /opt/pacegate/app/bin/pacegate.js hook prompt'), true);
  assert.equal(isPacegateCommand('node C:\\PaceGate\\APP\\BIN\\PACEGATE.JS hook prompt'), true);
  assert.equal(isPacegateCommand('node /opt/pacegate/other/bin/pacegate.js'), false);
  for (const input of [undefined, null, 42]) {
    assert.equal(isPacegateCommand(input, BIN), false);
    assert.equal(isPacegateCommand(input), false);
  }
});
