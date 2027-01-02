import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { loadConfig, readCache } from '../../src/cli/hook.js';

test('loadConfig ignores valid JSON that is not an object', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pacegate-config-'));
  try {
    const path = join(dir, 'config.json');
    for (const raw of ['null', '[]', '"text"', '42', 'true']) {
      writeFileSync(path, raw);
      assert.equal(loadConfig(path), null, raw);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readCache falls back to an empty object when state.json is not an object', () => {
  const home = mkdtempSync(join(tmpdir(), 'pacegate-home-'));
  const cachePath =
    process.platform === 'darwin'
      ? join(home, 'Library', 'Caches', 'pacegate', 'state.json')
      : process.platform === 'win32'
        ? join(home, 'AppData', 'Local', 'pacegate', 'state.json')
        : join(home, '.cache', 'pacegate', 'state.json');
  const prev = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    LOCALAPPDATA: process.env.LOCALAPPDATA,
  };
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.LOCALAPPDATA = join(home, 'AppData', 'Local');
  try {
    mkdirSync(dirname(cachePath), { recursive: true });
    for (const raw of ['null', '[]', '"text"', '42', 'true', '{bad json']) {
      writeFileSync(cachePath, raw);
      assert.deepEqual(readCache(), {}, raw);
    }
  } finally {
    for (const [key, value] of Object.entries(prev)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(home, { recursive: true, force: true });
  }
});
