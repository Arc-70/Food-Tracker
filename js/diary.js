// Food diary data: month files, entries, and merging edits from two devices.
//
// One file per month in the data repo: log/YYYY-MM.json
// {
//   schema: 1, month: "2026-12",
//   days: {
//     "2026-12-19": {
//       entries: { "<id>": { id, food_id, name, brand, grams, serving, nutrients,
//                             source, created_at, updated_at, deleted } },
//       weight:  { kg, updated_at },          // kg null = weigh-in removed
//       partial: { value, updated_at }        // true = leave out of expenditure
//     }
//   }
// }
//
// Every entry and every weigh-in carries its own updated_at. When two devices
// change the same month, the files are merged item by item and the newer
// version of each item wins, so nothing logged on either device is lost.
// Deleted entries stay as small "deleted" markers so the deletion also wins.

import { NUTRIENT_KEYS } from './schema.js';
import { addDays, buildDays } from './expenditure.js';

export const LOG_SCHEMA = 1;

export const monthOf = date => date.slice(0, 7);
export const monthPath = month => `log/${month}.json`;
export const nowIso = () => new Date().toISOString();

export function newId() {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

export function emptyMonth(month) {
  return { schema: LOG_SCHEMA, month, days: {} };
}

export function getDay(monthData, date) {
  return monthData?.days?.[date] || { entries: {}, weight: null, partial: null };
}

// --- Entries ---------------------------------------------------------------

// Nutrients for `grams` of a food stored per 100 g.
export function scaleNutrients(per100g, grams) {
  const out = {};
  for (const k of NUTRIENT_KEYS) {
    const v = per100g?.[k];
    out[k] = v === null || v === undefined ? null : Math.round(v * grams) / 100;
  }
  return out;
}

// Time of day an entry was eaten, 'HH:MM' local. Entries from before times
// were stored fall back to when they were logged (if that was the same day).
export function clockNow() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function entryHour(e, date) {
  if (e.source === 'import') return null;
  if (e.time) return parseInt(e.time, 10);
  const d = new Date(e.created_at);
  const local = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return local === date ? d.getHours() : null;
}

export function entryFromFood(food, grams, serving = null, time = clockNow()) {
  const t = nowIso();
  return {
    id: newId(),
    time,
    food_id: food.id,
    name: food.name,
    brand: food.brand || '',
    grams,
    serving, // { label, grams, qty } when logged by serving
    per100g: { ...food.per100g },   // kept so the amount can be changed later
    nutrients: scaleNutrients(food.per100g, grams),
    source: food.source || 'food',
    created_at: t,
    updated_at: t,
    deleted: false,
  };
}

// Changes the amount of an entry logged by weight.
export function reamount(entry, grams, serving = null) {
  return { ...entry, grams, serving, nutrients: scaleNutrients(entry.per100g, grams), updated_at: nowIso() };
}

export function quickEntry(name, nutrients, time = clockNow()) {
  const t = nowIso();
  const n = {};
  for (const k of NUTRIENT_KEYS) n[k] = nutrients[k] ?? null;
  return { id: newId(), time, food_id: null, name: name || 'Quick add', brand: '', grams: null, serving: null, nutrients: n, source: 'quick', created_at: t, updated_at: t, deleted: false };
}

export function liveEntries(day) {
  return Object.values(day?.entries || {}).filter(e => !e.deleted)
    .sort((a, b) => (a.time || '').localeCompare(b.time || '') || a.created_at.localeCompare(b.created_at));
}

export function dayTotals(day) {
  const totals = {};
  for (const k of NUTRIENT_KEYS) totals[k] = 0;
  const missing = new Set();
  for (const e of liveEntries(day)) {
    for (const k of NUTRIENT_KEYS) {
      const v = e.nutrients?.[k];
      if (v === null || v === undefined) missing.add(k); else totals[k] += v;
    }
  }
  return { totals, missing, count: liveEntries(day).length };
}

// --- Merging ---------------------------------------------------------------

function newer(a, b) {
  if (!a) return b;
  if (!b) return a;
  return (b.updated_at || '') > (a.updated_at || '') ? b : a;
}

export function mergeDay(a = {}, b = {}) {
  const entries = { ...(a.entries || {}) };
  for (const [id, e] of Object.entries(b.entries || {})) entries[id] = newer(entries[id], e);
  const out = {
    entries,
    weight: newer(a.weight || null, b.weight || null),
    partial: newer(a.partial || null, b.partial || null),
  };
  const fasted = newer(a.fasted || null, b.fasted || null);
  if (fasted) out.fasted = fasted;
  return out;
}

export function mergeMonth(a, b) {
  if (!a) return b;
  if (!b) return a;
  const days = { ...a.days };
  for (const [date, day] of Object.entries(b.days || {})) days[date] = mergeDay(days[date], day);
  return { schema: LOG_SCHEMA, month: a.month || b.month, days };
}

// --- Data for the expenditure estimate --------------------------------------

// A day counts as logged when it has food entries (or is marked as a fast)
// and isn't marked partial.
// Days without food are skipped by the formula, never counted as zero.
export function dayCalories(day) {
  if (day?.partial?.value) return null;
  const entries = liveEntries(day);
  if (!entries.length) return day?.fasted?.value ? 0 : null; // a fasting day counts as 0 kcal eaten
  return entries.reduce((s, e) => s + (e.nutrients?.energy_kcal || 0), 0);
}

export function dayWeight(day) {
  const kg = day?.weight?.kg;
  return kg === null || kg === undefined ? null : kg;
}

// months: array of month files. Returns { calories, weights, first, last }.
export function collectSeries(months) {
  const calories = {};
  const weights = {};
  let first = null, last = null;
  for (const m of months) {
    for (const [date, day] of Object.entries(m?.days || {})) {
      const c = dayCalories(day);
      const w = dayWeight(day);
      if (c !== null) calories[date] = c;
      if (w !== null) weights[date] = w;
      if (c !== null || w !== null) {
        if (!first || date < first) first = date;
        if (!last || date > last) last = date;
      }
    }
  }
  return { calories, weights, first, last };
}

export { buildDays, addDays };

// --- Sanity check for weigh-ins (catches typos like 667 for 66.7) -----------

export function weightWarning(kg, trendKg) {
  if (!Number.isFinite(kg) || kg <= 0) return 'Enter a weight in kg.';
  if (kg < 25 || kg > 300) return `${kg} kg looks like a typo.`;
  if (trendKg) {
    const diff = kg - trendKg;
    if (Math.abs(diff) > Math.max(2.5, trendKg * 0.035)) {
      return `That's ${Math.abs(diff).toFixed(1)} kg ${diff > 0 ? 'above' : 'below'} your trend weight (${trendKg.toFixed(1)} kg). Is it right?`;
    }
  }
  return null;
}
