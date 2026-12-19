import { test } from 'node:test';
import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { cacheDir, layout, managedDir } from '../../src/cli/paths.js';

test('managed settings use the fixed system directory on each platform', () => {
  assert.equal(managedDir('darwin'), '/Library/Application Support/ClaudeCode');
  assert.equal(managedDir('win32'), 'C:\\Program Files\\ClaudeCode');
  assert.equal(managedDir('linux'), '/etc/claude-code');
});

test('layout keeps managed settings at the base and the runtime under pacegate', () => {
  const base = '/tmp/x';
  const paths = layout(base);
  assert.equal(paths.managedSettings, join(base, 'managed-settings.json'));
  assert.equal(paths.dropInDir, join(base, 'managed-settings.d'));
  assert.equal(paths.config, join(base, 'pacegate', 'config.json'));
  assert.equal(paths.manifest, join(base, 'pacegate', 'install.json'));
  assert.equal(paths.backups, join(base, 'pacegate', 'backup'));
  assert.equal(paths.bin, join(base, 'pacegate', 'app', 'bin', 'pacegate.js'));
});

test('the macOS and Linux caches use their respective home directories', () => {
  assert.equal(cacheDir('darwin'), join(homedir(), 'Library', 'Caches', 'pacegate'));
  assert.equal(cacheDir('linux'), join(homedir(), '.cache', 'pacegate'));
});

test('the Windows cache uses LOCALAPPDATA when set and falls back to the home directory', (t) => {
  const previous = process.env.LOCALAPPDATA;
  t.after(() => {
    if (previous === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previous;
  });

  const custom = join(homedir(), 'custom local app data');
  process.env.LOCALAPPDATA = custom;
  assert.equal(cacheDir('win32'), join(custom, 'pacegate'));

  delete process.env.LOCALAPPDATA;
  assert.equal(cacheDir('win32'), join(homedir(), 'AppData', 'Local', 'pacegate'));
});
