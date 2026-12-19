// Diary (today), adding food, weigh-ins, insights, and the tracker's settings.

import { NUTRIENT_BY_KEY, emptyDraft } from './schema.js';
import * as db from './store.js';
import { state, scheduleSync, updateStatusUI } from './ctx.js';
import { $, $$, esc, toast, freshView, niceDate, kcal, round, inputVal, navGuard } from './ui.js';
import {
  monthOf, getDay, liveEntries, dayTotals, entryFromFood, quickEntry, reamount, nowIso, weightWarning,
} from './diary.js';
import { computeExpenditure, suspiciousDays, recentAverage } from './insights.js';
import { addDays, localToday, ACTIVITY, trendWeights } from './expenditure.js';
import { search, listSources } from './sources.js';
import { THAI_FCD_URL } from './databases.js';
import { offProduct, offToDraft } from './off.js';
import { timeChart } from './charts.js';
import { readXlsx } from './xlsx.js';
import { importMacroFactor } from './mfimport.js';

const GOAL_KEYS = ['energy_kcal', 'protein_g', 'fat_g', 'carbs_g', 'fiber_g', 'sodium_mg'];
const num = v => { const n = parseFloat(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? n : null; };

async function profileDoc() { return (await db.getDoc('profile')) || { profile: {}, goals: {}, expenditure_start: null }; }

async function expenditureNow() {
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

export async function renderDay(date = localToday()) {
  const stale = navGuard();
  const today = localToday();
  const month = await db.getMonth(monthOf(date));
  const day = getDay(month, date);
  const { result, doc } = await expenditureNow();
  const goals = doc.goals || {};
  const entries = liveEntries(day);
  const { totals, missing } = dayTotals(day);
  const exp = result.series?.find(r => r.date === date)?.expenditure;
  const target = goals.energy_kcal || null;
  if (stale()) return;
  const root = freshView();

  const bar = key => {
    const n = NUTRIENT_BY_KEY[key];
    const v = totals[key];
    const g = goals[key];
    const pct = g ? Math.min(100, (v / g) * 100) : 0;
    const isLimit = key === 'sodium_mg';
    const over = g && v > g;
    return `<div class="goal-row">
      <div class="goal-head"><span>${n.label}</span><span><b>${n.unit === 'mg' ? kcal(v) : round(v, 1)}</b>${g ? ` / ${n.unit === 'mg' ? kcal(g) : g} ${n.unit}` : ` ${n.unit}`}${isLimit && g ? ' limit' : ''}${missing.has(key) && entries.length ? ' <span class="muted tiny">(some foods lack this)</span>' : ''}</span></div>
      ${g ? `<div class="meter ${over && isLimit ? 'over' : ''}"><span style="width:${pct}%"></span></div>` : ''}
    </div>`;
  };

  const weight = day.weight?.kg ?? null;
  root.innerHTML = `
    <div class="day-nav">
      <a class="btn small" href="#/day/${addDays(date, -1)}" aria-label="Previous day">‹</a>
      <h1>${date === today ? 'Today' : esc(niceDate(date))}</h1>
      ${date < today ? `<a class="btn small" href="#/day/${addDays(date, 1)}" aria-label="Next day">›</a>` : '<span class="btn small ghost"></span>'}
    </div>

    <section class="card">
      <div class="kcal-head">
        <div><div class="big">${kcal(totals.energy_kcal)}</div><div class="muted small">kcal eaten</div></div>
        ${target ? `<div class="right"><div class="big">${kcal(Math.abs(target - totals.energy_kcal))}</div><div class="muted small">${totals.energy_kcal > target ? 'over' : 'left of'} ${kcal(target)}</div></div>` : ''}
      </div>
      ${target ? `<div class="meter big-meter"><span style="width:${Math.min(100, (totals.energy_kcal / target) * 100)}%"></span></div>` : ''}
      ${exp ? `<p class="muted small">Expenditure: ${kcal(exp)} kcal/day</p>` : ''}
      ${GOAL_KEYS.slice(1).map(bar).join('')}
      ${!target ? '<p class="muted small">Set calorie and macro targets in <a href="#/settings">Settings</a>.</p>' : ''}
    </section>

    <section class="card">
      <h2>Weigh-in</h2>
      <div class="row gap center-v">
        <input id="weight" class="w-num" inputmode="decimal" value="${inputVal(weight)}" placeholder="kg" aria-label="Weight in kg">
        <span class="muted">kg</span>
        <button class="btn small" id="save-weight">${weight === null ? 'Save' : 'Update'}</button>
        ${weight !== null ? '<button class="link small" id="del-weight">Remove</button>' : ''}
      </div>
    </section>

    <section class="card">
      <div class="row center-v"><h2 class="grow">Food</h2><span class="muted small">${entries.length} item${entries.length === 1 ? '' : 's'}</span></div>
      <div class="entries">
        ${entries.map(e => `
          <a class="entry" href="#/entry/${date}/${encodeURIComponent(e.id)}">
            <div class="grow"><div>${esc(e.name)}${e.brand ? ` <span class="muted small">${esc(e.brand)}</span>` : ''}</div>
              <div class="muted tiny">${fmtAmount(e)} · P ${round(e.nutrients.protein_g, 1) ?? '—'} · F ${round(e.nutrients.fat_g, 1) ?? '—'} · C ${round(e.nutrients.carbs_g, 1) ?? '—'}</div></div>
            <div class="entry-kcal">${kcal(e.nutrients.energy_kcal)}</div>
          </a>`).join('') || '<p class="muted">Nothing logged.</p>'}
      </div>
      <div class="row gap">
        <a class="btn primary grow" href="#/add/${date}">Add food</a>
        <a class="btn" href="#/quick/${date}">Quick add</a>
      </div>
    </section>

    ${entries.length ? `<label class="check-row card"><input type="checkbox" id="partial" ${day.partial?.value ? 'checked' : ''}>
      <span><b>Not fully logged</b><br><span class="muted small">Leaves this day out of the expenditure estimate. Days with nothing logged are always left out.</span></span></label>` : ''}
  `;

  $('#save-weight').onclick = async () => {
    const kg = num($('#weight').value);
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
    renderDay(date);
  };
  $('#del-weight')?.addEventListener('click', async () => {
    await db.updateMonth(monthOf(date), m => { m.days[date].weight = { kg: null, updated_at: nowIso() }; return m; });
    renderDay(date);
  });
  $('#partial')?.addEventListener('change', async ev => {
    const value = ev.target.checked;
    await db.updateMonth(monthOf(date), m => { m.days[date].partial = { value, updated_at: nowIso() }; return m; });
    toast(value ? 'Left out of the expenditure estimate' : 'Counted in the expenditure estimate');
  });
}

async function trendBefore(date) {
  const months = await db.allMonths();
  const weights = [];
  for (const m of months) for (const [d, day] of Object.entries(m.days)) if (d < date && day.weight?.kg) weights.push([d, day.weight.kg]);
  weights.sort((a, b) => a[0].localeCompare(b[0]));
  const t = trendWeights(weights.map(([, kg]) => ({ weight_kg: kg })));
  return t.length ? t[t.length - 1] : null;
}

// ---------------------------------------------------------------------------
// Adding food
// ---------------------------------------------------------------------------

let addState = { q: '', only: null };
export function setAddQuery(q) { addState = { q, only: null }; }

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

export async function renderAdd(date) {
  const stale = navGuard();
  const root = freshView();
  const srcs = [];
  for (const s of listSources()) srcs.push({ ...s, ok: await s.available() });
  if (stale()) return;
  root.innerHTML = `
    <a href="#/day/${date}" class="back">‹ ${date === localToday() ? 'Today' : esc(niceDate(date))}</a>
    <h1>Add food</h1>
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
        </div>
        <div class="amount-preview">
          <div><b>${kcal(at('energy_kcal'))}</b><span>kcal</span></div>
          <div><b>${round(at('protein_g'), 1) ?? '—'}</b><span>protein</span></div>
          <div><b>${round(at('fat_g'), 1) ?? '—'}</b><span>fat</span></div>
          <div><b>${round(at('carbs_g'), 1) ?? '—'}</b><span>carbs</span></div>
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
        const e = existing ? reamount(existing, grams, serving)
          : entryFromFood({ id: food.source === 'mine' ? food.id : (food.id ? `${food.source}:${food.id}` : null), name: food.name, brand: food.brand, per100g: food.per100g, source: food.source }, grams, serving);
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
    <label class="field">Name <input id="q-name" value="${esc(existing?.name || '')}" placeholder="e.g. Lunch at work"></label>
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
      const e = existing ? { ...existing, name, nutrients: { ...existing.nutrients, ...vals }, updated_at: nowIso() } : quickEntry(name, vals);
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
    <section class="card">
      <h2>Targets</h2>
      ${exp ? `<p class="muted small">Your expenditure right now: <b>${kcal(exp)}</b> kcal/day.</p>` : ''}
      <div class="quick-grid">
        ${GOAL_KEYS.map(k => `<label class="field">${NUTRIENT_BY_KEY[k].label} (${NUTRIENT_BY_KEY[k].unit})${k === 'sodium_mg' ? ' limit' : ''}<input data-goal="${k}" inputmode="decimal" value="${inputVal(g[k])}"></label>`).join('')}
      </div>
      <button class="btn small" id="save-goals">Save targets</button>
    </section>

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

  $('#save-goals').onclick = async () => {
    const goals = {};
    $$('[data-goal]', el).forEach(i => { goals[i.dataset.goal] = num(i.value); });
    await db.setDoc('profile', { ...(await profileDoc()), goals });
    toast('Targets saved');
  };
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
