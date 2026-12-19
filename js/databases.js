// Food databases bundled with the app. Each is a JSON file in data/, built by
// a script in tools/ from the official download, and loaded the first time
// you search it.
//
//   USDA FoodData Central (public domain): tools/build_usda.py -> data/usda.json
//   Japan, MEXT Standard Tables 2020, 2023 supplement: tools/build_mext.py -> data/mext.json
//
// The Thai Food Composition Database and FatSecret are not bundled; see
// README.md for why.

import { registerSource, matches } from './sources.js';
import { NUTRIENTS } from './schema.js';

const NUTRIENT_KEYS = NUTRIENTS.map(n => n.key);

function makeDatabase({ name, label, url, toResult, text }) {
  let loading = null;
  const load = () => (loading ||= fetch(url).then(r => {
    if (!r.ok) throw new Error(`couldn't load (${r.status})`);
    return r.json();
  }).then(data => {
    const idx = Object.fromEntries(data.fields.map((f, i) => [f, i]));
    return data.foods.map(row => {
      const per100g = {};
      for (const k of NUTRIENT_KEYS) per100g[k] = idx[k] === undefined ? null : row[idx[k]];
      const r = toResult(row, idx, per100g);
      r.haystack = text(r).toLowerCase();
      return r;
    });
  }).catch(e => { loading = null; throw e; }));

  registerSource(name, {
    label,
    available: async () => true,
    load,
    async search(q) {
      if (!q) return [];
      const foods = await load();
      const ql = q.toLowerCase().trim();
      const hits = foods.filter(f => matches(f.haystack, ql));
      // Names that start with the search first, then shorter (more generic) names.
      const score = f => (f.name.toLowerCase().startsWith(ql) ? 0 : f.haystack.includes(ql) ? 1 : 2) * 1000 + f.name.length;
      return hits.sort((a, b) => score(a) - score(b)).slice(0, 40).map(({ haystack, ...r }) => r);
    },
  });
}

makeDatabase({
  name: 'usda',
  label: 'USDA',
  url: new URL('../data/usda.json', import.meta.url),
  text: r => `${r.name} ${r.subtitle}`,
  toResult: (row, idx, per100g) => ({
    key: `usda:${row[idx.id]}`,
    source: 'usda',
    sourceLabel: 'USDA',
    id: String(row[idx.id]),
    name: row[idx.name],
    brand: '',
    subtitle: row[idx.category] || '',
    per100g,
    servings: (row[idx.portions] || []).map(([label, grams]) => ({ label, grams })),
  }),
});

makeDatabase({
  name: 'mext',
  label: 'Japan',
  url: new URL('../data/mext.json', import.meta.url),
  text: r => `${r.name} ${r.subtitle} ${r.category}`,
  toResult: (row, idx, per100g) => {
    const name = row[idx.name];
    const ja = row[idx.name_ja];
    return {
      key: `mext:${row[idx.id]}`,
      source: 'mext',
      sourceLabel: 'Japan (MEXT)',
      id: String(row[idx.id]),
      name,
      brand: '',
      subtitle: name === ja ? '' : ja,
      category: row[idx.category] || '',
      per100g,
      servings: [],
    };
  },
});

export const THAI_FCD_URL = 'https://inmu.mahidol.ac.th/thaifcd/foodsearch/food_name';
