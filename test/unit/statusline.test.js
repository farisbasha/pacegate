import test from 'node:test';
import assert from 'node:assert/strict';
import { segment } from '../../src/cli/statusline.js';

const now = 1_800_000_000_000;
const decision = { statusline: '$3.20 / $10 today · 68% week (est.)' };

test('status line waits for the first server decision', () => {
  assert.equal(segment({}, now), 'Pacegate: waiting for server');
});

test('a fresh decision displays the server text unchanged', () => {
  assert.equal(segment({ decision, fetched_at: now }, now), decision.statusline);
});

test('an admin pause takes precedence over the limit message', () => {
  const paused = { ...decision, status: 'paused', tool_decision: 'block' };
  assert.equal(segment({ decision: paused, fetched_at: now }, now), 'Pacegate: PAUSED by admin');
});

test('a blocked tool adds the limit message after the server text', () => {
  const blocked = { ...decision, tool_decision: 'block' };
  assert.equal(segment({ decision: blocked, fetched_at: now }, now), `${decision.statusline} · LIMIT REACHED`);
});

test('a cached decision goes offline only after ten minutes', () => {
  const cache = { decision, fetched_at: now };
  const cutoff = now + 10 * 60_000;
  assert.equal(segment(cache, cutoff - 1), decision.statusline);
  assert.equal(segment(cache, cutoff), decision.statusline);
  assert.equal(segment(cache, cutoff + 1), `${decision.statusline} · offline`);
});

test('a decision without a fetch time is offline', () => {
  assert.equal(segment({ decision }, now), `${decision.statusline} · offline`);
});
