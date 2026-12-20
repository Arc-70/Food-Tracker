// Diary (today), adding food, weigh-ins, insights, and the tracker's settings.

import { NUTRIENT_BY_KEY, emptyDraft } from './schema.js';
import * as db from './store.js';
import { state, scheduleSync, updateStatusUI } from './ctx.js';
import { $, $$, esc, toast, freshView, niceDate, kcal, round, inputVal, navGuard } from './ui.js';
import {
  monthOf, getDay, liveEntries, dayTotals, entryFromFood, quickEntry, reamount, nowIso, weightWarning, entryHour, clockNow,
} from './diary.js';
import { computeExpenditure, suspiciousDays, recentAverage } from './insights.js';
import { addDays, localToday, ACTIVITY, trendWeights } from './expenditure.js';
import { search, listSources } from './sources.js';
import { THAI_FCD_URL } from './databases.js';
import { offProduct, offToDraft } from './off.js';
import { timeChart } from './charts.js';
import { readXlsx } from './xlsx.js';
import { importMacroFactor } from './mfimport.js';
import { targetsFor, displayTrend } from './strategy.js';

const GOAL_KEYS = ['energy_kcal', 'protein_g', 'fat_g', 'carbs_g', 'fiber_g', 'sodium_mg'];
const num = v => { const n = parseFloat(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? n : null; };

export async function profileDoc() { return (await db.getDoc('profile')) || { profile: {}, goals: {}, expenditure_start: null }; }

export async function expenditureNow() {
  const months = await db.allMonths();
  const doc = await profileDoc();
  return { result: computeExpenditure(months, doc), months, doc };
}

function fmtAmount(e) {
  if (e.serving) return `${round(e.serving.qty, 2)} × ${esc(e.serving.label)} (${round(e.grams, 1)} g)`;
  if (e.grams) return `${round(e.grams, 1)} g`;
  return e.source === 'import' ? 'imported total' : 'quick add';
}

// ---------------------------------------------------------------------------
// Day screen
// ---------------------------------------------------------------------------

const HOUR_LABEL = h => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
const weekStart = date => { const d = new Date(`${date}T12:00:00`); return addDays(date, -((d.getDay() + 6) % 7)); };
const WD = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];

// Ring showing calories eaten against the target.
function ring(frac, color = 'var(--c-kcal)') {
  const r = 17; const c = 2 * Math.PI * r;
  const f = Math.max(0, Math.min(1, frac || 0));
  return `<svg class="ring" viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="${r}" class="ring-bg"/>${f ? `<circle cx="20" cy="20" r="${r}" stroke="${color}" stroke-dasharray="${(c * f).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 20 20)"/>` : ''}</svg>`;
}

export async function daysData(dates) {
  const byMonth = new Map();
  for (const d of dates) if (!byMonth.has(monthOf(d))) byMonth.set(monthOf(d), await db.getMonth(monthOf(d)));
  return dates.map(d => ({ date: d, day: getDay(byMonth.get(monthOf(d)), d) }));
}

export const MACROS = [
  { key: 'energy_kcal', short: '', unit: 'kcal', color: 'var(--c-kcal)', label: 'Calories' },
  { key: 'protein_g', short: 'P', unit: 'g', color: 'var(--c-pro)', label: 'Protein' },
  { key: 'fat_g', short: 'F', unit: 'g', color: 'var(--c-fat)', label: 'Fat' },
  { key: 'carbs_g', short: 'C', unit: 'g', color: 'var(--c-carb)', label: 'Carbs' },
];

export async function renderDay(date = localToday()) {
  const stale = navGuard();
  const today = localToday();
  const start = weekStart(date);
  const week = await daysData(Array.from({ length: 7 }, (_, i) => addDays(start, i)));
  const day = week.find(w => w.date === date).day;
  const doc = await profileDoc();
  const goals = targetsFor(doc, date);
  if (stale()) return;
  const root = freshView();
  const entries = liveEntries(day);
  const { totals, missing } = dayTotals(day);
  const weight = day.weight?.kg ?? null;

  const byHour = new Map();
  const loose = [];
  for (const e of entries) {
    const h = entryHour(e, date);
    if (h === null || Number.isNaN(h)) loose.push(e);
    else { if (!byHour.has(h)) byHour.set(h, []); byHour.get(h).push(e); }
  }
  const hours = [];
  for (let h = 0; h < 24; h++) if (h >= 6 || byHour.has(h)) hours.push(h);

  const entryRow = e => `
    <a class="tl-entry" href="#/entry/${date}/${encodeURIComponent(e.id)}">
      <div class="grow"><div class="tl-name">${esc(e.name)}</div>
        <div class="muted tiny">${fmtAmount(e)}${e.time ? ` · ${esc(e.time)}` : ''}</div>
        <div class="pfc tiny"><span style="--c:var(--c-pro)">P ${round(e.nutrients.protein_g, 1) ?? '—'}</span><span style="--c:var(--c-fat)">F ${round(e.nutrients.fat_g, 1) ?? '—'}</span><span style="--c:var(--c-carb)">C ${round(e.nutrients.carbs_g, 1) ?? '—'}</span></div></div>
      <div class="entry-kcal">${kcal(e.nutrients.energy_kcal)}<div class="muted tiny">kcal</div></div>
    </a>`;

  root.innerHTML = `
    <header class="page-head">
      <h1>${date === today ? 'Today' : esc(niceDate(date))}</h1>
      <div class="row gap">
        ${date !== today ? `<a class="icon-btn" href="#/today" aria-label="Go to today">Today</a>` : ''}
        <label class="icon-btn" aria-label="Pick a date"><svg viewBox="0 0 24 24"><rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/></svg><input type="date" id="pick-date" value="${date}" max="${today}"></label>
      </div>
    </header>

    <div class="week-strip">
      <a class="week-arrow" href="#/day/${addDays(start, -7)}" aria-label="Previous week">‹</a>
      ${week.map(({ date: d, day: wd }, i) => {
        const t = dayTotals(wd).totals.energy_kcal;
        const future = d > today;
        return `<a class="wday ${d === date ? 'on' : ''} ${d === today ? 'today' : ''} ${future ? 'future' : ''}" ${future ? '' : `href="#/day/${d}"`}>
          ${(g => ring(g ? t / g : 0))(targetsFor(doc, d).energy_kcal)}
          <span class="wday-n">${Number(d.slice(8))}</span><span class="wday-w">${WD[i]}</span>
          ${liveEntries(wd).length ? '<i class="dot"></i>' : ''}
        </a>`;
      }).join('')}
      ${addDays(start, 7) <= today ? `<a class="week-arrow" href="#/day/${addDays(start, 7)}" aria-label="Next week">›</a>` : '<span class="week-arrow"></span>'}
    </div>

    <div class="macro-sum">
      ${MACROS.map(m => {
        const v = totals[m.key]; const g = goals[m.key];
        return `<div><div class="ms-val">${m.short ? `<b style="color:${m.color}">${m.short}</b> ` : '<span class="flame" style="color:var(--c-kcal)">kcal</span> '}${m.unit === 'kcal' ? kcal(v) : round(v, 0)}${g ? `<span class="muted"> / ${m.unit === 'kcal' ? kcal(g) : g}</span>` : ''}</div>
          <div class="meter thin"><span style="width:${g ? Math.min(100, (v / g) * 100) : 0}%;background:${m.color}"></span></div></div>`;
      }).join('')}
    </div>
    ${!goals.energy_kcal ? '<p class="muted small center">Set your targets in <a href="#/strategy">Strategy</a>.</p>' : ''}

    <div class="day-chips">
      <button class="chip" id="weigh">${weight === null ? 'Weigh in' : `Weight ${weight.toFixed(1)} kg`}</button>
      ${entries.length ? `<label class="chip check-chip"><input type="checkbox" id="partial" ${day.partial?.value ? 'checked' : ''}> Not fully logged</label>` : ''}
      ${!entries.length && date <= today ? `<label class="chip check-chip"><input type="checkbox" id="fasted" ${day.fasted?.value ? 'checked' : ''}> Fasted (0 kcal)</label>` : ''}
    </div>
    <p class="muted tiny fs-line">${GOAL_KEYS.slice(4).map(k => `${NUTRIENT_BY_KEY[k].label} ${NUTRIENT_BY_KEY[k].unit === 'mg' ? kcal(totals[k]) : round(totals[k], 1)}${goals[k] ? `/${goals[k]}` : ''} ${NUTRIENT_BY_KEY[k].unit}${missing.has(k) && entries.length ? '*' : ''}`).join(' · ')}</p>

    <div class="timeline">
      ${loose.length ? `<div class="tl-hour"><span class="hour-pill">${loose.every(e => e.source === 'import') ? 'Day total' : 'Any time'}</span></div><div class="tl-group">${loose.map(entryRow).join('')}</div>` : ''}
      ${hours.map(h => `
        <div class="tl-hour"><span class="hour-pill">${HOUR_LABEL(h)}</span><a class="hour-add" href="#/add/${date}/${String(h).padStart(2, '0')}" aria-label="Add food at ${HOUR_LABEL(h)}">+</a></div>
        ${byHour.has(h) ? `<div class="tl-group">${byHour.get(h).map(entryRow).join('')}</div>` : ''}`).join('')}
    </div>
    ${missing.size && entries.length ? '<p class="muted tiny">* some foods have no value for this.</p>' : ''}

    <a class="search-bar" href="#/add/${date}">
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4 4"/></svg>
      <span class="grow">Search for a food</span>
      <span class="sb-scan" id="sb-scan" aria-label="Scan barcode"><svg viewBox="0 0 24 24"><path d="M4 8V5h3M17 5h3v3M20 16v3h-3M7 19H4v-3M8 9v6M11 9v6M14 9v6M17 9v6"/></svg></span>
    </a>
    <dialog id="weigh-sheet" class="sheet"></dialog>
  `;

  $('#pick-date').onchange = e => { if (e.target.value) location.hash = `#/day/${e.target.value}`; };
  $('#sb-scan').onclick = ev => { ev.preventDefault(); addState.scanOnOpen = true; location.hash = `#/add/${date}`; };
  $('#weigh').onclick = () => openWeighIn(date, weight, () => renderDay(date));
  $('#partial')?.addEventListener('change', async ev => {
    const value = ev.target.checked;
    await db.updateMonth(monthOf(date), m => { m.days[date].partial = { value, updated_at: nowIso() }; return m; });
    toast(value ? 'Left out of the expenditure estimate' : 'Counted in the expenditure estimate');
  });
  $('#fasted')?.addEventListener('change', async ev => {
    const value = ev.target.checked;
    await db.updateMonth(monthOf(date), m => { (m.days[date] ||= { entries: {}, weight: null, partial: null }).fasted = { value, updated_at: nowIso() }; return m; });
    toast(value ? 'Counted as a 0 kcal day' : 'Unlogged: left out of the estimate');
  });
  // Start the timeline near now (or the first entry) instead of at 6 AM.
  const focusHour = date === today ? new Date().getHours() - 1 : [...byHour.keys()][0];
  const pill = [...document.querySelectorAll('.tl-hour')].find(el => el.querySelector('.hour-add')?.getAttribute('href')?.endsWith(`/${String(Math.max(6, focusHour ?? 6)).padStart(2, '0')}`));
  if (pill && (focusHour ?? 0) > 8) setTimeout(() => pill.scrollIntoView({ block: 'start' }), 0);
}

// Weigh-in sheet, used from the food log, the dashboard and the + menu.
export function openWeighIn(date, current, after) {
  const dlg = $('#weigh-sheet') || $('#plus-sheet');
  dlg.innerHTML = `
    <form method="dialog">
      <h2>Weigh-in</h2>
      <p class="muted small">${date === localToday() ? 'Today' : esc(niceDate(date))}. Weigh yourself at the same time each day for the steadiest trend.</p>
      <div class="row gap center-v">
        <input id="weight" class="grow big-input" inputmode="decimal" value="${inputVal(current)}" placeholder="kg" aria-label="Weight in kg" autofocus>
        <span class="muted">kg</span>
      </div>
      <div class="row gap" style="margin-top:12px">
        ${current !== null && current !== undefined ? '<button class="btn danger-outline" value="delete" id="del-weight">Remove</button>' : ''}
        <button class="btn" value="cancel">Cancel</button>
        <button class="btn primary grow" value="ok" id="save-weight">Save</button>
      </div>
    </form>`;
  dlg.onclose = async () => {
    if (dlg.returnValue === 'delete') {
      await db.updateMonth(monthOf(date), m => { (m.days[date] ||= { entries: {}, weight: null, partial: null }).weight = { kg: null, updated_at: nowIso() }; return m; });
      after?.();
      return;
    }
    if (dlg.returnValue !== 'ok') return;
    const kg = num($('#weight', dlg).value);
    const trend = await trendBefore(date);
    const warn = weightWarning(kg, trend);
    if (warn && (!kg || kg <= 0)) { toast(warn); return; }
    if (warn && !confirm(`${warn}\n\nSave ${kg} kg anyway?`)) return;
    await db.updateMonth(monthOf(date), m => {
      const d = (m.days[date] ||= { entries: {}, weight: null, partial: null });
      d.weight = { kg, updated_at: nowIso() };
      return m;
    });
    toast('Weight saved');
    after?.();
  };
  dlg.returnValue = '';
  dlg.showModal();
}

export async function trendBefore(date) {
  const months = await db.allMonths();
  const weights = [];
  for (const m of months) for (const [d, day] of Object.entries(m.days)) if (d < date && day.weight?.kg) weights.push([d, day.weight.kg]);
  const mf = await db.getDoc('mfHistory');
  return displayTrend(mf?.trend, Object.fromEntries(weights), addDays(date, -1));
}

// ---------------------------------------------------------------------------
// Adding food
// ---------------------------------------------------------------------------

let addState = { q: '', only: null, hour: null, scanOnOpen: false };
export function requestBarcodeScan() { addState.scanOnOpen = true; }
export function setAddQuery(q) { addState = { q, only: null, hour: null, scanOnOpen: false }; }

// Time a new entry gets: the hour picked on the food log, else now (today) or noon.
function defaultTime(date) {
  if (addState.hour !== null && addState.hour !== undefined) return `${String(addState.hour).padStart(2, '0')}:00`;
  return date === localToday() ? clockNow() : '12:00';
}

async function recentFoods() {
  const months = (await db.allMonths()).slice(-2);
  const seen = new Map();
  for (const m of months.reverse()) {
    for (const [, day] of Object.entries(m.days).sort((a, b) => b[0].localeCompare(a[0]))) {
      for (const e of liveEntries(day).reverse()) {
        if (!e.per100g) continue;
        const key = e.food_id || e.name;
        if (seen.has(key)) continue;
        const food = e.food_id && !String(e.food_id).includes(':') ? await db.getFood(e.food_id) : null;
        seen.set(key, {
          key: `recent:${key}`, source: e.source, sourceLabel: 'Recent', id: e.food_id, name: e.name, brand: e.brand,
          per100g: food?.per100g || e.per100g, servings: food?.servings || (e.serving ? [{ label: e.serving.label, grams: e.serving.grams }] : []),
          lastGrams: e.grams, lastServing: e.serving,
        });
      }
    }
  }
  return [...seen.values()].slice(0, 25);
}

export async function renderAdd(date, hour = null) {
  const stale = navGuard();
  addState.hour = hour === null || hour === undefined ? null : Number(hour);
  const root = freshView();
  const srcs = [];
  for (const s of listSources()) srcs.push({ ...s, ok: await s.available() });
  if (stale()) return;
  root.innerHTML = `
    <a href="#/day/${date}" class="back">‹ ${date === localToday() ? 'Today' : esc(niceDate(date))}</a>
    <h1>Add food${addState.hour !== null ? ` <span class="muted small">at ${defaultTime(date)}</span>` : ''}</h1>
    <input type="search" id="q" placeholder="Search foods or type a barcode" value="${esc(addState.q)}" autocomplete="off">
    <div class="chips">
      <button class="chip ${!addState.only ? 'on' : ''}" data-only="">All</button>
      ${srcs.map(s => `<button class="chip ${addState.only === s.name ? 'on' : ''}" data-only="${s.name}" ${s.ok ? '' : 'disabled title="Not set up"'}>${esc(s.label)}</button>`).join('')}
    </div>
    <div class="row gap"><button class="btn small" id="barcode-btn">Scan barcode</button><a class="btn small" href="#/quick/${date}">Quick add</a><a class="btn small" href="#/scan">Scan a label</a></div>
    <div id="results" class="results-list"></div>
    <p class="muted small">Not here? Look it up in the <a href="${THAI_FCD_URL}" target="_blank" rel="noopener">Thai Food Composition Database</a> (opens its website), then <a href="#/new">enter it by hand</a> per 100 g. It's saved to My foods for next time.</p>
    <dialog id="amount" class="sheet"></dialog>
    <dialog id="barcode" class="sheet"></dialog>
  `;
  let lastRun = 0;
  const run = async ({ open = true } = {}) => {
    const mine = ++lastRun;
    const el = $('#results');
    if (!addState.q.trim()) {
      const recent = await recentFoods();
      if (mine !== lastRun || stale()) return;
      el.innerHTML = recent.length ? `<h2 class="small muted">Recent</h2>${resultList(recent)}` : '<p class="muted">Search your foods and the food databases, or scan a label.</p>';
      bindResults(el, recent, date);
      return;
    }
    const q = addState.q.trim();
    el.innerHTML = '<p class="muted"><span class="spinner"></span> Searching…</p>';
    if (isBarcode(q)) {
      const found = await lookupBarcode(q);
      if (mine !== lastRun || stale()) return;
      showBarcodeResult(el, q, found, date, open);
      return;
    }
    const { results, errors } = await search(q, addState.only);
    if (mine !== lastRun || stale()) return;
    el.innerHTML = (errors.length ? `<div class="banner warn small">${errors.map(esc).join('<br>')}</div>` : '') +
      (results.length ? resultList(results) : '<p class="muted">No matches.</p>') +
      (addState.only ? '' : `<button class="btn small" id="off-more">Search Open Food Facts for “${esc(q)}”</button>`);
    bindResults(el, results, date);
    const more = $('#off-more', el);
    if (more) more.onclick = () => { addState.only = 'off'; renderAdd(date); };
  };
  let t;
  // Open Food Facts allows about 10 searches a minute, so wait for a pause in typing.
  $('#q').oninput = e => { addState.q = e.target.value; clearTimeout(t); t = setTimeout(() => run(), addState.only === 'off' ? 900 : 250); };
  $('#barcode-btn').onclick = () => openBarcodeScanner(code => { addState.q = code; $('#q').value = code; run(); });
  $$('[data-only]').forEach(b => { b.onclick = () => { addState.only = b.dataset.only || null; renderAdd(date); }; });
  run({ open: false }); // coming back to this screen shouldn't pop a food open
  if (addState.scanOnOpen) { addState.scanOnOpen = false; $('#barcode-btn').click(); }
}

// ---------------------------------------------------------------------------
// Barcodes: your own foods first, then Open Food Facts.
// ---------------------------------------------------------------------------

const isBarcode = q => /^\d{8,14}$/.test(q);

async function lookupBarcode(code) {
  const own = (await db.allFoods()).find(f => f.barcode === code);
  if (own) {
    return { food: { key: `mine:${own.id}`, source: 'mine', sourceLabel: 'My foods', id: own.id, name: own.name, brand: own.brand, per100g: own.per100g, servings: own.servings || [] } };
  }
  try {
    const r = await offProduct(code);
    if (!r) return { notFound: true };
    if (r.per100g.energy_kcal === null) return { noNutrition: r };
    return { food: r };
  } catch (e) {
    return { error: e.message || 'No connection' };
  }
}

function showBarcodeResult(el, code, found, date, open) {
  const scanLabel = '<a class="btn small" href="#/scan">Scan the label instead</a>';
  if (found.food) {
    el.innerHTML = `<h2 class="small muted">Barcode ${esc(code)}</h2>${resultList([found.food])}`;
    bindResults(el, [found.food], date);
    if (open) openAmount(found.food, date);
  } else if (found.noNutrition) {
    el.innerHTML = `<p>Open Food Facts knows <b>${esc(found.noNutrition.name)}</b>${found.noNutrition.brand ? ` (${esc(found.noNutrition.brand)})` : ''} but has no nutrition values for it.</p>${scanLabel}`;
  } else if (found.notFound) {
    el.innerHTML = `<p>Barcode ${esc(code)} isn't in your foods or Open Food Facts.</p>${scanLabel}`;
  } else {
    el.innerHTML = `<div class="banner warn small">Couldn't reach Open Food Facts: ${esc(found.error)}</div>`;
  }
}

// Live camera scanning uses the browser's barcode reader (Chrome on Android
// has one). Without it, or without camera access, you type the number.
function openBarcodeScanner(onCode) {
  const dlg = $('#barcode');
  const canScan = 'BarcodeDetector' in window && navigator.mediaDevices?.getUserMedia;
  let stream = null;
  let timer = null;
  let done = false;
  const stop = () => { done = true; clearTimeout(timer); stream?.getTracks().forEach(t => t.stop()); stream = null; };
  const finish = code => { if (done) return; stop(); dlg.close(); onCode(code); };
  dlg.innerHTML = `
    <form method="dialog">
      <h2>Scan barcode</h2>
      ${canScan ? '<video id="bc-video" playsinline muted></video><p class="muted small" id="bc-msg">Point the camera at the barcode.</p>' : '<p class="muted small">This browser can\'t read barcodes from the camera. Type the number under the barcode.</p>'}
      <div class="row gap">
        <input id="bc-code" class="grow" inputmode="numeric" placeholder="Barcode number" autocomplete="off">
        <button class="btn" id="bc-go" value="go">Look up</button>
      </div>
      <div class="row gap"><button class="btn grow" value="cancel">Cancel</button></div>
    </form>`;
  dlg.onclose = () => {
    stop();
    const code = $('#bc-code', dlg).value.replace(/\D/g, '');
    if (dlg.returnValue === 'go' && isBarcode(code)) onCode(code);
  };
  dlg.showModal();
  if (!canScan) { $('#bc-code', dlg).focus(); return; }
  (async () => {
    try {
      const detector = new window.BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e'] });
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      if (done) { stop(); return; }
      const video = $('#bc-video', dlg);
      video.srcObject = stream;
      await video.play();
      const tick = async () => {
        if (done) return;
        try {
          const codes = await detector.detect(video);
          const hit = codes.map(c => c.rawValue.replace(/\D/g, '')).find(isBarcode);
          if (hit) { finish(hit); return; }
        } catch { /* frame not ready */ }
        timer = setTimeout(tick, 200);
      };
      tick();
    } catch (e) {
      const msg = $('#bc-msg', dlg);
      if (msg) msg.textContent = `Camera not available (${e.name === 'NotAllowedError' ? 'permission denied' : e.message}). Type the number instead.`;
      $('#bc-video', dlg)?.remove();
    }
  })();
}

function resultList(items) {
  return items.map((r, i) => `
    <button class="result" data-i="${i}">
      <div class="grow"><div>${esc(r.name)}</div><div class="muted tiny">${esc([r.brand, r.subtitle, r.sourceLabel].filter(Boolean).join(' · '))}</div></div>
      <div class="entry-kcal">${kcal(r.per100g?.energy_kcal)}<div class="muted tiny">/100 g</div></div>
    </button>`).join('');
}

function bindResults(el, items, date) {
  $$('.result', el).forEach(b => { b.onclick = () => openAmount(items[+b.dataset.i], date); });
}

// Amount picker, used for adding and for editing an entry.
function openAmount(food, date, existing = null) {
  const dlg = $('#amount');
  const servings = [{ label: 'g', grams: 1 }, ...(food.servings || []).filter(s => s.grams > 0)];
  let unit = 0;
  let qty = 100;
  const prev = existing || (food.lastGrams ? { grams: food.lastGrams, serving: food.lastServing } : null);
  if (prev?.serving) {
    const i = servings.findIndex(s => s.label === prev.serving.label);
    if (i > 0) { unit = i; qty = prev.serving.qty; }
  } else if (prev?.grams) qty = prev.grams;
  else if (servings.length > 1) { unit = 1; qty = 1; }
  let time = existing?.time || defaultTime(date);

  const draw = () => {
    const grams = qty * servings[unit].grams;
    const p = food.per100g || {};
    const at = k => (p[k] === null || p[k] === undefined ? null : (p[k] * grams) / 100);
    dlg.innerHTML = `
      <form method="dialog">
        <h2>${esc(food.name)}</h2>
        <p class="muted small">${esc([food.brand, food.sourceLabel].filter(Boolean).join(' · '))}</p>
        <div class="row gap">
          <input id="qty" class="w-num" inputmode="decimal" value="${inputVal(round(qty, 2))}" aria-label="Amount">
          <select id="unit" class="grow" aria-label="Unit">${servings.map((s, i) => `<option value="${i}" ${i === unit ? 'selected' : ''}>${i === 0 ? 'grams' : `${esc(s.label)} (${round(s.grams, 1)} g)`}</option>`).join('')}</select>
          <input id="time" type="time" class="w-time" value="${esc(time)}" aria-label="Time eaten">
        </div>
        <div class="amount-preview">
          <div style="--c:var(--c-kcal)"><b>${kcal(at('energy_kcal'))}</b><span>kcal</span></div>
          <div style="--c:var(--c-pro)"><b>${round(at('protein_g'), 1) ?? '—'}</b><span>protein</span></div>
          <div style="--c:var(--c-fat)"><b>${round(at('fat_g'), 1) ?? '—'}</b><span>fat</span></div>
          <div style="--c:var(--c-carb)"><b>${round(at('carbs_g'), 1) ?? '—'}</b><span>carbs</span></div>
          <div><b>${round(at('fiber_g'), 1) ?? '—'}</b><span>fiber</span></div>
          <div><b>${kcal(at('sodium_mg'))}</b><span>sodium mg</span></div>
        </div>
        ${p.fiber_g === null || p.fiber_g === undefined ? '<p class="small warn-text">This food has no fiber value.</p>' : ''}
        ${food.source === 'off' && !existing ? `<p class="small muted">Open Food Facts is edited by anyone. ${food.liquid ? 'Values are per 100 ml, used as grams. ' : ''}<button class="link" value="save">Check it against the pack and save to My foods</button></p>` : ''}
        <div class="row gap">
          ${existing ? '<button class="btn danger-outline" value="delete">Delete</button>' : ''}
          <button class="btn" value="cancel">Cancel</button>
          <button class="btn primary grow" value="ok">${existing ? 'Save' : 'Add'}</button>
        </div>
      </form>`;
    $('#qty', dlg).oninput = e => { qty = num(e.target.value) || 0; const pos = e.target.selectionStart; draw(); const q = $('#qty', dlg); q.focus(); q.setSelectionRange(pos, pos); };
    $('#time', dlg).oninput = e => { time = e.target.value || time; };
    $('#unit', dlg).onchange = e => { const g = qty * servings[unit].grams; unit = +e.target.value; qty = unit === 0 ? round(g, 1) : 1; draw(); };
  };
  draw();
  dlg.onclose = async () => {
    const action = dlg.returnValue;
    const grams = qty * servings[unit].grams;
    const serving = unit > 0 ? { label: servings[unit].label, grams: servings[unit].grams, qty } : null;
    if (action === 'ok' && grams > 0) {
      await db.updateMonth(monthOf(date), m => {
        const d = (m.days[date] ||= { entries: {}, weight: null, partial: null });
        const e = existing ? { ...reamount(existing, grams, serving), time }
          : entryFromFood({ id: food.source === 'mine' ? food.id : (food.id ? `${food.source}:${food.id}` : null), name: food.name, brand: food.brand, per100g: food.per100g, source: food.source }, grams, serving, time);
        d.entries[e.id] = e;
        return m;
      });
      toast(existing ? 'Updated' : `Added ${food.name}`);
      if (/^\d{8,14}$/.test(addState.q.trim())) addState.q = '';
      location.hash = `#/day/${date}`;
    } else if (action === 'delete') {
      await deleteEntry(date, existing.id);
      location.hash = `#/day/${date}`;
    } else if (action === 'save') {
      state.draft = { ...emptyDraft(), ...offToDraft(food) };
      await db.kvSet('draft', state.draft);
      location.hash = '#/review';
    }
  };
  dlg.showModal();
}

async function deleteEntry(date, id) {
  await db.updateMonth(monthOf(date), m => {
    const e = m.days[date]?.entries?.[id];
    if (e) m.days[date].entries[id] = { ...e, deleted: true, updated_at: nowIso() };
    return m;
  });
  toast('Deleted');
}

// ---------------------------------------------------------------------------
// Editing an entry, and quick add
// ---------------------------------------------------------------------------

export async function renderEntry(date, id) {
  const stale = navGuard();
  const day = getDay(await db.getMonth(monthOf(date)), date);
  const e = day.entries[id];
  if (stale()) return;
  if (!e || e.deleted) { location.hash = `#/day/${date}`; return; }
  if (e.per100g && e.grams) {
    await renderDay(date);
    $('#view').insertAdjacentHTML('beforeend', '<dialog id="amount" class="sheet"></dialog>');
    const food = { name: e.name, brand: e.brand, per100g: e.per100g, servings: e.serving ? [{ label: e.serving.label, grams: e.serving.grams }] : [], source: e.source };
    const libFood = e.food_id && !String(e.food_id).includes(':') ? await db.getFood(e.food_id) : null;
    if (libFood?.servings?.length) food.servings = libFood.servings;
    if (stale()) return;
    openAmount(food, date, e);
    $('#amount').addEventListener('close', () => { if (location.hash.startsWith('#/entry/')) location.hash = `#/day/${date}`; });
    return;
  }
  renderQuick(date, e);
}

export async function renderQuick(date, existing = null) {
  const root = freshView();
  const n = existing?.nutrients || {};
  root.innerHTML = `
    <a href="#/day/${date}" class="back">‹ ${date === localToday() ? 'Today' : esc(niceDate(date))}</a>
    <h1>${existing ? 'Edit entry' : 'Quick add'}</h1>
    ${existing?.source === 'import' ? '<p class="muted small">Imported from MacroFactor as a daily total.</p>' : ''}
    <div class="row gap">
      <label class="field grow">Name <input id="q-name" value="${esc(existing?.name || '')}" placeholder="e.g. Lunch at work"></label>
      ${existing?.source === 'import' ? '' : `<label class="field w-time">Time <input id="q-time" type="time" value="${esc(existing?.time || defaultTime(date))}"></label>`}
    </div>
    <div class="quick-grid">
      ${GOAL_KEYS.map(k => `<label class="field">${NUTRIENT_BY_KEY[k].label} (${NUTRIENT_BY_KEY[k].unit})<input data-k="${k}" inputmode="decimal" value="${inputVal(round(n[k], 1))}"></label>`).join('')}
    </div>
    <p class="muted small">Leave a box empty if you don't know it; it won't be counted as zero on the food, but day totals can only add what's known.</p>
    <div class="row gap">
      ${existing ? '<button class="btn danger-outline" id="q-del">Delete</button>' : ''}
      <button class="btn primary grow" id="q-save">${existing ? 'Save' : 'Add'}</button>
    </div>`;
  $('#q-save').onclick = async () => {
    const vals = {};
    $$('[data-k]').forEach(i => { vals[i.dataset.k] = num(i.value); });
    if (vals.energy_kcal === null) { toast('Enter the calories.'); return; }
    await db.updateMonth(monthOf(date), m => {
      const d = (m.days[date] ||= { entries: {}, weight: null, partial: null });
      const name = $('#q-name').value.trim() || 'Quick add';
      const time = $('#q-time')?.value || existing?.time || null;
      const e = existing ? { ...existing, name, ...(time ? { time } : {}), nutrients: { ...existing.nutrients, ...vals }, updated_at: nowIso() } : quickEntry(name, vals, time || defaultTime(date));
      d.entries[e.id] = e;
      return m;
    });
    location.hash = `#/day/${date}`;
  };
  $('#q-del')?.addEventListener('click', async () => {
    if (!confirm('Delete this entry?')) return;
    await deleteEntry(date, existing.id);
    location.hash = `#/day/${date}`;
  });
}

// ---------------------------------------------------------------------------
// Insights
// ---------------------------------------------------------------------------

let range = 90;

export async function renderInsights() {
  const stale = navGuard();
  const root = freshView();
  const { result, months, doc } = await expenditureNow();
  const mf = await db.getDoc('mfHistory');
  if (stale()) return;
  const today = localToday();
  if (result.error) {
    root.innerHTML = `<h1>Insights</h1><div class="banner">${esc(result.error)}</div><p class="muted">You can also import your MacroFactor history in <a href="#/settings">Settings</a>.</p>`;
    return;
  }
  const from = range ? addDays(today, -range) : '0000';
  const series = result.series.filter(r => r.date >= from && r.date <= today);
  const current = result.series.filter(r => r.date <= today).at(-1);
  const trendNow = current?.trend;
  const trendWeekAgo = result.series.find(r => r.date === addDays(today, -7))?.trend;
  const avg7 = recentAverage(result.calories, 7, today);
  const mfDates = Object.keys(mf?.expenditure || {}).sort();
  const mfLast = mfDates.length ? { date: mfDates.at(-1), kcal: mf.expenditure[mfDates.at(-1)] } : null;
  const reviewed = new Set();
  for (const m of months) for (const [d, day] of Object.entries(m.days)) if (day.partial) reviewed.add(d);
  const suspicious = suspiciousDays(result, { today }).filter(d => !reviewed.has(d.date));

  root.innerHTML = `
    <h1>Insights</h1>
    <div class="chips">${[[30, '30 days'], [90, '90 days'], [365, '1 year'], [0, 'All']].map(([v, l]) => `<button class="chip ${range === v ? 'on' : ''}" data-range="${v}">${l}</button>`).join('')}</div>

    <section class="card">
      <h2>Expenditure</h2>
      <div class="stat"><span class="big">${kcal(current?.expenditure)}</span> <span class="muted">kcal/day</span></div>
      <p class="muted small">Started from ${result.start.source === 'macrofactor' ? `MacroFactor's ${kcal(result.start.kcal)} kcal` : `a formula estimate of ${kcal(result.start.kcal)} kcal`} on ${esc(niceDate(result.start.date, { day: 'numeric', month: 'short', year: 'numeric' }))}.${mfLast ? ` MacroFactor's last figure: ${kcal(mfLast.kcal)} (${esc(niceDate(mfLast.date, { day: 'numeric', month: 'short' }))}).` : ''}</p>
      <div id="chart-exp"></div>
    </section>

    <section class="card">
      <h2>Weight</h2>
      <div class="stat"><span class="big">${trendNow ? trendNow.toFixed(1) : '—'}</span> <span class="muted">kg trend</span>
        ${trendNow && trendWeekAgo ? `<span class="muted small">· ${(trendNow - trendWeekAgo) >= 0 ? '+' : ''}${(trendNow - trendWeekAgo).toFixed(2)} kg this week</span>` : ''}</div>
      <div id="chart-weight"></div>
    </section>

    <section class="card">
      <h2>Intake</h2>
      <p>${avg7 ? `<b>${kcal(avg7.avg)}</b> kcal average over the ${avg7.days} logged day${avg7.days > 1 ? 's' : ''} of the last 7.` : 'No logged days in the last week.'}</p>
      <p class="muted small">Unlogged days are skipped, not counted as zero.</p>
    </section>

    ${suspicious.length ? `
    <section class="card">
      <h2>Were these full days?</h2>
      <p class="muted small">These days have much less food logged than you burn. If you didn't log everything, leave them out so they don't drag the estimate down.</p>
      ${suspicious.map(d => `<div class="row gap center-v suspicious"><span class="grow">${esc(niceDate(d.date))}: <b>${kcal(d.calories)}</b> kcal</span>
        <button class="btn small" data-partial="${d.date}" data-v="1">Leave out</button><button class="btn small" data-partial="${d.date}" data-v="0">It was full</button></div>`).join('')}
    </section>` : ''}

    <details class="card"><summary>Table</summary>
      <table class="results"><thead><tr><th>Date</th><th>Eaten</th><th>Weight</th><th>Trend</th><th>Expenditure</th></tr></thead>
      <tbody>${result.series.filter(r => r.date <= today).slice(-28).reverse().map(r => `<tr><td>${esc(niceDate(r.date, { day: 'numeric', month: 'short' }))}</td><td>${result.calories[r.date] !== undefined ? kcal(result.calories[r.date]) : '—'}</td><td>${result.weights[r.date] ?? '—'}</td><td>${r.trend ? r.trend.toFixed(1) : '—'}</td><td>${kcal(r.expenditure)}</td></tr>`).join('')}</tbody></table>
    </details>
  `;

  const expSeries = [{ name: 'This app', points: series.map(r => ({ date: r.date, value: r.expenditure })), color: 'var(--series-1)', unit: 'kcal', digits: 0 }];
  if (mf?.expenditure) expSeries.push({ name: 'MacroFactor', points: Object.entries(mf.expenditure).filter(([d]) => d >= from).map(([date, value]) => ({ date, value })), color: 'var(--series-2)', dashed: true, unit: 'kcal', digits: 0 });
  timeChart($('#chart-exp'), { series: expSeries, yLabel: 'Expenditure' });

  const wFrom = range ? from : '0000';
  timeChart($('#chart-weight'), {
    yLabel: 'Weight',
    series: [
      { name: 'Trend', points: trendWeights(result.days).map((value, i) => ({ date: result.days[i].date, value })).filter(p => p.date >= wFrom && p.date <= today && p.value !== null), color: 'var(--series-1)', unit: 'kg', digits: 1 },
      { name: 'Weigh-ins', kind: 'dots', points: Object.entries(result.weights).filter(([d]) => d >= wFrom).map(([date, value]) => ({ date, value })), color: 'var(--series-2)', unit: 'kg', digits: 1 },
    ],
  });

  $$('[data-range]').forEach(b => { b.onclick = () => { range = +b.dataset.range; renderInsights(); }; });
  $$('[data-partial]').forEach(b => {
    b.onclick = async () => {
      const date = b.dataset.partial;
      await db.updateMonth(monthOf(date), m => { (m.days[date] ||= { entries: {}, weight: null, partial: null }).partial = { value: b.dataset.v === '1', updated_at: nowIso() }; return m; });
      renderInsights();
    };
  });
}

// ---------------------------------------------------------------------------
// Settings: profile, targets, import
// ---------------------------------------------------------------------------

export async function renderTrackerSettings(el) {
  const stale = navGuard();
  const doc = await profileDoc();
  const p = doc.profile || {};
  const g = doc.goals || {};
  const { result } = await expenditureNow();
  const exp = result.series?.filter(r => r.date <= localToday()).at(-1)?.expenditure;
  if (stale()) return;
  el.innerHTML = `
    <p class="muted small">Calorie and macro targets are in <a href="#/strategy">Strategy</a>.</p>

    <section class="card">
      <h2>Profile</h2>
      <p class="muted small">Only used to make a first expenditure estimate if you don't import MacroFactor data.</p>
      <div class="row gap">
        <label class="field grow">Sex <select id="p-sex"><option value="male" ${p.sex !== 'female' ? 'selected' : ''}>Male</option><option value="female" ${p.sex === 'female' ? 'selected' : ''}>Female</option></select></label>
        <label class="field grow">Birthday <input type="date" id="p-bday" value="${esc(p.birthday || '')}"></label>
      </div>
      <div class="row gap">
        <label class="field w-num">Height (cm) <input id="p-height" inputmode="decimal" value="${inputVal(p.height_cm)}"></label>
        <label class="field grow">Activity <select id="p-act">${Object.entries(ACTIVITY).map(([k, a]) => `<option value="${k}" ${p.activity === k ? 'selected' : ''}>${a.label}</option>`).join('')}</select></label>
      </div>
      <button class="btn small" id="save-profile">Save profile</button>
    </section>

    <section class="card">
      <h2>Import MacroFactor history</h2>
      <p class="muted small">Pick the .xlsx file from MacroFactor's data export. Daily totals, weigh-ins and MacroFactor's expenditure come in; your name and email are not read. Importing the same file again changes nothing.</p>
      <p class="small"><b>Heads-up:</b> if you also log a day here that's in the export, both count. Import first, then log new days here.</p>
      <input type="file" id="mf-file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet">
      <div id="mf-result"></div>
    </section>

    <section class="card">
      <h2>Food data</h2>
      <p class="small">USDA FoodData Central (Foundation Foods and SR Legacy), public domain.</p>
      <p class="small">Japan: 文部科学省「日本食品標準成分表（八訂）増補2023年」を加工して作成 (made by processing MEXT's Standard Tables of Food Composition in Japan 2020, 2023 supplement). English names are from the 2015 edition; foods added since then show their Japanese name. Sugars and saturated fat aren't in this table.</p>
      <p class="small">Open Food Facts (barcodes and packaged foods): © Open Food Facts contributors, under the Open Database License. Anyone can edit it, so check values against the pack.</p>
      <p class="small">Thai Food Composition Database (Institute of Nutrition, Mahidol University): look foods up on <a href="${THAI_FCD_URL}" target="_blank" rel="noopener">its website</a> and enter them by hand. Its data can't be copied into the app.</p>
    </section>`;

  $('#save-profile').onclick = async () => {
    const profile = { sex: $('#p-sex').value, birthday: $('#p-bday').value || null, height_cm: num($('#p-height').value), activity: $('#p-act').value };
    await db.setDoc('profile', { ...(await profileDoc()), profile });
    toast('Profile saved');
  };
  $('#mf-file').onchange = async ev => {
    const file = ev.target.files[0];
    if (!file) return;
    const out = $('#mf-result');
    out.innerHTML = '<p class="muted"><span class="spinner"></span> Reading…</p>';
    try {
      const data = importMacroFactor(await readXlsx(await file.arrayBuffer()));
      const s = data.summary;
      out.innerHTML = `
        <div class="banner">Found <b>${s.foodDays}</b> days of food, <b>${s.weighIns}</b> weigh-ins and <b>${s.expenditureDays}</b> days of MacroFactor expenditure, from ${esc(niceDate(s.from, { day: 'numeric', month: 'short', year: 'numeric' }))} to ${esc(niceDate(s.to, { day: 'numeric', month: 'short', year: 'numeric' }))}.</div>
        <button class="btn primary" id="mf-go">Import</button>`;
      $('#mf-go').onclick = async () => {
        const cur = await profileDoc();
        await db.mergeMonths(data.months);
        await db.setDoc('mfHistory', data.history);
        await db.setDoc('profile', {
          ...cur,
          profile: { ...data.profile, ...Object.fromEntries(Object.entries(cur.profile || {}).filter(([, v]) => v !== null && v !== undefined && v !== '')) },
          goals: { ...data.goals, ...Object.fromEntries(Object.entries(cur.goals || {}).filter(([, v]) => v !== null && v !== undefined)) },
          expenditure_start: data.expenditureStart || cur.expenditure_start,
        });
        out.innerHTML = '<div class="banner">Imported. It\'s being saved to GitHub now.</div>';
        toast('Imported');
        updateStatusUI();
        scheduleSync(200);
      };
    } catch (e) {
      out.innerHTML = `<div class="banner warn">${esc(e.message)}</div>`;
    }
  };
}

export { state };
