import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDays, expenditureSeries, trendWeights, addDays, startingEstimate } from '../js/expenditure.js';

// The test case from the spec (section 7).
const ROWS = `2026-01-01 1850 79.7
2026-01-02 1987 80.0
2026-01-03 2124 -
2026-01-04 1961 80.0
2026-01-05 2098 79.7
2026-01-06 - -
2026-01-07 2072 79.7
2026-01-08 1909 79.4
2026-01-09 2046 -
2026-01-10 1883 79.3
2026-01-11 2020 79.7
2026-01-12 - -
2026-01-13 1994 79.7
2026-01-14 2131 79.3
2026-01-15 1968 -
2026-01-16 2105 79.3
2026-01-17 1942 79.0
2026-01-18 - -
2026-01-19 1916 79.0
2026-01-20 2053 79.3
2026-01-21 1890 -
2026-01-22 2027 78.7
2026-01-23 1864 79.0
2026-01-24 - -
2026-01-25 2138 79.0
2026-01-26 1975 78.7
2026-01-27 2112 -
2026-01-28 1949 78.7
2026-01-29 2086 78.3
2026-01-30 - -
2026-01-31 2060 78.3
2026-02-01 1897 78.7
2026-02-02 2034 -
2026-02-03 1871 78.6
2026-02-04 2008 78.3`;

function specDays() {
  const cal = {}, wt = {};
  for (const line of ROWS.split('\n')) {
    const [d, c, w] = line.split(' ');
    if (c !== '-') cal[d] = Number(c);
    if (w !== '-') wt[d] = Number(w);
  }
  return buildDays(cal, wt, '2026-01-01', '2026-02-04');
}

test('spec test case gives the expected expenditure', () => {
  const series = expenditureSeries(specDays(), '2026-01-15', 2400);
  const byDate = Object.fromEntries(series.map(r => [r.date, r.expenditure]));
  const expected = {
    '2026-01-15': 2400.00, '2026-01-17': 2400.00, '2026-01-18': 2396.83, '2026-01-21': 2388.62,
    '2026-01-25': 2376.40, '2026-01-31': 2362.13, '2026-02-04': 2354.72,
  };
  for (const [d, e] of Object.entries(expected)) {
    assert.ok(Math.abs(byDate[d] - e) < 0.005, `${d}: expected ${e}, got ${byDate[d].toFixed(4)}`);
  }
});

test('gate: fewer than 3 logged days in the previous 7 keeps yesterday\'s value exactly', () => {
  const days = specDays();
  // Remove food logs from 2026-01-21 to 2026-01-27 (a logging break).
  for (const d of days) if (d.date >= '2026-01-21' && d.date <= '2026-01-27') d.calories = null;
  const series = expenditureSeries(days, '2026-01-15', 2400);
  const byDate = Object.fromEntries(series.map(r => [r.date, r]));
  // From 01-25 the window 01-18..01-24 has only 01-19 and 01-20 logged.
  for (let d = '2026-01-25'; d <= '2026-01-28'; d = addDays(d, 1)) {
    assert.equal(byDate[d].updated, false, `${d} should hold`);
    assert.equal(byDate[d].expenditure, byDate[addDays(d, -1)].expenditure, `${d} should equal the day before`);
  }
});

test('trend weight only uses past weigh-ins', () => {
  const t = trendWeights([{ weight_kg: null }, { weight_kg: 80 }, { weight_kg: null }, { weight_kg: 79 }]);
  assert.deepEqual(t.slice(0, 3), [null, 80, 80]);
  assert.ok(Math.abs(t[3] - (80 + 0.21 * (79 - 80))) < 1e-9);
});

test('days must be consecutive', () => {
  assert.throws(() => expenditureSeries([{ date: '2026-01-01' }, { date: '2026-01-03' }], '2026-01-01', 2000));
});

test('starting estimate uses Mifflin-St Jeor or Cunningham', () => {
  const m = startingEstimate({ sex: 'male', birthday: '2000-01-01', height_cm: 170, activity: 'sedentary' }, 70, '2026-01-01');
  assert.ok(Math.abs(m - (10 * 70 + 6.25 * 170 - 5 * 26 + 5) * 1.2) < 1e-9);
  const c = startingEstimate({ body_fat_pct: 20, activity: 'moderate' }, 80, '2026-01-01');
  assert.ok(Math.abs(c - (500 + 22 * 64) * 1.55) < 1e-9);
});
