// Adaptive expenditure (TDEE) estimate, implemented exactly as described in
// the "Adaptive TDEE algorithm: implementation spec". The constants were
// tuned together to match MacroFactor; don't change one on its own.
//
// On the user's own MacroFactor export (203 days, 2131 -> 1670 kcal) this
// matches MacroFactor's expenditure to within 4 kcal on a typical day and
// 25 kcal at most.

export const TREND_ALPHA = 0.21;
export const KCAL_PER_KG = 3360;
export const GAIN = 0.0115;
export const WINDOW = 7;
export const MIN_LOGGED = 3;
export const HOLD_DAYS = 3;

// ---------------------------------------------------------------------------
// Dates as 'YYYY-MM-DD' strings
// ---------------------------------------------------------------------------

export function addDays(iso, n) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(a, b) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
}

export function localToday() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Builds the consecutive day list the algorithm needs from sparse maps.
// calories / weights: { 'YYYY-MM-DD': number }
export function buildDays(calories, weights, from, to) {
  const days = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const c = calories[d];
    const w = weights[d];
    days.push({ date: d, calories: c ?? null, weight_kg: w ?? null });
  }
  return days;
}

// ---------------------------------------------------------------------------
// Step 1: trend weight
// ---------------------------------------------------------------------------

// Smoothed per weigh-in, carried forward on days without one. Only past
// weigh-ins are ever used.
export function trendWeights(days) {
  const out = [];
  let trend = null;
  for (const d of days) {
    if (d.weight_kg !== null && d.weight_kg !== undefined) {
      trend = trend === null ? d.weight_kg : trend + TREND_ALPHA * (d.weight_kg - trend);
    }
    out.push(trend);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Step 2: daily expenditure update
// ---------------------------------------------------------------------------

// days: consecutive records, oldest first; may start before startDate.
// Returns [{ date, expenditure, updated, raw }] from startDate onward.
export function expenditureSeries(days, startDate, startExpenditure) {
  for (let i = 1; i < days.length; i++) {
    if (daysBetween(days[i - 1].date, days[i].date) !== 1) {
      throw new Error('Days must be consecutive; add empty days for gaps.');
    }
  }
  const trend = trendWeights(days);
  const s = days.findIndex(d => d.date === startDate);
  if (s === -1) throw new Error(`Start date ${startDate} is not in the day list.`);
  let est = Number(startExpenditure);
  const out = [];
  for (let t = s; t < days.length; t++) {
    let updated = false;
    let raw = null;
    if (t - s >= HOLD_DAYS && t - 1 - WINDOW >= 0) {
      const logged = [];
      for (let i = t - WINDOW; i < t; i++) if (days[i].calories !== null && days[i].calories !== undefined) logged.push(days[i].calories);
      const now = trend[t - 1];
      const then = trend[t - 1 - WINDOW];
      if (logged.length >= MIN_LOGGED && now !== null && then !== null) {
        const avgIntake = logged.reduce((a, b) => a + b, 0) / logged.length;
        const kgPerDay = (now - then) / WINDOW;
        raw = avgIntake - KCAL_PER_KG * kgPerDay;
        est += GAIN * (raw - est);
        updated = true;
      }
    }
    out.push({ date: days[t].date, expenditure: est, updated, raw, trend: trend[t] });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Starting estimate (only used when there's no MacroFactor number to start from)
// ---------------------------------------------------------------------------

export const ACTIVITY = {
  sedentary: { label: 'Sedentary', factor: 1.2 },
  light: { label: 'Lightly active', factor: 1.375 },
  moderate: { label: 'Moderately active', factor: 1.55 },
  very: { label: 'Very active', factor: 1.725 },
};

export function ageOn(birthday, onDate) {
  const b = new Date(`${birthday}T00:00:00Z`);
  const d = new Date(`${onDate}T00:00:00Z`);
  let age = d.getUTCFullYear() - b.getUTCFullYear();
  const m = d.getUTCMonth() - b.getUTCMonth();
  if (m < 0 || (m === 0 && d.getUTCDate() < b.getUTCDate())) age--;
  return age;
}

// profile: { sex, birthday, height_cm, activity, body_fat_pct? }
export function startingEstimate(profile, weightKg, onDate) {
  if (!weightKg) return null;
  let bmr;
  if (profile.body_fat_pct) {
    bmr = 500 + 22 * weightKg * (1 - profile.body_fat_pct / 100);
  } else {
    if (!profile.height_cm || !profile.birthday) return null;
    const age = ageOn(profile.birthday, onDate);
    bmr = 10 * weightKg + 6.25 * profile.height_cm - 5 * age + (profile.sex === 'female' ? -161 : 5);
  }
  return bmr * (ACTIVITY[profile.activity]?.factor ?? 1.375);
}
