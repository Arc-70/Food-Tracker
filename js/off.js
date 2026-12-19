// Open Food Facts: a free, open database of packaged foods, looked up by
// barcode or name. Data © Open Food Facts contributors, under the Open
// Database License (ODbL). Anyone can edit it, so numbers can be wrong: a food
// from here goes through the same checks as a scanned label before it's saved.
//
// Its API allows calls from web pages, so no key or server is needed.
// Limits: about 100 product lookups and 10 searches a minute.

import { registerSource } from './sources.js';

const PRODUCT = 'https://world.openfoodfacts.org/api/v2/product/';
const SEARCH = 'https://search.openfoodfacts.org/search';
const FIELDS = 'code,product_name,product_name_en,product_name_th,product_name_zh,brands,nutriments,serving_size,serving_quantity,product_quantity,product_quantity_unit,quantity';

const r2 = v => Math.round(v * 100) / 100;
const num = v => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? null : Number(v));

// Open Food Facts keeps every *_100g value in grams except energy.
export function offPer100g(n = {}) {
  const raw = k => num(n[`${k}_100g`]);
  const g = k => (raw(k) === null ? null : r2(raw(k)));
  const mg = k => (raw(k) === null ? null : r2(raw(k) * 1000));
  let kcal = g('energy-kcal');
  if (kcal === null) {
    const kj = raw('energy-kj') ?? raw('energy');
    kcal = kj === null ? null : kj / 4.184;
  }
  let sodium = mg('sodium');
  if (sodium === null && raw('salt') !== null) sodium = r2(raw('salt') * 400);
  return {
    energy_kcal: kcal === null ? null : r2(kcal),
    protein_g: g('proteins'),
    fat_g: g('fat'),
    carbs_g: g('carbohydrates'),
    fiber_g: g('fiber'),
    sodium_mg: sodium,
    sugar_g: g('sugars'),
    sat_fat_g: g('saturated-fat'),
    trans_fat_g: g('trans-fat'),
    cholesterol_mg: mg('cholesterol'),
    potassium_mg: mg('potassium'),
    calcium_mg: mg('calcium'),
    iron_mg: mg('iron'),
    vitamin_d_mcg: raw('vitamin-d') === null ? null : r2(raw('vitamin-d') * 1e6),
  };
}

function brandText(b) {
  const list = Array.isArray(b) ? b : String(b || '').split(',');
  const seen = new Map();
  for (const x of list) {
    const t = String(x).replace(/^[a-z]{2}:/, '').trim();
    if (t && !seen.has(t.toLowerCase())) seen.set(t.toLowerCase(), t);
  }
  return [...seen.values()].join(', ');
}

function servingLabel(text) {
  return String(text || '').replace(/\(?\s*\d+(?:[.,]\d+)?\s*(g|ml)\s*\)?/gi, '').trim() || 'serving';
}

// One Open Food Facts product -> a search result (same shape as other sources).
export function offResult(p) {
  const name = (p.product_name_en || p.product_name || p.product_name_th || p.product_name_zh || '').trim();
  const original = [p.product_name_th, p.product_name_zh, p.product_name].find(x => x && x.trim() && x.trim() !== name) || '';
  const liquid = p.product_quantity_unit === 'ml' || /\bml\b/i.test(p.serving_size || '');
  const servings = [];
  const sq = num(p.serving_quantity);
  if (sq > 0) servings.push({ label: servingLabel(p.serving_size), grams: sq });
  const pq = num(p.product_quantity);
  if (pq > 0 && pq !== sq) servings.push({ label: 'whole pack', grams: pq });
  return {
    key: `off:${p.code}`,
    source: 'off',
    sourceLabel: liquid ? 'Open Food Facts · per 100 ml' : 'Open Food Facts',
    id: String(p.code),
    barcode: String(p.code),
    name: name || `Product ${p.code}`,
    name_original: original.trim(),
    brand: brandText(p.brands),
    subtitle: original.trim(),
    per100g: offPer100g(p.nutriments),
    servings,
    liquid,
  };
}

const hasEnergy = r => r.per100g.energy_kcal !== null;

export async function offProduct(code) {
  const res = await fetch(`${PRODUCT}${encodeURIComponent(code)}.json?fields=${FIELDS}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Open Food Facts didn't answer (${res.status})`);
  const data = await res.json();
  if (data.status !== 1 || !data.product) return null;
  return offResult({ code, ...data.product });
}

export async function offSearch(q) {
  const url = `${SEARCH}?q=${encodeURIComponent(q)}&page_size=25&langs=en,th&fields=${FIELDS}`;
  const res = await fetch(url);
  if (res.status === 429) throw new Error('too many searches; wait a minute');
  if (!res.ok) throw new Error(`didn't answer (${res.status})`);
  const data = await res.json();
  return (data.hits || []).map(offResult).filter(hasEnergy);
}

// Turns a product into a label-maker draft, so it gets checked (calories vs
// macros, missing fiber/sodium) and you can compare it with the pack.
export function offToDraft(r) {
  return {
    name: r.name,
    name_original: r.name_original || '',
    brand: r.brand || '',
    barcode: r.barcode || '',
    net_weight_g: r.servings.find(s => s.label === 'whole pack')?.grams ?? null,
    servings: r.servings.map(s => ({ ...s })),
    label_panel: {
      serving_text: '100 g', serving_g: 100, servings_per_container: null, basis: '100g',
      values: { ...r.per100g }, less_than: [],
    },
    notes: `From Open Food Facts (barcode ${r.barcode}${r.liquid ? ', values per 100 ml' : ''}). Anyone can edit it, so check against the pack.`,
  };
}

registerSource('off', {
  label: 'Open Food Facts',
  onDemand: true, // searched only when picked: it allows ~10 searches a minute
  available: async () => true,
  async search(q) {
    if (/^\d{8,14}$/.test(q)) {
      const r = await offProduct(q);
      return r ? [r] : [];
    }
    return q.length < 3 ? [] : offSearch(q);
  },
});
