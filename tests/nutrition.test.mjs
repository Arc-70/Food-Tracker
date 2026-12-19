// Run with: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  printedRange, panelPer100, ingredientShares, ingredientEstimate, ingredientBounds,
  mergeFinal, runChecks, analyse, classifyIngredient,
} from '../js/nutrition.js';
import { normaliseReading, pickDefaultModel } from '../js/gemini.js';
import { libraryCsv } from '../js/store.js';

const fixture = name => normaliseReading(JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url))));
const near = (a, b, tol = 0.01) => assert.ok(Math.abs(a - b) <= tol, `${a} is not within ${tol} of ${b}`);

test('printed values become ranges using label rounding rules', () => {
  assert.deepEqual(printedRange('energy_kcal', 10), [7.5, 12.5]);
  assert.deepEqual(printedRange('energy_kcal', 120), [115, 125]);
  assert.deepEqual(printedRange('protein_g', 0), [0, 0.5]);
  assert.deepEqual(printedRange('protein_g', 3), [2.5, 3.5]);
  assert.deepEqual(printedRange('fat_g', 2.5), [2.25, 2.75]);
  assert.deepEqual(printedRange('sodium_mg', 310), [305, 315]);
  assert.deepEqual(printedRange('protein_g', 1, true), [0, 1]);
  // A label printing decimals is taken as that precise.
  const r = printedRange('protein_g', 1.2);
  near(r[0], 1.15); near(r[1], 1.25);
});

test('Gemini answers are cleaned up', () => {
  const p = fixture('paprika');
  assert.equal(p.ingredients[0].percent, 48.23); // "48.23%" string
  assert.equal(p.ingredients[4].percent, null);
  assert.equal(p.label_panel.basis, 'serving');
  const kj = normaliseReading({ nutrition_panel: { basis: '100g', values: { energy_kj: 1674, salt_g: 1.5 } } });
  near(kj.label_panel.values.energy_kcal, 400.1, 0.1);
  assert.equal(kj.label_panel.values.sodium_mg, 590);
});

test('paprika: table is scaled from a 4 g serving to 100 g', () => {
  const p = fixture('paprika');
  const t = panelPer100(p.label_panel);
  assert.equal(t.values.energy_kcal, 250);
  assert.deepEqual(t.ranges.energy_kcal, [187.5, 312.5]);
  assert.equal(t.values.sodium_mg, 7750);
  assert.equal(t.values.carbs_g, 75);
});

test('paprika: fiber is missing and flagged, not treated as zero', () => {
  const p = fixture('paprika');
  const a = analyse({ panel: p.label_panel, ingredients: p.ingredients });
  // Fiber is not on the table, so it comes from the ingredient estimate.
  assert.equal(a.sources.fiber_g, 'ingredients');
  // Without ingredients it would be missing.
  const noIng = analyse({ panel: p.label_panel, ingredients: [] });
  assert.equal(noIng.values.fiber_g, null);
  const checks = runChecks({ ...noIng, ingredients: [] });
  assert.ok(checks.some(c => c.level === 'warn' && /fiber/.test(c.title)));
});

test('paprika: calories match macros within rounding, protein disagreement is noted', () => {
  const p = fixture('paprika');
  const a = analyse({ panel: p.label_panel, ingredients: p.ingredients });
  const checks = runChecks({ ...a, ingredients: p.ingredients });
  assert.ok(checks.some(c => c.level === 'ok' && /Calories match/.test(c.title)));
  assert.ok(checks.some(c => c.level === 'info' && /Protein/.test(c.title)), 'soy protein 21% vs label 0 g should be noted');
  assert.ok(!checks.some(c => /Sodium looks too low/.test(c.title)));
});

test('hot pot sauce: no table, values come from ingredient percentages', () => {
  const h = fixture('hotpot');
  const shares = ingredientShares(h.ingredients);
  near(shares.knownPct, 97.95);
  // The two ingredients without a percentage can't exceed sugar's 0.41%.
  near(shares.rows[5].share, 0.41);
  near(shares.rows[6].share, 0.41);
  near(shares.unaccountedPct, 1.23);

  const est = ingredientEstimate(h.ingredients);
  // 59.57% sesame paste at 595 + 22.34% oil at 884 + ...
  near(est.per100.energy_kcal, 0.5957 * 595 + 0.2234 * 884 + 0.1489 * 53 + 0.0041 * 387 + 0.0041 * 900, 0.01);
  assert.ok(est.per100.fat_g > 50);

  const a = analyse({ panel: null, ingredients: h.ingredients });
  assert.equal(a.sources.energy_kcal, 'ingredients');
  const checks = runChecks({ ...a, ingredients: h.ingredients });
  assert.ok(checks.some(c => /from the ingredient list/.test(c.title)));
  assert.ok(checks.some(c => c.level === 'ok' && /Calories match/.test(c.title)));
});

test('lower limits from salt, MSG, sugar and oil', () => {
  assert.equal(classifyIngredient({ name: 'Iodized salt' }), 'salt');
  assert.equal(classifyIngredient({ name_original: 'น้ำมันหอย', name: 'Oyster sauce' }), null);
  assert.equal(classifyIngredient({ name_original: 'น้ำมันถั่วเหลือง', name: 'Soybean oil' }), 'oil');
  assert.equal(classifyIngredient({ name: 'Glucose syrup' }), null);
  const b = ingredientBounds([
    { name: 'Salt', percent: 6 },
    { name: 'Monosodium glutamate', percent: 2 },
    { name: 'Sugar', percent: 10 },
    { name: 'Palm oil', percent: 5 },
  ]);
  near(b.sodium_mg.min, 6 * 393.4 + 2 * 122.9);
  assert.equal(b.sugar_g.min, 10);
  near(b.fat_g.min, 4.95);
});

test('a label with too little sodium for its salt content is flagged', () => {
  const panel = { basis: '100g', values: { energy_kcal: 100, protein_g: 5, fat_g: 2, carbs_g: 15, fiber_g: 1, sodium_mg: 500 }, less_than: [] };
  const ingredients = [{ name: 'Salt', percent: 5, per100g: {} }];
  const a = analyse({ panel, ingredients });
  const checks = runChecks({ ...a, ingredients });
  assert.ok(checks.some(c => c.level === 'warn' && /Sodium looks too low/.test(c.title)));
});

test('calories far from the macros are flagged', () => {
  const panel = { basis: '100g', values: { energy_kcal: 900, protein_g: 5, fat_g: 2, carbs_g: 15, fiber_g: 1, sodium_mg: 5 }, less_than: [] };
  const a = analyse({ panel, ingredients: [] });
  const checks = runChecks({ ...a, ingredients: [] });
  assert.ok(checks.some(c => c.level === 'warn' && /don't match/.test(c.title)));
});

test('manual values win over label values in the merge order used by the app', () => {
  const merged = mergeFinal({ values: { energy_kcal: 100 }, ranges: { energy_kcal: [95, 105] } }, null);
  assert.equal(merged.sources.energy_kcal, 'label');
});

test('default model prefers the newest stable flash model', () => {
  const ids = ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-3.0-flash', 'gemini-3.5-flash-preview-09', 'gemini-2.5-pro'];
  assert.equal(pickDefaultModel(ids.map(id => ({ id }))), 'gemini-3.0-flash');
  assert.equal(pickDefaultModel([]), 'gemini-2.5-flash');
});

test('CSV escapes commas and quotes', () => {
  const csv = libraryCsv([{ id: 'x', name: 'Sauce, "hot"', per100g: { energy_kcal: 10 }, servings: [{ label: '1 tbsp', grams: 15 }] }]);
  assert.match(csv, /"Sauce, ""hot"""/);
  assert.match(csv, /1 tbsp = 15 g/);
});
