import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Db } from '../../src/server/db.js';
import { runRetention } from '../../src/server/retention.js';
import { UsageCtx, evaluateUser, loadUser } from '../../src/server/policy.js';

const DAY = 86400_000;

/** A database with one developer; `spend` books dollars at a moment. */
function setup(settings) {
  const db = new Db(':memory:');
  db.updateSettings(settings);
  const userId = Number(db.run("INSERT INTO users(name, created_at) VALUES ('Dev', '2026-01-01T00:00:00Z')").lastInsertRowid);
  return {
    db, userId,
    spend: (ts, usd) => db.run('INSERT INTO requests(ts, user_id, usd_micros) VALUES (?,?,?)', ts, userId, usd * 1e6),
    kept: () => db.all('SELECT ts FROM requests ORDER BY ts').map((r) => new Date(r.ts).toISOString()),
  };
}

test('a hard monthly budget blocks on the day it is reached, with 7 days of retention', () => {
  const { db, userId, spend } = setup({ retention_days: 7 });
  db.run("INSERT INTO budgets(scope, subject_id, metric, period, limit_value, hard, created_at) VALUES ('user', ?, 'usd', 'month', 100, 1, '2026-01-01T00:00:00Z')", userId);
  const evening = {};
  for (let d = 1; d <= 20; d++) { // 10 dollars at noon, the clean-up and a look at the budget at 20:00
    spend(Date.UTC(2026, 9, d, 12), 10);
    const now = Date.UTC(2026, 9, d, 20);
    runRetention({ db }, now);
    const b = evaluateUser(new UsageCtx(db, new Date(now)), loadUser(db, userId)).budgets[0];
    evening[d] = [b.used, b.state];
  }
  assert.deepEqual([evening[7], evening[9], evening[10], evening[20]], [[70, 'ok'], [90, 'warn'], [100, 'block'], [200, 'block']]);
});

test('usage of an earlier month is still deleted when it is older than the retention', () => {
  const { db, spend, kept } = setup({ retention_days: 7 });
  spend(Date.UTC(2026, 8, 30, 23, 59), 1);
  spend(Date.UTC(2026, 9, 1), 1);
  assert.equal(runRetention({ db }, Date.UTC(2026, 9, 20)).requests, 1);
  assert.deepEqual(kept(), ['2026-10-01T00:00:00.000Z']);
});

test('early in a month the retention decides, not the month', () => {
  const { db, spend, kept } = setup({ retention_days: 7 });
  spend(Date.UTC(2026, 8, 20), 1);
  spend(Date.UTC(2026, 8, 28), 1);
  runRetention({ db }, Date.UTC(2026, 9, 3));
  assert.deepEqual(kept(), ['2026-09-28T00:00:00.000Z']);
});

test('the month starts at midnight in the timezone of the organization', () => {
  const { db, spend, kept } = setup({ retention_days: 7, timezone: 'Asia/Tokyo' }); // October starts at 15:00 UTC on September 30
  spend(Date.UTC(2026, 8, 30, 14, 59), 1);
  spend(Date.UTC(2026, 8, 30, 15), 1);
  runRetention({ db }, Date.UTC(2026, 9, 20));
  assert.deepEqual(kept(), ['2026-09-30T15:00:00.000Z']);
});

test('the default of 90 days, and sessions and activity, work as before', () => {
  const now = Date.UTC(2026, 9, 20);
  const { db, userId, spend, kept } = setup({});
  spend(now - 91 * DAY, 1);
  spend(now - 89 * DAY, 1);
  runRetention({ db }, now);
  assert.deepEqual(kept(), [new Date(now - 89 * DAY).toISOString()]);

  db.updateSettings({ retention_days: 7 });
  for (const age of [8, 6]) {
    db.run('INSERT INTO sessions(id, user_id, first_at, last_at) VALUES (?,?,?,?)', `s${age}`, userId, now - age * DAY, now - age * DAY);
    db.run("INSERT INTO activity(ts, type, user_id, message) VALUES (?, 'x', ?, 'x')", now - age * DAY, userId);
  }
  const r = runRetention({ db }, now);
  assert.deepEqual([r.sessions, r.activity], [1, 1]);
});
