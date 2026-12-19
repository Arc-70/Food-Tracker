// Turns a MacroFactor export (sheets from xlsx.js) into the app's data.
//
// The export has daily totals, not individual foods, so each day becomes one
// entry called "MacroFactor daily total". Imported items get a timestamp at
// the start of their own day, so anything you log in this app for the same
// day is newer and wins, and importing the same file twice changes nothing.

import { NUTRIENT_KEYS } from './schema.js';
import { emptyMonth, monthOf } from './diary.js';

// Columns in the export -> nutrient keys used here.
const MACRO_COLS = {
  'Calories (kcal)': 'energy_kcal', 'Fat (g)': 'fat_g', 'Carbs (g)': 'carbs_g', 'Protein (g)': 'protein_g',
};
const MICRO_COLS = {
  'Fiber (g)': 'fiber_g', 'Sodium (mg)': 'sodium_mg', 'Sugars (g)': 'sugar_g',
  'Saturated Fat (g)': 'sat_fat_g', 'Trans Fat (g)': 'trans_fat_g', 'Cholesterol (mg)': 'cholesterol_mg',
  'Potassium (mg)': 'potassium_mg', 'Calcium (mg)': 'calcium_mg', 'Iron (mg)': 'iron_mg', 'Vitamin D (mcg)': 'vitamin_d_mcg',
};
const ACTIVITY = { sedentary: 'sedentary', 'lightly active': 'light', 'moderately active': 'moderate', 'very active': 'very', 'extremely active': 'very' };

// Excel stores dates as days since 1899-12-30.
export function toIsoDate(v) {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'number') return new Date(Math.round((v - 25569) * 86400000)).toISOString().slice(0, 10);
  const m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

function table(sheets, name) {
  const rows = sheets[name];
  if (!rows?.length) return [];
  const header = rows[0].map(h => (h === null ? '' : String(h)));
  return rows.slice(1).filter(r => r && r.some(v => v !== null)).map(r => Object.fromEntries(header.map((h, i) => [h, r[i] ?? null])));
}

const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : (v !== null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null));

export function importMacroFactor(sheets) {
  if (!sheets['Calories & Macros']) throw new Error('This doesn\'t look like a MacroFactor export (no "Calories & Macros" sheet).');

  const days = {}; // date -> nutrients
  for (const row of table(sheets, 'Calories & Macros')) {
    const date = toIsoDate(row.Date);
    if (!date) continue;
    const n = Object.fromEntries(NUTRIENT_KEYS.map(k => [k, null]));
    for (const [col, key] of Object.entries(MACRO_COLS)) n[key] = num(row[col]);
    days[date] = n;
  }
  for (const row of table(sheets, 'Micronutrients')) {
    const date = toIsoDate(row.Date);
    if (!date || !days[date]) continue;
    for (const [col, key] of Object.entries(MICRO_COLS)) days[date][key] = num(row[col]);
  }
  const weights = {};
  for (const row of table(sheets, 'Scale Weight')) {
    const date = toIsoDate(row.Date);
    const kg = num(row['Weight (kg)']);
    if (date && kg) weights[date] = kg;
  }

  const months = {};
  const monthFor = date => (months[monthOf(date)] ||= emptyMonth(monthOf(date)));
  let foodDays = 0;
  for (const [date, nutrients] of Object.entries(days)) {
    if (!nutrients.energy_kcal) continue; // a day with no calories wasn't logged
    const stamp = `${date}T00:00:00.000Z`;
    const id = `mf-${date}`;
    const day = (monthFor(date).days[date] ||= { entries: {}, weight: null, partial: null });
    day.entries[id] = {
      id, food_id: null, name: 'MacroFactor daily total', brand: '', grams: null, serving: null,
      nutrients, source: 'import', created_at: stamp, updated_at: stamp, deleted: false,
    };
    foodDays++;
  }
  for (const [date, kg] of Object.entries(weights)) {
    const day = (monthFor(date).days[date] ||= { entries: {}, weight: null, partial: null });
    day.weight = { kg, updated_at: `${date}T00:00:00.000Z` };
  }

  const expenditure = {};
  for (const row of table(sheets, 'Expenditure')) {
    const date = toIsoDate(row.Date);
    const kcal = num(row.Expenditure);
    if (date && kcal) expenditure[date] = kcal;
  }
  const trend = {};
  for (const row of table(sheets, 'Weight Trend')) {
    const date = toIsoDate(row.Date);
    const kg = num(row['Trend Weight (kg)']);
    if (date && kg) trend[date] = kg;
  }

  // Profile basics only: name and email are deliberately not read.
  const p = table(sheets, 'User Profile')[0] || {};
  const profile = {};
  if (p.Sex) profile.sex = String(p.Sex).toLowerCase() === 'female' ? 'female' : 'male';
  if (p.Birthday) profile.birthday = toIsoDate(p.Birthday);
  if (num(p['Height (cm)'])) profile.height_cm = num(p['Height (cm)']);
  if (p['Basic Activity Level']) profile.activity = ACTIVITY[String(p['Basic Activity Level']).toLowerCase()] || 'moderate';

  // Fiber goal, if one was set.
  const goals = {};
  for (const row of table(sheets, 'Micronutrient Goals')) {
    if (num(row['Fiber Target'])) goals.fiber_g = num(row['Fiber Target']);
  }

  const expDates = Object.keys(expenditure).sort();
  const allDates = [...Object.keys(days), ...Object.keys(weights)].sort();
  return {
    months: Object.values(months).sort((a, b) => a.month.localeCompare(b.month)),
    history: { source: 'MacroFactor export', expenditure, trend },
    profile,
    goals,
    // Start the expenditure estimate where MacroFactor's own estimate starts.
    expenditureStart: expDates.length ? { date: expDates[0], kcal: expenditure[expDates[0]], source: 'macrofactor' } : null,
    summary: {
      foodDays,
      weighIns: Object.keys(weights).length,
      from: allDates[0] || null,
      to: allDates[allDates.length - 1] || null,
      expenditureDays: expDates.length,
    },
  };
}
