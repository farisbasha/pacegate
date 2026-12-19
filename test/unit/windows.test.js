import { test } from 'node:test';
import assert from 'node:assert/strict';
import { windowRange, dayKey, isValidTimeZone, zonedToUtc, fmtReset } from '../../src/shared/windows.js';

const iso = (d) => d.toISOString();

test('UTC day/week/month', () => {
  const now = new Date('2026-12-12T10:00:00Z'); // Saturday
  assert.equal(iso(windowRange('day', now, 'UTC').start), '2026-12-12T00:00:00.000Z');
  assert.equal(iso(windowRange('day', now, 'UTC').end), '2026-12-13T00:00:00.000Z');
  assert.equal(iso(windowRange('week', now, 'UTC').start), '2026-12-07T00:00:00.000Z'); // Monday
  assert.equal(iso(windowRange('week', now, 'UTC').end), '2026-12-14T00:00:00.000Z');
  assert.equal(iso(windowRange('month', now, 'UTC').start), '2026-12-01T00:00:00.000Z');
  assert.equal(iso(windowRange('month', now, 'UTC').end), '2027-01-01T00:00:00.000Z');
});

test('v1 audit bug: New York day window at a month boundary', () => {
  const r = windowRange('day', new Date('2026-12-01T12:00:00Z'), 'America/New_York');
  assert.equal(iso(r.start), '2026-12-01T05:00:00.000Z');
  assert.equal(iso(r.end), '2026-12-02T05:00:00.000Z');
});

test('local midnight already passed in a +05:30 zone', () => {
  const r = windowRange('day', new Date('2026-12-12T20:00:00Z'), 'Asia/Kolkata'); // 01:30 local on the 13th
  assert.equal(iso(r.start), '2026-12-12T18:30:00.000Z');
  assert.equal(dayKey(new Date('2026-12-12T20:00:00Z'), 'Asia/Kolkata'), '2026-12-13');
});

test('DST spring-forward day is 23 hours (America/New_York)', () => {
  const r = windowRange('day', new Date('2026-03-08T15:00:00Z'), 'America/New_York');
  assert.equal(iso(r.start), '2026-03-08T05:00:00.000Z');
  assert.equal(iso(r.end), '2026-03-09T04:00:00.000Z');
});

test('DST fall-back day is 25 hours (Europe/Berlin)', () => {
  const r = windowRange('day', new Date('2026-10-25T12:00:00Z'), 'Europe/Berlin');
  assert.equal(iso(r.start), '2026-10-24T22:00:00.000Z');
  assert.equal(iso(r.end), '2026-10-25T23:00:00.000Z');
});

test('week crossing a year and month boundary', () => {
  const r = windowRange('week', new Date('2027-01-01T12:00:00Z'), 'Europe/Berlin'); // Friday
  assert.equal(iso(r.start), '2026-12-27T23:00:00.000Z'); // Mon 28 Dec 00:00 CET
  assert.equal(iso(r.end), '2027-01-03T23:00:00.000Z');
});

test('Sunday belongs to the week that started Monday', () => {
  const r = windowRange('week', new Date('2026-12-13T12:00:00Z'), 'UTC');
  assert.equal(iso(r.start), '2026-12-07T00:00:00.000Z');
});

test('month in a negative-offset zone', () => {
  const r = windowRange('month', new Date('2026-03-01T03:00:00Z'), 'America/Los_Angeles'); // still Feb 28 local
  assert.equal(iso(r.start), '2026-02-01T08:00:00.000Z');
  assert.equal(iso(r.end), '2026-03-01T08:00:00.000Z');
});

test('timezone validation', () => {
  assert.ok(isValidTimeZone('Europe/Berlin'));
  assert.ok(isValidTimeZone('UTC'));
  assert.ok(!isValidTimeZone('Mars/Base'));
  assert.ok(!isValidTimeZone(''));
  assert.ok(!isValidTimeZone(42));
});

test('zonedToUtc round trip', () => {
  assert.equal(iso(zonedToUtc(2026, 7, 1, 9, 30, 0, 'Asia/Tokyo')), '2026-07-01T00:30:00.000Z');
  assert.throws(() => windowRange('year', new Date(), 'UTC'));
});

test('fmtReset formats in target timezone and falls back on invalid input', () => {
  const ts = '2026-12-12T23:00:00.000Z';
  assert.equal(fmtReset(ts, 'Europe/Berlin'), 'Sun, Dec 13, 00:00 (Europe/Berlin)');
  assert.equal(fmtReset(ts, 'America/New_York'), 'Sat, Dec 12, 18:00 (America/New_York)');
  assert.equal(fmtReset('not-a-date', 'UTC'), 'not-a-date');
});
