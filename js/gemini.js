// Reads label photos with the Gemini API.
//
// Gemini is asked only to transcribe what is printed (and translate names),
// plus a clearly separated, typical composition for each ingredient. All
// arithmetic happens in nutrition.js.

import { NUTRIENT_KEYS, INGREDIENT_NUTRIENTS } from './schema.js';
import { num } from './nutrition.js';

const BASE = 'https://generativelanguage.googleapis.com/v1beta';
export const FALLBACK_MODEL = 'gemini-2.5-flash';

export async function listModels(key) {
  const res = await fetch(`${BASE}/models?pageSize=1000`, { headers: { 'x-goog-api-key': key } });
  if (!res.ok) throw new Error(await errorText(res));
  const data = await res.json();
  return (data.models || [])
    .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
    .map(m => ({ id: m.name.replace(/^models\//, ''), label: m.displayName || m.name }));
}

// Picks the newest stable "flash" model: fast, cheap and the most generous on
// the free tier.
export function pickDefaultModel(models) {
  const skip = /lite|image|tts|live|audio|embedding|thinking|exp|preview|latest/;
  const version = id => {
    const m = id.match(/gemini-(\d+(?:\.\d+)?)/);
    return m ? parseFloat(m[1]) : 0;
  };
  const flash = models
    .map(m => m.id)
    .filter(id => /^gemini-[\d.]+-flash/.test(id) && !skip.test(id))
    .sort((a, b) => version(b) - version(a) || a.length - b.length);
  return flash[0] || FALLBACK_MODEL;
}

const NUTRIENT_LIST = NUTRIENT_KEYS.join(', ');
const COMPOSITION_LIST = INGREDIENT_NUTRIENTS.join(', ');

export function buildPrompt(hint) {
  return `You are reading photos of a packaged food's label. The label may be in Thai, English or Chinese. There may be several photos of the same product (nutrition table, ingredient list, front of pack).

Return ONE JSON object with exactly this structure:

{
  "product": {
    "name_original": string or null,   // product name as printed, in its original language
    "name_en": string or null,         // short, natural English name, e.g. "Paprika Seasoning Powder"
    "brand": string or null,           // brand in Latin letters if printed that way
    "net_weight_g": number or null     // net weight of the whole pack in grams (convert ml as 1 ml = 1 g)
  },
  "nutrition_panel": null or {
    "serving_text": string,            // serving size as printed, translated to English, e.g. "1 tsp (4 g)"
    "serving_g": number or null,       // grams in one serving
    "servings_per_container": number or null,
    "basis": "serving" or "100g",      // what the printed values are for; use "100g" for per 100 g / per 100 ml
    "values": { ... },                 // printed numbers, keys from the list below
    "less_than": [ ... ]               // keys printed as "less than" (e.g. "น้อยกว่า 1 ก.", "<1 g")
  },
  "ingredients": [
    {
      "name_original": string,         // as printed, keep any sub-ingredients in brackets with it
      "name_en": string,               // English translation
      "percent": number or null,       // ONLY if a percentage is printed for it
      "typical_per100g": { ... }       // see below
    }
  ],
  "allergens": string or null,         // allergen statement, translated to English
  "unreadable": [ string ]             // anything you could not read with confidence, in English
}

Rules for "values":
- Allowed keys: ${NUTRIENT_LIST}, energy_kj, salt_g.
- Copy the numbers exactly as printed. Do not calculate, convert, scale or round.
- If energy is printed only in kJ, put it in energy_kj. If only salt (not sodium) is printed, put it in salt_g.
- Leave out any nutrient that is not printed. Never fill in a value that is not on the label.
- If the table has both a per-serving and a per-100 g column, use the per-100 g column and set basis to "100g".
- Thai label words: พลังงาน = energy, ไขมันทั้งหมด = fat, ไขมันอิ่มตัว = saturated fat, โปรตีน = protein, คาร์โบไฮเดรตทั้งหมด = carbs, ใยอาหาร = fiber, น้ำตาล = sugar, โซเดียม = sodium, โคเลสเตอรอล = cholesterol, โพแทสเซียม = potassium, ก. = g, มก. = mg, กิโลแคลอรี = kcal.

Rules for "ingredients":
- List them in the printed order. Ingredient lists are usually headed ส่วนประกอบ / ส่วนประกอบที่สำคัญ / Ingredients / 配料.
- Treat a bracketed group (e.g. "flavour enhancers (MSG, disodium inosinate)") as one ingredient.
- Include additives such as INS/E-numbers as ingredients.
- "percent" is ONLY a printed percentage. If none is printed for that ingredient, use null. Do not estimate it.
- "typical_per100g" is different: it is your best estimate of what 100 g of that ingredient on its own typically contains, with keys ${COMPOSITION_LIST}. Example: sugar → {"energy_kcal": 387, "protein_g": 0, "fat_g": 0, "carbs_g": 100, "fiber_g": 0, "sugar_g": 100, "sodium_mg": 1}. These are used only as a rough estimate and are checked later.

If a word or number is hard to read (glare, folds, blur), give your best reading and also describe the problem in "unreadable".
${hint ? `\nThe user says this product is: ${hint}\n` : ''}
Reply with the JSON object only.`;
}

export async function readLabel({ key, model, images, hint }) {
  if (!key) throw new Error('Add your Gemini API key in Settings first.');
  const parts = images.map(img => ({ inline_data: { mime_type: img.mime, data: img.base64 } }));
  parts.push({ text: buildPrompt(hint) });
  const body = {
    contents: [{ role: 'user', parts }],
    generationConfig: { responseMimeType: 'application/json', temperature: 0 },
  };
  const res = await fetch(`${BASE}/models/${encodeURIComponent(model || FALLBACK_MODEL)}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(await errorText(res));
  const data = await res.json();
  const cand = data.candidates?.[0];
  if (!cand) {
    const reason = data.promptFeedback?.blockReason;
    throw new Error(reason ? `Gemini refused the request (${reason}).` : 'Gemini returned no answer.');
  }
  const text = (cand.content?.parts || []).filter(p => !p.thought && p.text).map(p => p.text).join('');
  return normaliseReading(parseJson(text));
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    const m = text.match(/\{[\s\S]*\}/);
    if (m) return JSON.parse(m[0]);
    throw new Error('Gemini\'s answer was not valid JSON. Try again.');
  }
}

async function errorText(res) {
  let msg = `${res.status}`;
  try {
    const j = await res.json();
    msg = j.error?.message || msg;
  } catch { /* keep status */ }
  if (res.status === 429) return `Gemini rate limit reached. Wait a minute and try again. (${msg})`;
  if (res.status === 400 && /api key/i.test(msg)) return 'Gemini rejected the API key. Check it in Settings.';
  if (res.status === 404) return `Model not found. Pick another model in Settings. (${msg})`;
  return `Gemini error: ${msg}`;
}

// Cleans up Gemini's answer into the shapes the app uses.
export function normaliseReading(raw) {
  const product = raw.product || {};
  let panel = raw.nutrition_panel || null;
  if (panel) {
    const values = {};
    const src = panel.values || {};
    for (const k of NUTRIENT_KEYS) {
      const v = num(src[k]);
      if (v !== null) values[k] = v;
    }
    if (values.energy_kcal === undefined && num(src.energy_kj) !== null) {
      values.energy_kcal = Math.round((num(src.energy_kj) / 4.184) * 10) / 10;
    }
    if (values.sodium_mg === undefined && num(src.salt_g) !== null) {
      values.sodium_mg = Math.round(num(src.salt_g) * 393.4);
    }
    panel = {
      serving_text: panel.serving_text || '',
      serving_g: num(panel.serving_g),
      servings_per_container: num(panel.servings_per_container),
      basis: panel.basis === '100g' ? '100g' : 'serving',
      values,
      less_than: (panel.less_than || []).filter(k => NUTRIENT_KEYS.includes(k)),
    };
    if (!Object.keys(values).length) panel = null;
  }
  const ingredients = (raw.ingredients || []).map(i => {
    const per100g = {};
    for (const k of INGREDIENT_NUTRIENTS) per100g[k] = num(i.typical_per100g?.[k]);
    return {
      name_original: i.name_original || '',
      name: i.name_en || i.name_original || '',
      percent: num(i.percent),
      per100g,
      composition_source: 'ai',
    };
  });
  return {
    name: product.name_en || '',
    name_original: product.name_original || '',
    brand: product.brand || '',
    net_weight_g: num(product.net_weight_g),
    label_panel: panel,
    ingredients,
    allergens: raw.allergens || '',
    unreadable: Array.isArray(raw.unreadable) ? raw.unreadable.filter(Boolean).map(String) : [],
  };
}
