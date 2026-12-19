// Plain arithmetic on nutrition data. Nothing in this file calls an AI:
// it turns a printed nutrition table into per-100 g values, adds up
// ingredient percentages, and runs consistency checks.

import { NUTRIENT_KEYS, NUTRIENT_BY_KEY, REQUIRED, INGREDIENT_NUTRIENTS } from './schema.js';

export function num(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : parseFloat(String(v).replace(',', '.').replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) ? n : null;
}

// ---------------------------------------------------------------------------
// Rounding on printed labels
//
// Thai and US labels round printed numbers in steps (e.g. calories to the
// nearest 5 or 10, grams to the nearest 1, and "0" for anything under 0.5 g).
// For a small serving those steps are large once scaled to 100 g, so each
// printed value is turned into the range the true value can lie in.
// ---------------------------------------------------------------------------

const FAT_KEYS = new Set(['fat_g', 'sat_fat_g', 'trans_fat_g']);
const GRAM_KEYS = new Set(['protein_g', 'carbs_g', 'fiber_g', 'sugar_g']);
const MG_KEYS = new Set(['sodium_mg', 'potassium_mg']);

function decimalsOf(v) {
  const s = String(v);
  const i = s.indexOf('.');
  return i === -1 ? 0 : s.length - i - 1;
}

// Half-width of the rounding step for a printed value, by the usual rules.
function ruleHalfStep(key, v) {
  if (key === 'energy_kcal') return v <= 50 ? 2.5 : 5;
  if (FAT_KEYS.has(key)) return v < 5 ? 0.25 : 0.5;
  if (GRAM_KEYS.has(key)) return 0.5;
  if (MG_KEYS.has(key)) return v <= 140 ? 2.5 : 5;
  if (key === 'cholesterol_mg') return 2.5;
  return Math.max(Math.abs(v) * 0.05, 0.05);
}

// Upper limit for a printed zero.
function zeroCeiling(key) {
  if (key === 'energy_kcal') return 5;
  if (FAT_KEYS.has(key) || GRAM_KEYS.has(key)) return 0.5;
  if (MG_KEYS.has(key)) return 5;
  if (key === 'cholesterol_mg') return 2;
  return 0.05;
}

export function printedRange(key, value, lessThan = false) {
  const v = num(value);
  if (v === null) return null;
  if (lessThan) return [0, v];
  if (v === 0) return [0, zeroCeiling(key)];
  let half = ruleHalfStep(key, v);
  // A value that isn't on the rule's step (e.g. 1.2 g where the step is 1 g)
  // shows the label rounds more finely than the rule, so it's more precise.
  const step = half * 2;
  const offStep = Math.abs(v / step - Math.round(v / step)) > 1e-6;
  const d = decimalsOf(v);
  if (offStep && d > 0) half = Math.min(half, Math.pow(10, -d) / 2);
  return [Math.max(0, v - half), v + half];
}

// ---------------------------------------------------------------------------
// Nutrition table -> per 100 g
// ---------------------------------------------------------------------------

export function panelFactor(panel) {
  if (!panel) return null;
  if (panel.basis === '100g') return 1;
  const g = num(panel.serving_g);
  return g && g > 0 ? 100 / g : null;
}

// Returns { values, ranges } per 100 g, or null if the table cannot be scaled.
export function panelPer100(panel) {
  const factor = panelFactor(panel);
  if (!factor) return null;
  const lessThan = new Set(panel.less_than || []);
  const values = {};
  const ranges = {};
  for (const key of NUTRIENT_KEYS) {
    const v = num(panel.values?.[key]);
    if (v === null) continue;
    const r = printedRange(key, v, lessThan.has(key));
    values[key] = lessThan.has(key) ? (v / 2) * factor : v * factor;
    ranges[key] = [r[0] * factor, r[1] * factor];
  }
  return { values, ranges, factor };
}

// ---------------------------------------------------------------------------
// Ingredient list -> per 100 g
// ---------------------------------------------------------------------------

// Works out how many grams of each ingredient are in 100 g of product.
// Printed percentages are used as-is. Ingredients without one share what is
// left, but never more than the ingredient listed before them (ingredients
// are listed from most to least by weight).
export function ingredientShares(ingredients) {
  const rows = (ingredients || []).map(i => ({ ...i, pct: num(i.percent) }));
  const knownPct = rows.reduce((s, r) => s + (r.pct ?? 0), 0);
  const scale = knownPct > 100 ? 100 / knownPct : 1;
  let remainder = Math.max(0, 100 - knownPct);
  const missing = rows.filter(r => r.pct === null);
  let lastKnown = Infinity;
  const perMissing = missing.length ? remainder / missing.length : 0;
  for (const r of rows) {
    if (r.pct !== null) {
      r.share = r.pct * scale;
      r.assumed = false;
      lastKnown = r.pct;
    } else {
      r.share = Math.min(perMissing, lastKnown);
      r.assumed = true;
    }
  }
  const assumedPct = rows.filter(r => r.assumed).reduce((s, r) => s + r.share, 0);
  const total = rows.reduce((s, r) => s + r.share, 0);
  return { rows, knownPct, assumedPct, unaccountedPct: Math.max(0, 100 - total) };
}

export function ingredientEstimate(ingredients) {
  const shares = ingredientShares(ingredients);
  if (!shares.rows.length || shares.knownPct === 0) return null;
  const per100 = {};
  const incomplete = [];
  for (const key of INGREDIENT_NUTRIENTS) {
    let sum = 0;
    let complete = true;
    for (const r of shares.rows) {
      if (r.share <= 0) continue;
      const c = num(r.per100g?.[key]);
      if (c === null) { complete = false; continue; }
      sum += (r.share / 100) * c;
    }
    per100[key] = sum;
    if (!complete) incomplete.push(key);
  }
  return { per100, incomplete, ...shares };
}

// ---------------------------------------------------------------------------
// Lower limits that follow from the ingredient list alone
//
// If a product is 6 % salt, it has at least 6 g salt per 100 g, which is
// about 2,360 mg sodium. These need no database and no AI.
// ---------------------------------------------------------------------------

const SODIUM_PER_G_SALT = 393.4; // mg sodium in 1 g sodium chloride
const SODIUM_PER_G_MSG = 122.9;  // mg sodium in 1 g monosodium glutamate monohydrate

export function classifyIngredient(ing) {
  const en = String(ing.name || '').toLowerCase();
  const th = String(ing.name_original || '');
  if (/monosodium glutamate|\bmsg\b/.test(en) || /ผงชูรส|โมโนโซเดียม/.test(th)) return 'msg';
  if (/\bsalt\b/.test(en) || /เกลือ/.test(th)) return 'salt';
  const syrup = /syrup|ไซรัป|น้ำเชื่อม/;
  if (!syrup.test(en) && !syrup.test(th) &&
      (/\b(sugar|sucrose|dextrose)\b/.test(en) || th.startsWith('น้ำตาล')) &&
      !/sugar[- ]free|sugar alcohol/.test(en)) return 'sugar';
  if ((/\boil\b/.test(en) && !/oyster/.test(en)) ||
      (th.startsWith('น้ำมัน') && !th.startsWith('น้ำมันหอย'))) return 'oil';
  return null;
}

export function ingredientBounds(ingredients) {
  const bounds = {};
  const add = (key, amount, name) => {
    if (!bounds[key]) bounds[key] = { min: 0, from: [] };
    bounds[key].min += amount;
    bounds[key].from.push(name);
  };
  for (const ing of ingredients || []) {
    const pct = num(ing.percent);
    if (pct === null) continue;
    const kind = classifyIngredient(ing);
    const label = `${ing.name || ing.name_original} ${pct}%`;
    if (kind === 'salt') add('sodium_mg', pct * SODIUM_PER_G_SALT, label);
    if (kind === 'msg') add('sodium_mg', pct * SODIUM_PER_G_MSG, label);
    if (kind === 'sugar') { add('sugar_g', pct, label); add('carbs_g', pct, label); }
    if (kind === 'oil') add('fat_g', pct * 0.99, label);
  }
  return bounds;
}

// ---------------------------------------------------------------------------
// Final values
// ---------------------------------------------------------------------------

// The nutrition table wins when it gives a value; otherwise the ingredient
// estimate is used. Manual edits are kept by the caller.
export function mergeFinal(panel100, ingEst) {
  const values = {};
  const sources = {};
  for (const key of NUTRIENT_KEYS) {
    const lv = panel100?.values?.[key];
    if (lv !== undefined && lv !== null) {
      values[key] = lv; sources[key] = 'label';
      continue;
    }
    const iv = ingEst?.per100?.[key];
    if (iv !== undefined && iv !== null && !ingEst.incomplete.includes(key)) {
      values[key] = iv; sources[key] = 'ingredients';
      continue;
    }
    values[key] = null; sources[key] = null;
  }
  return { values, sources };
}

export function roundForStorage(key, v) {
  if (v === null || v === undefined) return null;
  const places = key === 'energy_kcal' || key.endsWith('_mg') ? 1 : 2;
  const f = Math.pow(10, places);
  return Math.round(v * f) / f;
}

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

export function fmt(v, unit) {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  let s;
  if (unit === 'kcal' || unit === 'mg') s = Math.round(v).toLocaleString('en-US');
  else s = (Math.round(v * 10) / 10).toString();
  return unit ? `${s} ${unit}` : s;
}

function rangeFor(key, values, sources, panel100) {
  const v = values[key];
  if (v === null || v === undefined) return null;
  if (sources[key] === 'label' && panel100?.ranges?.[key]) return panel100.ranges[key];
  return [v, v];
}

const DIFF_FLOOR = { energy_kcal: 30, protein_g: 3, fat_g: 3, carbs_g: 5, fiber_g: 2, sugar_g: 5, sodium_mg: 150 };

// values/sources: final per-100 g values and where each came from.
export function runChecks({ values, sources, panel100, ingEst, ingredients }) {
  const checks = [];
  const R = key => rangeFor(key, values, sources, panel100);
  const add = (level, title, detail = '') => checks.push({ level, title, detail });

  // 1. Missing values that matter.
  const missing = REQUIRED.filter(k => values[k] === null || values[k] === undefined);
  if (missing.length) {
    add('warn', `Missing: ${missing.map(k => NUTRIENT_BY_KEY[k].label.toLowerCase()).join(', ')}`,
      'Nothing on the label or in the ingredient list gives these. Enter them yourself, or the label image will leave them out.');
  }

  // 2. Calories should roughly match 4 x protein + 4 x carbs + 9 x fat.
  const e = R('energy_kcal'), p = R('protein_g'), f = R('fat_g'), c = R('carbs_g');
  if (e && p && f && c) {
    const fib = R('fiber_g') || [0, 0];
    const lo = 4 * p[0] + 9 * f[0] + 4 * c[0] - 2 * fib[1];
    const hi = 4 * p[1] + 9 * f[1] + 4 * c[1];
    const bandLo = Math.max(0, lo * 0.85 - 10);
    const bandHi = hi * 1.15 + 10;
    const mid = 4 * values.protein_g + 9 * values.fat_g + 4 * values.carbs_g;
    if (e[1] < bandLo || e[0] > bandHi) {
      add('warn', 'Calories don\'t match the macros',
        `Per 100 g: ${fmt(values.energy_kcal, 'kcal')} stated, but 4×protein + 4×carbs + 9×fat gives about ${fmt(mid, 'kcal')}. One of the numbers was probably misread.`);
    } else {
      const far = Math.abs(mid - values.energy_kcal) > Math.max(0.15 * values.energy_kcal, 15);
      add('ok', 'Calories match the macros',
        `4×protein + 4×carbs + 9×fat ≈ ${fmt(mid, 'kcal')} per 100 g, against ${fmt(values.energy_kcal, 'kcal')}.` +
        (far ? ' The gap is within what rounding on the pack allows.' : ''));
    }
  }

  // 3. Basic sanity on amounts.
  if (p && f && c && p[0] + f[0] + c[0] > 102) {
    add('warn', 'More than 100 g of macros in 100 g', 'Protein + fat + carbs add up to more than the food weighs. A value or the serving size is probably wrong.');
  }
  const s = R('sugar_g'), fi = R('fiber_g'), sf = R('sat_fat_g');
  if (s && c && s[0] > c[1] + 0.5) add('warn', 'Sugar is higher than total carbs', 'Sugars are part of carbs, so this can\'t be right.');
  if (fi && c && fi[0] > c[1] + 0.5) add('warn', 'Fiber is higher than total carbs', 'Thai and US labels count fiber inside carbs. If this label is from elsewhere, carbs may exclude fiber.');
  if (sf && f && sf[0] > f[1] + 0.5) add('warn', 'Saturated fat is higher than total fat', 'This can\'t be right; check both values.');

  // 4. Lower limits from salt, sugar and oil percentages.
  const bounds = ingredientBounds(ingredients);
  for (const [key, b] of Object.entries(bounds)) {
    const r = R(key);
    const unit = NUTRIENT_BY_KEY[key].unit;
    if (!r) continue;
    if (r[1] < b.min * 0.9) {
      add('warn', `${NUTRIENT_BY_KEY[key].label} looks too low for the ingredients`,
        `${b.from.join(' + ')} alone means at least ${fmt(b.min, unit)} per 100 g, but the value used is ${fmt(values[key], unit)}.`);
    }
  }

  // 5. Nutrition table vs ingredient estimate.
  if (panel100 && ingEst) {
    for (const key of INGREDIENT_NUTRIENTS) {
      const lv = panel100.values[key];
      const iv = ingEst.per100[key];
      if (lv === undefined || lv === null || iv === undefined || ingEst.incomplete.includes(key)) continue;
      const lr = panel100.ranges[key];
      const unit = NUTRIENT_BY_KEY[key].unit;
      const gap = iv < lr[0] ? lr[0] - iv : iv > lr[1] ? iv - lr[1] : 0;
      if (gap > Math.max(0.25 * Math.max(lv, iv), DIFF_FLOOR[key] ?? 0)) {
        add('info', `${NUTRIENT_BY_KEY[key].label}: label and ingredients disagree`,
          `Label: ${fmt(lv, unit)} per 100 g (could be ${fmt(lr[0], unit)}–${fmt(lr[1], unit)} after rounding). Ingredients: about ${fmt(iv, unit)}. The ingredient figure uses AI-estimated compositions, so treat it as a hint.`);
      }
    }
  }

  // 6. Ingredient percentages.
  if (ingEst) {
    if (ingEst.knownPct > 100.5) {
      add('warn', 'Ingredient percentages add up to more than 100%', `They add up to ${ingEst.knownPct.toFixed(1)}%. One was probably misread.`);
    }
    const usesIngredients = Object.values(sources).includes('ingredients');
    if (usesIngredients) {
      const parts = [`Printed percentages cover ${ingEst.knownPct.toFixed(1)}% of the product`];
      if (ingEst.assumedPct > 0.05) parts.push(`${ingEst.assumedPct.toFixed(1)}% is shared between ingredients without a percentage`);
      if (ingEst.unaccountedPct > 0.05) parts.push(`${ingEst.unaccountedPct.toFixed(1)}% is unaccounted for`);
      add('info', 'Some values come from the ingredient list', parts.join('; ') + '. Ingredient compositions are AI estimates until the database checker exists.');
    }
  }

  return checks;
}

// Convenience: everything at once, used by the review screen.
export function analyse({ panel, ingredients }) {
  const panel100 = panelPer100(panel);
  const ingEst = ingredientEstimate(ingredients);
  const merged = mergeFinal(panel100, ingEst);
  return { panel100, ingEst, ...merged };
}
