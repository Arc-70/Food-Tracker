import { test } from 'node:test';
import assert from 'node:assert/strict';
import { offPer100g, offResult, offToDraft } from '../js/off.js';

// Shapes copied from real Open Food Facts answers (Mama Tom Yum cup, Coca-Cola).
const mama = {
  code: '8850987128400', product_name: 'Tom Yum Flavour Mama Brand', product_name_en: 'Tom Yum Flavour Mama Brand',
  product_name_th: 'มาม่าคัพรสต้มยำกุ้ง', brands: ['xx:Mama', 'xx:mama'], serving_size: '60 g', serving_quantity: 60,
  nutriments: {
    'energy-kcal_100g': 450, 'energy-kj_100g': 1928.3, proteins_100g: 8.3333, fat_100g: 20, carbohydrates_100g: 60,
    fiber_100g: 3.3333, sodium_100g: 3, salt_100g: 7.5, sugars_100g: 8.3333, 'saturated-fat_100g': 10,
    calcium_100g: 0.0433333, iron_100g: 0.0012,
  },
};

test('minerals come in grams and become milligrams', () => {
  const p = offPer100g(mama.nutriments);
  assert.equal(p.energy_kcal, 450);
  assert.equal(p.sodium_mg, 3000);
  assert.equal(p.calcium_mg, 43.33);
  assert.equal(p.iron_mg, 1.2);
  assert.equal(p.fiber_g, 3.33);
});

test('missing values stay missing, never 0', () => {
  const p = offPer100g({ 'energy-kcal_100g': 44, sugars_100g: 10.9 });
  assert.equal(p.fiber_g, null);
  assert.equal(p.sodium_mg, null);
  assert.equal(p.protein_g, null);
});

test('energy from kJ and sodium from salt when that is all there is', () => {
  const p = offPer100g({ 'energy-kj_100g': 418.4, salt_100g: 1 });
  assert.equal(p.energy_kcal, 100);
  assert.equal(p.sodium_mg, 400);
});

test('product -> result: names, brand, servings', () => {
  const r = offResult({ ...mama, product_quantity: 60 });
  assert.equal(r.name, 'Tom Yum Flavour Mama Brand');
  assert.equal(r.name_original, 'มาม่าคัพรสต้มยำกุ้ง');
  assert.equal(r.brand, 'Mama');
  assert.deepEqual(r.servings, [{ label: 'serving', grams: 60 }]);
  assert.equal(r.liquid, false);
  const coke = offResult({ code: '5449000000996', product_name: 'Coca-Cola Original', brands: 'COCA-COLA SERVICES SA/NV', serving_size: '1 portion (330 ml)', serving_quantity: 330, product_quantity: 330, product_quantity_unit: 'ml', nutriments: { 'energy-kcal_100g': 44 } });
  assert.equal(coke.liquid, true);
  assert.deepEqual(coke.servings, [{ label: '1 portion', grams: 330 }]);
});

test('draft keeps the values as a per-100 g table and the barcode', () => {
  const d = offToDraft(offResult({ ...mama, product_quantity: 240 }));
  assert.equal(d.barcode, '8850987128400');
  assert.equal(d.label_panel.basis, '100g');
  assert.equal(d.label_panel.values.sodium_mg, 3000);
  assert.equal(d.net_weight_g, 240);
  assert.match(d.notes, /Open Food Facts/);
});
