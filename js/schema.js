// Food record format and nutrient definitions.
//
// The record is modelled on what MacroFactor keeps for a custom food: a name,
// a brand, nutrient amounts per 100 g, and a list of named serving sizes in
// grams. Once a MacroFactor data export is available, the CSV column names in
// `mf` should be checked against it and adjusted.

export const SCHEMA_VERSION = 1;

// Order here is the order used everywhere in the UI and the CSV.
export const NUTRIENTS = [
  { key: 'energy_kcal',    label: 'Calories',       unit: 'kcal', mf: 'Calories (kcal)' },
  { key: 'protein_g',      label: 'Protein',        unit: 'g',    mf: 'Protein (g)' },
  { key: 'fat_g',          label: 'Fat',            unit: 'g',    mf: 'Fat (g)' },
  { key: 'carbs_g',        label: 'Carbs',          unit: 'g',    mf: 'Carbs (g)' },
  { key: 'fiber_g',        label: 'Fiber',          unit: 'g',    mf: 'Fiber (g)' },
  { key: 'sodium_mg',      label: 'Sodium',         unit: 'mg',   mf: 'Sodium (mg)' },
  { key: 'sugar_g',        label: 'Sugars',         unit: 'g',    mf: 'Sugars (g)' },
  { key: 'sat_fat_g',      label: 'Saturated fat',  unit: 'g',    mf: 'Saturated Fat (g)' },
  { key: 'trans_fat_g',    label: 'Trans fat',      unit: 'g',    mf: 'Trans Fat (g)' },
  { key: 'cholesterol_mg', label: 'Cholesterol',    unit: 'mg',   mf: 'Cholesterol (mg)' },
  { key: 'potassium_mg',   label: 'Potassium',      unit: 'mg',   mf: 'Potassium (mg)' },
  { key: 'calcium_mg',     label: 'Calcium',        unit: 'mg',   mf: 'Calcium (mg)' },
  { key: 'iron_mg',        label: 'Iron',           unit: 'mg',   mf: 'Iron (mg)' },
  { key: 'vitamin_d_mcg',  label: 'Vitamin D',      unit: 'mcg',  mf: 'Vitamin D (mcg)' },
];

export const NUTRIENT_KEYS = NUTRIENTS.map(n => n.key);
export const NUTRIENT_BY_KEY = Object.fromEntries(NUTRIENTS.map(n => [n.key, n]));

// Every saved food should have these. Fiber and sodium are tracked closely,
// so a missing value is flagged instead of being treated as zero.
export const REQUIRED = ['energy_kcal', 'protein_g', 'fat_g', 'carbs_g', 'fiber_g', 'sodium_mg'];

// Nutrients estimated per ingredient when working from the ingredient list.
export const INGREDIENT_NUTRIENTS = ['energy_kcal', 'protein_g', 'fat_g', 'carbs_g', 'fiber_g', 'sugar_g', 'sodium_mg'];

// A food being entered or checked before it's saved.
export function emptyDraft() {
  return {
    id: null, name: '', name_original: '', brand: '', barcode: '', net_weight_g: null,
    servings: [], label_panel: null, ingredients: [], allergens: '', notes: '',
    manual: {}, unreadable: [], photos: [], existingPhotos: [], hint: '', created_at: null,
  };
}

export function emptyNutrients() {
  return Object.fromEntries(NUTRIENT_KEYS.map(k => [k, null]));
}

export function slugify(text) {
  return String(text || 'food')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'food';
}

export function newFoodId(name) {
  const rand = Math.random().toString(36).slice(2, 6);
  return `${slugify(name)}-${rand}`;
}

/*
Food record (one JSON file per food in the data repo, foods/<id>.json):

{
  schema: 1,
  id: "paprika-seasoning-powder-k3j2",
  name: "Paprika Seasoning Powder",          // English name, used in MacroFactor
  name_original: "ผงปรุงรส รสปาปริก้า",        // as printed
  brand: "Yummy",
  net_weight_g: 500,
  servings: [{ label: "1 tsp", grams: 4 }],   // 100 g is always implied
  per100g: { energy_kcal, protein_g, ... },   // final values, null = unknown
  sources: { energy_kcal: "label" | "ingredients" | "manual" },
  label_panel: {                              // nutrition table as printed, or null
    serving_text, serving_g, servings_per_container,
    basis: "serving" | "100g",
    values: { energy_kcal: 10, ... },         // printed numbers
    less_than: ["protein_g"]                  // printed as "less than"
  },
  ingredients: [{
    name_original, name, percent,             // percent null if not printed
    per100g: { energy_kcal, protein_g, ... }, // composition of the ingredient itself
    composition_source: "ai" | "manual"
  }],
  allergens: "Contains soy",
  checks: [{ level, title, detail }],         // result of the plain-maths checks
  notes: "",
  photos: ["photos/<id>/1.jpg"],
  created_at, updated_at
}
*/
