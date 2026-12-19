// Puts the diary, the profile and the expenditure formula together.

import { collectSeries } from './diary.js';
import { buildDays, expenditureSeries, startingEstimate, addDays, localToday } from './expenditure.js';

// months: all month files. profile: settings document (may be null).
// Returns { series, start, calories, weights } or { error }.
export function computeExpenditure(months, profile, today = localToday()) {
  const { calories, weights, first } = collectSeries(months);
  if (!first) return { error: 'Log some food and a weigh-in to start the estimate.' };

  let start = profile?.expenditure_start || null;
  if (!start?.date || !start?.kcal) {
    // No MacroFactor starting point: use a formula from the first weigh-in.
    const firstWeighIn = Object.keys(weights).sort()[0];
    if (!firstWeighIn) return { error: 'Add a weigh-in to start the estimate.' };
    const kcal = startingEstimate(profile?.profile || {}, weights[firstWeighIn], firstWeighIn);
    if (!kcal) return { error: 'Fill in your profile (sex, birthday, height, activity) in Settings to start the estimate.' };
    start = { date: firstWeighIn, kcal, source: 'formula' };
  }

  const from = first < start.date ? first : addDays(start.date, -8);
  const to = today > start.date ? today : start.date;
  const days = buildDays(calories, weights, from, to);
  const series = expenditureSeries(days, start.date, start.kcal);
  return { series, start, calories, weights, days };
}

// Recent days that have food logged but look far too low to be a full day.
export function suspiciousDays(result, { lookback = 21, ratio = 0.55, today = localToday() } = {}) {
  if (!result?.series?.length) return [];
  const exp = Object.fromEntries(result.series.map(r => [r.date, r.expenditure]));
  const out = [];
  for (let i = 1; i <= lookback; i++) {
    const d = addDays(today, -i);
    const c = result.calories[d];
    if (c === undefined || !exp[d]) continue;
    if (c < exp[d] * ratio) out.push({ date: d, calories: c, expenditure: exp[d] });
  }
  return out;
}

// Average of logged days in the last n days (skipping unlogged days).
export function recentAverage(map, n, today = localToday()) {
  const vals = [];
  for (let i = 1; i <= n; i++) {
    const v = map[addDays(today, -i)];
    if (v !== undefined && v !== null) vals.push(v);
  }
  return vals.length ? { avg: vals.reduce((a, b) => a + b, 0) / vals.length, days: vals.length } : null;
}
