import { test } from 'node:test';
import assert from 'node:assert/strict';
import { importMacroFactor, toIsoDate } from '../js/mfimport.js';
import { mergeMonth } from '../js/diary.js';

// A tiny made-up export in the same shape as MacroFactor's.
const serial = iso => Date.parse(`${iso}T00:00:00Z`) / 86400000 + 25569;
const sheets = {
  'Calories & Macros': [
    ['Date', 'Calories (kcal)', 'Fat (g)', 'Carbs (g)', 'Protein (g)'],
    [serial('2026-05-30'), 1800, 60, 200, 120],
    [serial('2026-06-01'), 1650, 50, 180, 130],
  ],
  Micronutrients: [
    ['Date', 'Fiber (g)', 'Sodium (mg)', 'Sugars (g)'],
    [serial('2026-05-30'), 20.5, 2300, 40],
  ],
  'Scale Weight': [['Date', 'Weight (kg)', 'Fat Percent'], [serial('2026-05-30'), 66.2], [serial('2026-05-31'), 66.0]],
  'Weight Trend': [['Date', 'Trend Weight (kg)'], [serial('2026-05-31'), 66.1]],
  Expenditure: [['Date', 'Expenditure'], [serial('2026-05-31'), 2131], [serial('2026-06-01'), 2128]],
  'User Profile': [
    ['Name', 'Email', 'Sex', 'Birthday', 'Height (cm)', 'Basic Activity Level'],
    ['Someone', 'someone@example.com', 'Male', '2000-01-01', 170, 'Moderately Active'],
  ],
  'Micronutrient Goals': [['Date', 'Fiber Goal Type', 'Fiber Target'], [serial('2025-12-05'), 'custom', 15]],
};

test('Excel day numbers become dates', () => {
  assert.equal(toIsoDate(45736), '2025-03-20');
  assert.equal(toIsoDate('2026-01-02T00:00:00'), '2026-01-02');
});

test('daily totals, weigh-ins, expenditure and profile are imported', () => {
  const r = importMacroFactor(sheets);
  assert.equal(r.summary.foodDays, 2);
  assert.equal(r.summary.weighIns, 2);
  assert.deepEqual(r.months.map(m => m.month), ['2026-05', '2026-06']);
  const day = r.months[0].days['2026-05-30'];
  const e = day.entries['mf-2026-05-30'];
  assert.equal(e.nutrients.energy_kcal, 1800);
  assert.equal(e.nutrients.fiber_g, 20.5);
  assert.equal(e.nutrients.sodium_mg, 2300);
  assert.equal(day.weight.kg, 66.2);
  assert.deepEqual(r.expenditureStart, { date: '2026-05-31', kcal: 2131, source: 'macrofactor' });
  assert.deepEqual(r.goals, { fiber_g: 15 });
});

test('name and email are not imported', () => {
  const r = importMacroFactor(sheets);
  const text = JSON.stringify(r);
  assert.ok(!text.includes('Someone'));
  assert.ok(!text.includes('example.com'));
  assert.deepEqual(r.profile, { sex: 'male', birthday: '2000-01-01', height_cm: 170, activity: 'moderate' });
});

test('importing twice changes nothing, and entries logged in the app win', () => {
  const a = importMacroFactor(sheets).months[0];
  const b = importMacroFactor(sheets).months[0];
  assert.deepEqual(mergeMonth(a, b), a);
  const app = { schema: 1, month: '2026-05', days: { '2026-05-30': { entries: {}, weight: { kg: 66.9, updated_at: '2026-05-30T07:00:00Z' }, partial: null } } };
  assert.equal(mergeMonth(a, app).days['2026-05-30'].weight.kg, 66.9);
});

test('a file that isn\'t a MacroFactor export is refused', () => {
  assert.throws(() => importMacroFactor({ Sheet1: [['a']] }), /MacroFactor/);
});
