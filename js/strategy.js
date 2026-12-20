// Strategy maths: goals, macro programs and weekly check-ins.
//
// Follows MacroFactor's published rules (help.macrofactorapp.com):
// - Calorie target = expenditure + what the goal rate needs. The rate is a
//   % of body weight per week, so the kg amount shrinks as weight falls.
// - Maintain goals: target = expenditure within 0.7 kg of the goal weight,
//   otherwise a nudge of 0.15% of body weight per week back toward it.
// - Coached programs: calories, then protein, then fat and carbs share the
//   rest. Fat never drops below (height - 150) * 0.5 + 30 g (min 30 g).
//   Low-carb caps carbs near 30% of calories / 200 g. Keto keeps carbs low.
// - Weekly budget is fixed: extra calories on some days come off the others.
// - Check-ins move targets only part of the way (smoothing); a new program
//   starts straight from the current expenditure.
//
// Numbers MacroFactor doesn't publish are marked "estimate" below.

import { addDays, daysBetween, TREND_ALPHA } from './expenditure.js';

export const TISSUE_KCAL_PER_KG = 7700;
export const MAINTAIN_BAND_KG = 0.7;
export const MAINTAIN_NUDGE_PCT = 0.15;
export const CHECKIN_SMOOTHING = 0.5; // estimate: share of the expenditure change applied per check-in
export const COACHED_SHIFT = 0.10; // estimate: extra calories on a "high" day in coached programs
export const KETO_CARBS_G = 25; // estimate
export const LOW_CARB_SHARE = 0.30;
export const LOW_CARB_MAX_G = 200;
export const BALANCED_FAT_SHARE = 0.30; // fits the user's MacroFactor program exactly
export const LOW_FAT_SHARE = 0.20; // estimate

export const DIETS = {
  balanced: { label: 'Balanced', desc: 'An even mix of carbs and fat.' },
  low_fat: { label: 'Low-fat', desc: 'More carbs, less fat. Good for hard training.' },
  low_carb: { label: 'Low-carb', desc: 'Carbs capped near 30% of calories.' },
  keto: { label: 'Keto', desc: `Very low carbs (about ${KETO_CARBS_G} g), the rest from fat.` },
};

export const FLOORS = {
  standard: { label: 'Standard', kcal: 1200, desc: 'Daily targets never go below 1,200 kcal.' },
  low: { label: 'Low', kcal: 800, desc: 'Allows targets down to 800 kcal. Only if 1,200 is too high for you.' },
};

// Protein g per kg of body weight for each level, with lifting. Estimate,
// anchored on the user's MacroFactor program (Moderate + lifting = 2.0).
export const PROTEIN = {
  low: { label: 'Low', gkg: 1.6 },
  moderate: { label: 'Moderate', gkg: 2.0 },
  high: { label: 'High', gkg: 2.2 },
  extra_high: { label: 'Extra high', gkg: 2.6 },
};

// Less protein without exercise, a bit more with cardio, most with lifting.
export const TRAINING = {
  none: { label: 'None or relaxed', factor: 0.8 },
  cardio: { label: 'Cardio', factor: 0.9 },
  lifting: { label: 'Lifting', factor: 1 },
  both: { label: 'Cardio and lifting', factor: 1 },
};

export const GOAL_TYPES = {
  lose: { label: 'Lose weight', title: 'Weight loss goal' },
  maintain: { label: 'Maintain weight', title: 'Maintenance goal' },
  gain: { label: 'Gain weight', title: 'Weight gain goal' },
};

export const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
export const WD_SHORT = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];

// 0 = Monday ... 6 = Sunday
export function weekdayIndex(iso) {
  return (new Date(`${iso}T12:00:00Z`).getUTCDay() + 6) % 7;
}

const r1 = v => Math.round(v * 10) / 10;

// ---------------------------------------------------------------------------
// Goals
// ---------------------------------------------------------------------------

// Fills in type and rate_pct for goals saved before they existed.
export function normalizeGoal(goal) {
  if (!goal || goal.weight_kg === undefined || goal.weight_kg === null) return null;
  const g = { ...goal };
  if (g.rate_pct === undefined || g.rate_pct === null) {
    g.rate_pct = g.rate_kg_week && g.start_weight_kg ? (g.rate_kg_week / g.start_weight_kg) * 100 : 0;
  }
  if (!g.type) g.type = g.rate_pct < 0 ? 'lose' : g.rate_pct > 0 ? 'gain' : 'maintain';
  if (g.type === 'maintain') g.rate_pct = 0;
  return g;
}

// Rate labels shown on the goal slider. MacroFactor's "green range" isn't
// published; these bands are an estimate around its 0.5%/week "Standard".
export function rateBand(type, pct) {
  const a = Math.abs(pct);
  if (type === 'gain') {
    if (a < 0.15) return { label: 'Slow', ok: true };
    if (a <= 0.35) return { label: 'Standard (recommended)', ok: true };
    if (a <= 0.6) return { label: 'Fast', ok: true };
    return { label: 'Very fast: mostly fat gain', ok: false };
  }
  if (a < 0.35) return { label: 'Relaxed', ok: true };
  if (a <= 0.75) return { label: 'Standard (recommended)', ok: true };
  if (a <= 1.0) return { label: 'Aggressive', ok: true };
  return { label: 'Very aggressive: more muscle loss', ok: false };
}

// kg per week the goal asks for at a given weight.
export function weeklyKg(goal, weight) {
  return ((goal?.rate_pct || 0) / 100) * weight;
}

// Daily surplus (+) or deficit (-) the goal needs at this trend weight.
export function goalDelta(goal, trend) {
  const g = normalizeGoal(goal);
  if (!g || !trend) return 0;
  if (g.type === 'maintain') {
    const diff = g.weight_kg - trend;
    if (Math.abs(diff) <= MAINTAIN_BAND_KG) return 0;
    return Math.sign(diff) * (MAINTAIN_NUDGE_PCT / 100) * trend * TISSUE_KCAL_PER_KG / 7;
  }
  // Once the goal weight is reached, stop pushing further.
  if ((g.type === 'lose' && trend <= g.weight_kg) || (g.type === 'gain' && trend >= g.weight_kg)) return 0;
  return weeklyKg(g, trend) * TISSUE_KCAL_PER_KG / 7;
}

// Average daily calorie budget before any floor.
export function averageBudget(expenditure, goal, trend) {
  return expenditure + goalDelta(goal, trend);
}

// Projected date the goal weight is reached, with the rate as % of body
// weight (so it slows as weight changes). null for maintain or wrong way.
export function projectedEnd(goal, trend, from) {
  const g = normalizeGoal(goal);
  if (!g || g.type === 'maintain' || !trend || !g.rate_pct) return null;
  const r = g.rate_pct / 100;
  const ratio = g.weight_kg / trend;
  if ((r < 0 && ratio >= 1) || (r > 0 && ratio <= 1)) return null;
  const weeks = Math.log(ratio) / Math.log(1 + r);
  if (!Number.isFinite(weeks) || weeks < 0 || weeks > 520) return null;
  return addDays(from, Math.round(weeks * 7));
}

// Share of the way from the start weight to the goal weight (0..1).
export function goalProgress(goal, trend) {
  const g = normalizeGoal(goal);
  if (!g || !trend || !g.start_weight_kg) return null;
  if (g.type === 'maintain') return null;
  const total = g.weight_kg - g.start_weight_kg;
  if (Math.abs(total) < 1e-9) return 1;
  return Math.max(0, Math.min(1, (trend - g.start_weight_kg) / total));
}

// ---------------------------------------------------------------------------
// Trend weight for goals
// ---------------------------------------------------------------------------

// MacroFactor's own trend (from the import) where it exists, continued with
// the app's smoothing for weigh-ins after it. MacroFactor's trend fills
// gaps using later weigh-ins, which the expenditure formula must not do, so
// this is only used for goals and display, never for expenditure.
// mfTrend: { date: kg } or null. weights: { date: kg }.
export function displayTrend(mfTrend, weights, date) {
  let seedDate = null, t = null;
  if (mfTrend) {
    for (const [d, kg] of Object.entries(mfTrend)) if (d <= date && kg && (!seedDate || d > seedDate)) { seedDate = d; t = kg; }
  }
  const later = Object.entries(weights || {}).filter(([d]) => (!seedDate || d > seedDate) && d <= date).sort((a, b) => a[0].localeCompare(b[0]));
  for (const [, kg] of later) t = t === null ? kg : t + TREND_ALPHA * (kg - t);
  return t;
}

// ---------------------------------------------------------------------------
// Programs
// ---------------------------------------------------------------------------

export function fatFloor(heightCm) {
  if (!heightCm || heightCm < 150) return 30;
  return (heightCm - 150) * 0.5 + 30;
}

export function proteinPerKg(prefs) {
  const base = PROTEIN[prefs?.protein]?.gkg ?? PROTEIN.moderate.gkg;
  return base * (TRAINING[prefs?.training]?.factor ?? 1);
}

// Splits a day's calories into protein, fat and carbs (grams, rounded).
// diet: a DIETS key, or { carbShare } for collaborative programs.
export function splitMacros(kcalDay, proteinG, diet, { fatMin = 0 } = {}) {
  const rest = Math.max(0, kcalDay - 4 * proteinG);
  let fat, carbs;
  if (typeof diet === 'object' && diet !== null) {
    const share = Math.max(0, Math.min(1, diet.carbShare ?? 0.5));
    carbs = (rest * share) / 4;
    fat = (rest * (1 - share)) / 9;
  } else if (diet === 'low_carb') {
    carbs = Math.min((LOW_CARB_SHARE * kcalDay) / 4, LOW_CARB_MAX_G, rest / 4);
    fat = (rest - 4 * carbs) / 9;
  } else if (diet === 'keto') {
    carbs = Math.min(KETO_CARBS_G, rest / 4);
    fat = (rest - 4 * carbs) / 9;
  } else {
    fat = ((diet === 'low_fat' ? LOW_FAT_SHARE : BALANCED_FAT_SHARE) * kcalDay) / 9;
    carbs = (rest - 9 * fat) / 4;
  }
  if (fat < fatMin) {
    // Keep fat at its minimum; carbs give way.
    fat = fatMin;
    carbs = (rest - 9 * fat) / 4;
  }
  return {
    energy_kcal: Math.round(kcalDay),
    protein_g: Math.round(proteinG),
    fat_g: Math.round(Math.max(0, fat)),
    carbs_g: Math.round(Math.max(0, carbs)),
  };
}

// Daily calories for the week (Monday first), keeping the weekly total.
// highDays: weekday indexes that get `shift` more than the average.
export function weekCalories(avg, { highDays = [], shift = 0, floor = 0 } = {}) {
  const h = new Set(highDays.filter(i => i >= 0 && i < 7));
  const base = Math.max(avg, floor);
  if (!h.size || h.size === 7 || !shift) return Array(7).fill(Math.round(base));
  let s = shift;
  let high, low;
  for (;;) {
    high = base * (1 + s);
    low = (7 * base - h.size * high) / (7 - h.size);
    if (low >= floor || s <= 0.001) break;
    s /= 2; // shrink the shift rather than break the floor
  }
  const days = Array.from({ length: 7 }, (_, i) => Math.round(h.has(i) ? high : low));
  // Rounding: keep the weekly total exact.
  const diff = Math.round(7 * base) - days.reduce((a, b) => a + b, 0);
  const fix = days.findIndex((_, i) => !h.has(i));
  days[fix] += diff;
  return days;
}

// Builds a program. Returns { style, prefs, expenditure_basis, avg_kcal,
// floor_applied, protein_gkg, days: [7 × {energy_kcal, protein_g, fat_g, carbs_g}] }.
// ctx: { expenditure, goal, trend, heightCm }
export function buildProgram(style, prefs, ctx) {
  const { expenditure, goal, trend, heightCm } = ctx;
  if (style === 'manual') {
    return { style, prefs: {}, expenditure_basis: expenditure ?? null, avg_kcal: avgOf(prefs.days), days: prefs.days.map(d => ({ ...d })) };
  }
  const raw = averageBudget(expenditure, goal, trend);
  if (style === 'collaborative') {
    const kcals = weekCalories(raw, { highDays: prefs.highDays || [], shift: prefs.shift || 0 });
    const days = kcals.map((k, i) => splitMacros(k, prefs.protein_g, { carbShare: prefs.carbShares?.[i] ?? prefs.carbShare ?? 0.5 }));
    return { style, prefs: { ...prefs }, expenditure_basis: expenditure, avg_kcal: Math.round(raw), floor_applied: false, days };
  }
  // Coached
  const floor = FLOORS[prefs.floor]?.kcal ?? FLOORS.standard.kcal;
  const gkg = proteinPerKg(prefs);
  const protein = gkg * trend;
  const kcals = weekCalories(raw, { highDays: prefs.distribution === 'shift' ? prefs.highDays || [] : [], shift: COACHED_SHIFT, floor });
  const fatMin = fatFloor(heightCm);
  const days = kcals.map(k => splitMacros(k, protein, prefs.diet || 'balanced', { fatMin }));
  return {
    style, prefs: { ...prefs }, expenditure_basis: expenditure,
    avg_kcal: Math.round(Math.max(raw, floor)), floor_applied: raw < floor, protein_gkg: gkg, fat_min_g: Math.round(fatMin), days,
  };
}

export function avgOf(days) {
  return days?.length ? Math.round(days.reduce((s, d) => s + (d.energy_kcal || 0), 0) / days.length) : null;
}

// What a weekly check-in proposes. Goal changes apply in full; the
// expenditure part moves only CHECKIN_SMOOTHING of the way. Manual
// programs never change.
export function checkinProposal(program, ctx) {
  if (!program || program.style === 'manual') return null;
  const old = program.expenditure_basis ?? ctx.expenditure;
  const basis = old + CHECKIN_SMOOTHING * (ctx.expenditure - old);
  return buildProgram(program.style, program.prefs, { ...ctx, expenditure: basis });
}

// ---------------------------------------------------------------------------
// Check-in schedule
// ---------------------------------------------------------------------------

// checkin: { day: 0..6, last_date }. Returns { next, daysLeft, due }.
export function nextCheckin(checkin, program, today) {
  if (!program || program.style === 'manual') return null;
  const day = checkin?.day ?? weekdayIndex(program.created || today);
  const base = checkin?.last_date || program.created || today;
  let next = addDays(base, 1);
  while (weekdayIndex(next) !== day) next = addDays(next, 1);
  const daysLeft = daysBetween(today, next);
  return { next, daysLeft, due: daysLeft <= 0 };
}

// ---------------------------------------------------------------------------
// Targets for a given day
// ---------------------------------------------------------------------------

// The program in effect on `date` (current or an earlier one), else null.
export function programOn(doc, date) {
  const all = [doc?.program, ...(doc?.program_history || [])].filter(p => p?.days?.length === 7);
  return all.filter(p => !p.from || p.from <= date).sort((a, b) => (b.from || '').localeCompare(a.from || ''))[0] || null;
}

// Calorie and macro targets for a day: the program's weekday targets, with
// fiber, sodium and anything else from the fixed targets.
export function targetsFor(doc, date) {
  const base = { ...(doc?.goals || {}) };
  const p = programOn(doc, date);
  if (!p) return base;
  return { ...base, ...p.days[weekdayIndex(date)] };
}

export { r1 };
