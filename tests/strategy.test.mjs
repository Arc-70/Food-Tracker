import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeGoal, goalDelta, averageBudget, projectedEnd, goalProgress, fatFloor, splitMacros, weekCalories,
  buildProgram, checkinProposal, nextCheckin, targetsFor, weekdayIndex, displayTrend, proteinPerKg, rateBand,
} from '../js/strategy.js';

// The user's MacroFactor program (screenshots): expenditure 1669, losing
// 0.52% of body weight a week from 59.09 kg (5 Jul 2026), Balanced,
// Moderate protein, 161 cm -> 1329 kcal, 118 P, 44 F, 114 C every day.
const GOAL = { type: 'lose', weight_kg: 56, rate_pct: -0.52, start_date: '2026-07-05', start_weight_kg: 59.09 };
const PREFS = { diet: 'balanced', floor: 'standard', training: 'both', protein: 'moderate', distribution: 'even' };

test('goal: 0.52% of 59.09 kg is the -0.31 kg/week MacroFactor shows', () => {
  assert.equal(Math.round(GOAL.rate_pct / 100 * GOAL.start_weight_kg * 100) / 100, -0.31);
});

test('legacy goal with kg rate gets a type and % rate', () => {
  const g = normalizeGoal({ weight_kg: 56, rate_kg_week: -0.31, start_weight_kg: 59.09 });
  assert.equal(g.type, 'lose');
  assert.ok(Math.abs(g.rate_pct + 0.5246) < 0.001);
  assert.equal(normalizeGoal({ weight_kg: 60, rate_kg_week: 0 }).type, 'maintain');
  assert.equal(normalizeGoal({}), null);
});

test('calorie budget reproduces 1329 kcal within a few kcal', () => {
  const avg = averageBudget(1669, GOAL, 59.09);
  assert.ok(Math.abs(avg - 1329) <= 3, `got ${avg}`);
});

test('balanced macros at 1329 kcal match MacroFactor exactly', () => {
  const protein = proteinPerKg(PREFS) * 59.09;
  assert.deepEqual(splitMacros(1329, protein, 'balanced', { fatMin: fatFloor(161) }), { energy_kcal: 1329, protein_g: 118, fat_g: 44, carbs_g: 114 });
});

test('whole coached program: 7 equal days near 1329 / 118 / 44 / 114', () => {
  const p = buildProgram('coached', PREFS, { expenditure: 1669, goal: GOAL, trend: 59.09, heightCm: 161 });
  assert.equal(p.days.length, 7);
  for (const d of p.days) {
    assert.ok(Math.abs(d.energy_kcal - 1329) <= 3);
    assert.equal(d.protein_g, 118);
    assert.equal(d.fat_g, 44);
    assert.ok(Math.abs(d.carbs_g - 114) <= 1);
  }
  assert.equal(p.floor_applied, false);
  assert.equal(p.protein_gkg, 2);
});

test('fat minimum from height', () => {
  assert.equal(fatFloor(161), 35.5);
  assert.equal(fatFloor(140), 30);
  assert.equal(fatFloor(null), 30);
  // Low calories: fat stays at its minimum, carbs give way.
  const m = splitMacros(900, 120, 'balanced', { fatMin: 35.5 });
  assert.equal(m.fat_g, 36);
  assert.equal(m.carbs_g, Math.round((900 - 480 - 9 * 35.5) / 4));
});

test('diet types', () => {
  const lc = splitMacros(2000, 120, 'low_carb');
  assert.equal(lc.carbs_g, 150); // 30% of 2000 kcal
  assert.equal(splitMacros(4000, 150, 'low_carb').carbs_g, 200); // capped at 200 g
  const keto = splitMacros(2000, 120, 'keto');
  assert.equal(keto.carbs_g, 25);
  assert.equal(keto.fat_g, Math.round((2000 - 480 - 100) / 9));
  const lf = splitMacros(2000, 120, 'low_fat', { fatMin: 35.5 });
  assert.equal(lf.fat_g, 44); // 20% of 2000 kcal
  assert.ok(lf.carbs_g > splitMacros(2000, 120, 'balanced').carbs_g);
  const collab = splitMacros(2000, 120, { carbShare: 0.25 });
  assert.equal(collab.carbs_g, Math.round(1520 * 0.25 / 4));
});

test('protein by level and training', () => {
  assert.equal(proteinPerKg({ protein: 'moderate', training: 'lifting' }), 2);
  assert.ok(proteinPerKg({ protein: 'moderate', training: 'none' }) < proteinPerKg({ protein: 'moderate', training: 'cardio' }));
  assert.ok(proteinPerKg({ protein: 'low', training: 'both' }) < proteinPerKg({ protein: 'extra_high', training: 'both' }));
});

test('calorie floor and shifting keep the weekly total', () => {
  assert.deepEqual(weekCalories(1000, { floor: 1200 }), Array(7).fill(1200));
  const w = weekCalories(2000, { highDays: [4, 5], shift: 0.1 });
  assert.equal(w.reduce((a, b) => a + b, 0), 14000);
  assert.equal(w[4], 2200);
  assert.ok(w[0] < 2000);
  // Shifting never pushes the other days under the floor.
  const f = weekCalories(1250, { highDays: [0, 1, 2, 3, 4, 5], shift: 0.1, floor: 1200 });
  assert.ok(Math.min(...f) >= 1199);
  assert.equal(f.reduce((a, b) => a + b, 0), 8750);
});

test('maintenance: true maintenance near goal, small nudge outside 0.7 kg', () => {
  const m = { type: 'maintain', weight_kg: 75 };
  assert.equal(goalDelta(m, 75.5), 0);
  const above = goalDelta(m, 76);
  assert.ok(Math.abs(above + 0.0015 * 76 * 1100) < 1e-9); // MacroFactor's example: ~-125 kcal at 75 kg
  assert.ok(goalDelta(m, 74) > 0);
});

test('goal reached: no further deficit', () => {
  assert.equal(goalDelta(GOAL, 55.9), 0);
});

test('projected end date slows as % of a falling weight', () => {
  const end = projectedEnd(GOAL, 58.44, '2026-12-20');
  // ln(56/58.44)/ln(0.9948) ≈ 8.2 weeks
  assert.equal(end, '2027-02-15');
  assert.equal(projectedEnd({ ...GOAL, weight_kg: 60 }, 58.44, '2026-12-20'), null);
  assert.equal(projectedEnd({ type: 'maintain', weight_kg: 58 }, 58, '2026-12-20'), null);
});

test('goal progress from the start weight', () => {
  assert.ok(Math.abs(goalProgress(GOAL, 58.44) - 0.65 / 3.09) < 1e-9);
});

test('check-in moves only halfway on expenditure, fully on goal', () => {
  const p = { ...buildProgram('coached', PREFS, { expenditure: 1669, goal: GOAL, trend: 58.44, heightCm: 161 }) };
  const next = checkinProposal(p, { expenditure: 1569, goal: GOAL, trend: 58.44, heightCm: 161 });
  assert.equal(next.expenditure_basis, 1619);
  assert.ok(Math.abs(next.avg_kcal - (p.avg_kcal - 50)) <= 1);
  // Changing the goal rate counts in full.
  const slower = checkinProposal(p, { expenditure: 1669, goal: { ...GOAL, rate_pct: -0.25 }, trend: 58.44, heightCm: 161 });
  assert.ok(slower.avg_kcal > p.avg_kcal + 150);
  assert.equal(checkinProposal({ style: 'manual', days: [] }, {}), null);
});

test('collaborative: user protein and ratio, no floor', () => {
  const p = buildProgram('collaborative', { protein_g: 130, carbShare: 0.5, highDays: [5], shift: 0.3 }, { expenditure: 1300, goal: GOAL, trend: 58.44 });
  assert.equal(p.days[0].protein_g, 130);
  assert.ok(p.days[0].energy_kcal < 1200); // no floor
  assert.ok(p.days[5].energy_kcal > p.days[0].energy_kcal);
});

test('check-in schedule', () => {
  assert.equal(weekdayIndex('2026-12-20'), 6); // Sunday
  const prog = { style: 'coached', created: '2026-12-20' };
  assert.deepEqual(nextCheckin({ day: 6 }, prog, '2026-12-20'), { next: '2026-12-27', daysLeft: 7, due: false });
  assert.deepEqual(nextCheckin({ day: 0 }, prog, '2026-12-21'), { next: '2026-12-21', daysLeft: 0, due: true });
  assert.equal(nextCheckin({ day: 0, last_date: '2026-12-21' }, prog, '2026-12-23').next, '2026-12-28');
  assert.equal(nextCheckin({ day: 0 }, prog, '2026-12-30').due, true); // missed check-ins stay due
  assert.equal(nextCheckin({}, { style: 'manual' }, '2026-12-20'), null);
});

test('targets per weekday, with earlier programs for earlier dates', () => {
  const mk = k => Array.from({ length: 7 }, (_, i) => ({ energy_kcal: k + i, protein_g: 100, fat_g: 40, carbs_g: 100 }));
  const doc = {
    goals: { fiber_g: 15, energy_kcal: 999 },
    program: { from: '2026-12-20', days: mk(2000) },
    program_history: [{ from: '2026-07-05', days: mk(1500) }],
  };
  assert.equal(targetsFor(doc, '2026-12-21').energy_kcal, 2000); // Monday
  assert.equal(targetsFor(doc, '2026-12-20').energy_kcal, 2006); // Sunday
  assert.equal(targetsFor(doc, '2026-12-19').energy_kcal, 1505); // Saturday, older program
  assert.equal(targetsFor(doc, '2026-12-19').fiber_g, 15);
  assert.equal(targetsFor(doc, '2026-01-01').energy_kcal, 999);
});

test('display trend continues from MacroFactor\'s trend', () => {
  const mf = { '2026-12-18': 58.44, '2026-12-19': 58.44 };
  assert.equal(displayTrend(mf, { '2026-12-19': 59 }, '2026-12-19'), 58.44);
  assert.ok(Math.abs(displayTrend(mf, { '2026-12-19': 59, '2026-12-20': 59 }, '2026-12-20') - (58.44 + 0.21 * 0.56)) < 1e-9);
  assert.equal(displayTrend(null, { '2026-12-01': 60 }, '2026-12-20'), 60);
  assert.equal(displayTrend(null, {}, '2026-12-20'), null);
});

test('rate bands', () => {
  assert.equal(rateBand('lose', -0.52).label, 'Standard (recommended)');
  assert.equal(rateBand('lose', -1.3).ok, false);
});
