// Food search across your own library and the food databases.
//
// Every source returns results in one shape:
//   { key, source, sourceLabel, id, name, brand, subtitle, per100g, servings: [{ label, grams }] }

import * as db from './store.js';

const sources = new Map();

export function registerSource(name, def) { sources.set(name, { name, ...def }); }
export function listSources() { return [...sources.values()]; }

function words(q) { return q.toLowerCase().split(/\s+/).filter(Boolean); }
export function matches(text, q) {
  const t = String(text || '').toLowerCase();
  return words(q).every(w => t.includes(w));
}

// Your own foods (from labels you've scanned or entered).
registerSource('mine', {
  label: 'My foods',
  available: async () => true,
  async search(q) {
    const foods = await db.allFoods();
    const digits = /^\d{8,14}$/.test(q);
    return foods.filter(f => !q || (digits ? f.barcode === q : matches(`${f.name} ${f.brand} ${f.name_original} ${f.barcode || ''}`, q))).slice(0, 50).map(f => ({
      key: `mine:${f.id}`, source: 'mine', sourceLabel: 'My foods', id: f.id,
      name: f.name, brand: f.brand, subtitle: f.name_original,
      per100g: f.per100g, servings: f.servings || [],
    }));
  },
});

export async function search(q, only = null) {
  const out = [];
  const errors = [];
  for (const s of sources.values()) {
    if (only ? only !== s.name : s.onDemand) continue;
    if (!(await s.available())) continue;
    try { out.push(...(await s.search(q))); } catch (e) { errors.push(`${s.label}: ${e.message}`); }
  }
  return { results: out, errors };
}
