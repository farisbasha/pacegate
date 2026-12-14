import test from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs } from '../../src/cli/enroll.js';

test('a supplied --managed-dir must have a nonempty folder argument', () => {
  for (const args of [[], [''], ['  '], ['--strict'], ['-y']]) {
    assert.throws(() => parseArgs(['--managed-dir', ...args]), /--managed-dir needs a folder/);
  }
});

test('--managed-dir accepts a directory and leaves other options intact', () => {
  assert.deepEqual(parseArgs(['--managed-dir', './my settings', '--yes']), {
    positional: [],
    managedDir: './my settings',
    yes: true,
  });
  assert.equal(parseArgs([]).managedDir, undefined);
});
