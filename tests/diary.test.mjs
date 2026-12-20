import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mergeMonth, emptyMonth, dayCalories, dayTotals, collectSeries, weightWarning, scaleNutrients, liveEntries,
} from '../js/diary.js';

const entry = (id, kcal, updated, extra = {}) => ({
  id, name: id, nutrients: { energy_kcal: kcal, protein_g: 1 }, created_at: updated, updated_at: updated, deleted: false, ...extra,
});

function monthWith(day, dayData) {
  const m = emptyMonth('2026-12');
  m.days[day] = { entries: {}, weight: null, partial: null, ...dayData };
  return m;
}

test('entries logged on two devices are both kept', () => {
  const phone = monthWith('2026-12-19', { entries: { a: entry('a', 300, '2026-12-19T05:00:00Z') } });
  const pc = monthWith('2026-12-19', { entries: { b: entry('b', 200, '2026-12-19T05:01:00Z') } });
  const merged = mergeMonth(phone, pc);
  assert.deepEqual(Object.keys(merged.days['2026-12-19'].entries).sort(), ['a', 'b']);
  assert.equal(dayCalories(merged.days['2026-12-19']), 500);
});

test('the newer edit of the same entry wins, whichever side it is on', () => {
  const older = monthWith('2026-12-19', { entries: { a: entry('a', 300, '2026-12-19T05:00:00Z') } });
  const newer = monthWith('2026-12-19', { entries: { a: entry('a', 450, '2026-12-19T06:00:00Z') } });
  assert.equal(mergeMonth(older, newer).days['2026-12-19'].entries.a.nutrients.energy_kcal, 450);
  assert.equal(mergeMonth(newer, older).days['2026-12-19'].entries.a.nutrients.energy_kcal, 450);
});

test('a deletion wins over the older entry', () => {
  const kept = monthWith('2026-12-19', { entries: { a: entry('a', 300, '2026-12-19T05:00:00Z') } });
  const deleted = monthWith('2026-12-19', { entries: { a: entry('a', 300, '2026-12-19T07:00:00Z', { deleted: true }) } });
  const merged = mergeMonth(kept, deleted);
  assert.equal(liveEntries(merged.days['2026-12-19']).length, 0);
  assert.equal(dayCalories(merged.days['2026-12-19']), null);
});

test('weigh-ins and the partial marker: newer wins', () => {
  const a = monthWith('2026-12-19', { weight: { kg: 66.0, updated_at: '2026-12-19T01:00:00Z' } });
  const b = monthWith('2026-12-19', { weight: { kg: 66.4, updated_at: '2026-12-19T02:00:00Z' }, partial: { value: true, updated_at: '2026-12-19T03:00:00Z' } });
  const m = mergeMonth(a, b);
  assert.equal(m.days['2026-12-19'].weight.kg, 66.4);
  assert.equal(m.days['2026-12-19'].partial.value, true);
});

test('merging is the same in either order and repeatable', () => {
  const a = monthWith('2026-12-18', { entries: { x: entry('x', 100, '2026-12-18T01:00:00Z') } });
  const b = monthWith('2026-12-19', { entries: { y: entry('y', 200, '2026-12-19T01:00:00Z') } });
  const ab = mergeMonth(a, b);
  assert.deepEqual(ab, mergeMonth(b, a));
  assert.deepEqual(mergeMonth(ab, ab), ab);
});

test('partial and empty days are left out of the expenditure data', () => {
  const m = emptyMonth('2026-12');
  m.days['2026-12-01'] = { entries: { a: entry('a', 1800, 't') }, weight: { kg: 66, updated_at: 't' }, partial: null };
  m.days['2026-12-02'] = { entries: { b: entry('b', 600, 't') }, weight: null, partial: { value: true, updated_at: 't' } };
  m.days['2026-12-03'] = { entries: {}, weight: { kg: 65.8, updated_at: 't' }, partial: null };
  const s = collectSeries([m]);
  assert.deepEqual(s.calories, { '2026-12-01': 1800 });
  assert.deepEqual(s.weights, { '2026-12-01': 66, '2026-12-03': 65.8 });
  assert.equal(s.first, '2026-12-01');
  assert.equal(s.last, '2026-12-03');
});

test('day totals add up and note missing nutrients', () => {
  const day = { entries: { a: entry('a', 100, 't'), b: { ...entry('b', 50, 't'), nutrients: { energy_kcal: 50, protein_g: null } } } };
  const t = dayTotals(day);
  assert.equal(t.totals.energy_kcal, 150);
  assert.ok(t.missing.has('protein_g'));
});

test('scaling per-100 g values to an amount', () => {
  const n = scaleNutrients({ energy_kcal: 250, fiber_g: null, sodium_mg: 7750 }, 4);
  assert.equal(n.energy_kcal, 10);
  assert.equal(n.fiber_g, null);
  assert.equal(n.sodium_mg, 310);
});

test('weigh-in sanity check catches typos and big jumps', () => {
  assert.match(weightWarning(667, 66.5), /typo/);
  assert.match(weightWarning(70.5, 66.5), /above your trend/);
  assert.equal(weightWarning(66.9, 66.5), null);
});

test('a fasted day counts as 0 kcal; an empty day is skipped', async () => {
  const { dayCalories, mergeDay } = await import('../js/diary.js');
  assert.equal(dayCalories({ entries: {}, fasted: { value: true, updated_at: 't' } }), 0);
  assert.equal(dayCalories({ entries: {} }), null);
  assert.equal(mergeDay({ entries: {} }, { entries: {}, fasted: { value: true, updated_at: 'b' } }).fasted.value, true);
});
