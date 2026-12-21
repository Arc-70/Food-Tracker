import { NUTRIENTS, NUTRIENT_BY_KEY, REQUIRED, INGREDIENT_NUTRIENTS, SCHEMA_VERSION, newFoodId, emptyDraft } from './schema.js';
import { analyse, runChecks, ingredientShares, roundForStorage, num, fmt } from './nutrition.js';
import { readLabel, listModels, pickDefaultModel, FALLBACK_MODEL } from './gemini.js';
import { drawNutritionLabel, drawFrontCard, canvasToBlob } from './label.js';
import * as db from './store.js';
import { preparePhoto, shrinkForStorage, dataUrl } from './images.js';
import { $, $$, esc, view, freshView, toast, inputVal, download, newNav, navGuard } from './ui.js';
import { state, saveSettings, github, runSync, scheduleSync, updateStatusUI, onSynced } from './ctx.js';
import { renderDay, renderAdd, renderEntry, renderQuick, renderInsights, renderTrackerSettings, setAddQuery } from './tracker.js';
import { localToday } from './expenditure.js';
import { renderDashboard, renderMore, openPlusSheet, applyTheme } from './home.js';
import { renderStrategy, renderGoalWizard, renderGoalHistory, renderProgramWizard, renderProgramSummary, renderCheckin, renderCheckinDay } from './strategyui.js';
import './databases.js';
import './off.js';

// ---------------------------------------------------------------------------
// Draft (the food being made or edited)
// ---------------------------------------------------------------------------


let draftTimer = null;
function persistDraft() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => db.kvSet('draft', state.draft), 400);
}

function servingLabel(text) {
  return String(text || '').replace(/\(?\s*\d+(?:[.,]\d+)?\s*(g|ก\.?|กรัม|ml|มล\.?)\s*\)?/gi, '').trim() || 'serving';
}

function draftFromReading(reading, photos, hint) {
  const d = { ...emptyDraft(), ...reading, photos, hint };
  const servings = [];
  const p = reading.label_panel;
  if (p?.serving_g) servings.push({ label: servingLabel(p.serving_text), grams: p.serving_g });
  if (reading.net_weight_g) servings.push({ label: 'whole pack', grams: reading.net_weight_g });
  d.servings = servings;
  return d;
}

function draftFromFood(food) {
  return {
    ...emptyDraft(),
    ...structuredClone(food),
    manual: Object.fromEntries(Object.entries(food.sources || {}).filter(([, v]) => v === 'manual').map(([k]) => [k, food.per100g[k]])),
    existingPhotos: food.photos || [],
    photos: [],
  };
}

// Final values: manual edits win, then the label, then the ingredient list.
function computeDraft(d) {
  const a = analyse({ panel: d.label_panel, ingredients: d.ingredients });
  const values = { ...a.values };
  const sources = { ...a.sources };
  for (const [k, v] of Object.entries(d.manual || {})) { values[k] = v; sources[k] = v === null ? null : 'manual'; }
  const checks = runChecks({ values, sources, panel100: a.panel100, ingEst: a.ingEst, ingredients: d.ingredients });
  return { ...a, values, sources, checks, auto: a.values };
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

const routes = [
  [/^#\/dashboard$/, renderDashboard],
  [/^#\/strategy$/, renderStrategy],
  [/^#\/goal\/(new|edit)$/, renderGoalWizard],
  [/^#\/goal\/history$/, renderGoalHistory],
  [/^#\/program\/(new|edit)$/, renderProgramWizard],
  [/^#\/program\/summary$/, renderProgramSummary],
  [/^#\/checkin$/, renderCheckin],
  [/^#\/checkin-day$/, renderCheckinDay],
  [/^#\/more$/, renderMore],
  [/^#\/today$/, () => renderDay(localToday())],
  [/^#\/day\/(\d{4}-\d{2}-\d{2})$/, renderDay],
  [/^#\/add\/(\d{4}-\d{2}-\d{2})(?:\/(\d{2}))?$/, (d, h) => renderAdd(d, h === undefined ? null : h)],
  [/^#\/entry\/(\d{4}-\d{2}-\d{2})\/(.+)$/, renderEntry],
  [/^#\/quick\/(\d{4}-\d{2}-\d{2})$/, d => renderQuick(d)],
  [/^#\/insights$/, renderInsights],
  [/^#\/scan$/, renderScan],
  [/^#\/review$/, renderReview],
  [/^#\/new$/, () => { state.draft = emptyDraft(); persistDraft(); location.replace('#/review'); }],
  [/^#\/library$/, renderLibrary],
  [/^#\/food\/(.+)$/, renderFood],
  [/^#\/label\/(.+)$/, renderLabel],
  [/^#\/settings$/, renderSettings],
  [/^#\/settings\/tracker$/, () => { renderSettings(); setTimeout(() => $('#tracker-settings')?.scrollIntoView(), 300); }],
];

const TAB_FOR = { dashboard: 'dashboard', insights: 'dashboard', today: 'today', day: 'today', add: 'today', entry: 'today', quick: 'today', strategy: 'strategy', goal: 'strategy', program: 'strategy', checkin: 'strategy', 'checkin-day': 'strategy', more: 'more', library: 'more', food: 'more', label: 'more', scan: 'more', review: 'more', new: 'more', settings: 'more' };

function route() {
  const hash = location.hash || '#/dashboard';
  for (const [re, fn] of routes) {
    const m = hash.match(re);
    if (m) {
      const tab = TAB_FOR[hash.split('/')[1]];
      $$('.tabbar a').forEach(a => a.classList.toggle('active', a.dataset.tab === tab));
      window.scrollTo(0, 0);
      newNav();
      fn(...m.slice(1).map(v => (v === undefined ? undefined : decodeURIComponent(v))));
      return;
    }
  }
  location.hash = '#/dashboard';
}

// ---------------------------------------------------------------------------
// Scan screen
// ---------------------------------------------------------------------------

const scanState = { photos: [], hint: '', busy: false };

async function renderScan() {
  const stale = navGuard();
  const saved = await db.kvGet('draft');
  if (stale()) return;
  const s = state.settings;
  view().innerHTML = `
    <h1>New food</h1>
    ${saved ? `<div class="banner">You have an unfinished food${saved.name ? `: <b>${esc(saved.name)}</b>` : ''}. <a href="#/review" id="resume">Continue</a> · <button class="link" id="discard">Discard</button></div>` : ''}
    ${!s.geminiKey ? '<div class="banner warn">Add your Gemini API key in <a href="#/settings">Settings</a> to read labels.</div>' : ''}
    <p class="muted">Take clear photos of the nutrition table and the ingredient list. Add the front of the pack if the name isn't on them.</p>
    <div class="photo-grid" id="photo-grid">
      ${scanState.photos.map((p, i) => `<div class="thumb"><img src="${dataUrl(p)}" alt="Photo ${i + 1}"><button class="remove" data-remove="${i}" aria-label="Remove photo">×</button></div>`).join('')}
    </div>
    <div class="row gap">
      <label class="btn">Take photo<input type="file" accept="image/*" capture="environment" id="cam" hidden></label>
      <label class="btn">From gallery<input type="file" accept="image/*" multiple id="gal" hidden></label>
    </div>
    <label class="field">What is it? <span class="muted">(optional, helps the reading)</span>
      <textarea id="hint" rows="2" placeholder="e.g. paprika seasoning powder, about 1 tsp per use">${esc(scanState.hint)}</textarea>
    </label>
    <button class="btn primary big" id="read" ${scanState.photos.length && !scanState.busy ? '' : 'disabled'}>${scanState.busy ? '<span class="spinner"></span> Reading label…' : 'Read label'}</button>
    <p class="center"><button class="link" id="manual">Or enter a food by hand</button></p>
  `;
  const addFiles = async files => {
    for (const f of files) {
      try { scanState.photos.push(await preparePhoto(f)); } catch (e) { toast(`Couldn't open a photo: ${e.message}`); }
    }
    renderScan();
  };
  $('#cam').onchange = e => addFiles(e.target.files);
  $('#gal').onchange = e => addFiles(e.target.files);
  $('#hint').oninput = e => { scanState.hint = e.target.value; };
  $$('[data-remove]').forEach(b => { b.onclick = () => { scanState.photos.splice(+b.dataset.remove, 1); renderScan(); }; });
  $('#discard')?.addEventListener('click', async () => { await db.kvDel('draft'); state.draft = null; renderScan(); });
  $('#resume')?.addEventListener('click', () => { state.draft = saved; });
  $('#manual').onclick = () => { state.draft = emptyDraft(); persistDraft(); location.hash = '#/review'; };
  $('#read').onclick = async () => {
    scanState.busy = true; renderScan();
    try {
      let model = s.model;
      if (!model) {
        try { model = pickDefaultModel(await listModels(s.geminiKey)); } catch { model = FALLBACK_MODEL; }
        state.settings.model = model; saveSettings();
      }
      const reading = await readLabel({ key: s.geminiKey, model, images: scanState.photos, hint: scanState.hint });
      state.draft = draftFromReading(reading, scanState.photos, scanState.hint);
      await db.kvSet('draft', state.draft);
      scanState.photos = []; scanState.hint = '';
      location.hash = '#/review';
    } catch (e) {
      toast(e.message, 6000);
    } finally {
      scanState.busy = false;
      if (location.hash === '#/scan' || !location.hash) renderScan();
    }
  };
}

// ---------------------------------------------------------------------------
// Review screen
// ---------------------------------------------------------------------------

const SOURCE_LABEL = { label: 'label', ingredients: 'ingredients', manual: 'you' };

async function renderReview() {
  const stale = navGuard();
  if (!state.draft) state.draft = await db.kvGet('draft');
  if (stale()) return;
  if (!state.draft) { location.hash = '#/scan'; return; }
  const d = state.draft;
  const p = d.label_panel;
  const root = freshView();
  root.innerHTML = `
    <h1>${d.id ? 'Edit food' : d.photos?.length ? 'Check what was read' : d.label_panel ? 'Check the values' : 'New food'}</h1>
    <p class="muted">${d.photos?.length || d.id || d.label_panel ? 'Compare everything with the package and fix anything misread. The numbers below update as you type.' : 'Type the values per 100 g, for example from a food composition table. Put where they came from in the notes.'}</p>

    ${d.unreadable?.length ? `<div class="banner warn"><b>Hard to read:</b><ul>${d.unreadable.map(u => `<li>${esc(u)}</li>`).join('')}</ul></div>` : ''}
    ${[...(d.existingPhotos || []).map(path => `<img data-photo="${esc(path)}" alt="">`), ...d.photos.map(ph => `<img src="${dataUrl(ph)}" alt="">`)].length ? `
    <details class="card"><summary>Photos</summary><div class="photo-grid">
      ${d.photos.map(ph => `<div class="thumb"><img src="${dataUrl(ph)}" alt=""></div>`).join('')}
      ${(d.existingPhotos || []).map(path => `<div class="thumb"><img data-photo="${esc(path)}" alt=""></div>`).join('')}
    </div></details>` : ''}

    <section class="card">
      <h2>Product</h2>
      <label class="field">Name (English) <input data-bind="name" value="${esc(d.name)}" placeholder="e.g. Paprika Seasoning Powder"></label>
      <label class="field">Name as printed <input data-bind="name_original" value="${esc(d.name_original)}"></label>
      <div class="row gap">
        <label class="field grow">Brand <input data-bind="brand" value="${esc(d.brand)}"></label>
        <label class="field w-num">Net weight (g) <input data-bind="net_weight_g" data-num inputmode="decimal" value="${inputVal(d.net_weight_g)}"></label>
      </div>
      <label class="field">Barcode <input data-bind="barcode" inputmode="numeric" value="${esc(d.barcode || '')}" placeholder="Optional: lets you find it by scanning"></label>
      ${d.allergens ? `<p class="muted small">Allergens: ${esc(d.allergens)}</p>` : ''}
    </section>

    <section class="card">
      <h2>Serving sizes</h2>
      <p class="muted small">100 g is always included. Add the servings you log by.</p>
      ${d.servings.map((s, i) => `
        <div class="row gap center-v">
          <input class="grow" data-bind="servings.${i}.label" value="${esc(s.label)}" placeholder="e.g. 1 tsp" aria-label="Serving name">
          <input class="w-num" data-bind="servings.${i}.grams" data-num inputmode="decimal" value="${inputVal(s.grams)}" aria-label="Grams"> g
          <button class="icon" data-action="del-serving" data-i="${i}" aria-label="Remove serving">×</button>
        </div>`).join('')}
      <button class="btn small" data-action="add-serving">Add serving</button>
    </section>

    <section class="card">
      <h2>Nutrition table on the pack</h2>
      ${p ? `
        <div class="row gap">
          <label class="field grow">Values are for
            <select data-bind="label_panel.basis">
              <option value="serving" ${p.basis === 'serving' ? 'selected' : ''}>one serving</option>
              <option value="100g" ${p.basis === '100g' ? 'selected' : ''}>100 g</option>
            </select>
          </label>
          <label class="field w-num">Serving (g) <input data-bind="label_panel.serving_g" data-num inputmode="decimal" value="${inputVal(p.serving_g)}"></label>
        </div>
        <label class="field">Serving as printed <input data-bind="label_panel.serving_text" value="${esc(p.serving_text)}"></label>
        <table class="nut-input">
          <thead><tr><th>Nutrient</th><th>Printed</th><th title="Printed as 'less than'">&lt;</th></tr></thead>
          <tbody>
          ${NUTRIENTS.map(n => `
            <tr>
              <td>${n.label} <span class="muted small">${n.unit}</span></td>
              <td><input data-bind="label_panel.values.${n.key}" data-num inputmode="decimal" value="${inputVal(p.values[n.key])}" aria-label="${n.label}"></td>
              <td><input type="checkbox" data-lessthan="${n.key}" ${p.less_than?.includes(n.key) ? 'checked' : ''} aria-label="${n.label} printed as less than"></td>
            </tr>`).join('')}
          </tbody>
        </table>
        <button class="btn small danger-outline" data-action="del-panel">Remove table</button>
      ` : `
        <p class="muted">No nutrition table was found. Values will come from the ingredient percentages.</p>
        <button class="btn small" data-action="add-panel">Add a table by hand</button>
      `}
    </section>

    <section class="card">
      <h2>Ingredients</h2>
      <p class="muted small">Check every percentage against the pack. "Composition" is what 100 g of that ingredient contains: AI estimates for now, used only when the table doesn't cover a nutrient.</p>
      <div id="ingredients">${renderIngredientRows(d)}</div>
      <button class="btn small" data-action="add-ing">Add ingredient</button>
    </section>

    <section class="card">
      <h2>Result per 100 g</h2>
      <div id="results"></div>
    </section>

    <section class="card">
      <h2>Checks</h2>
      <div id="checks"></div>
    </section>

    <label class="field">Notes <textarea data-bind="notes" rows="2">${esc(d.notes)}</textarea></label>

    <div class="row gap sticky-actions">
      <button class="btn" id="cancel">Cancel</button>
      <button class="btn primary grow" id="save">Save to library</button>
    </div>
  `;
  renderDerived();
  loadPhotos();

  root.addEventListener('input', onReviewInput);
  root.addEventListener('change', onReviewChange);
  root.addEventListener('click', onReviewClick);
  $('#cancel').onclick = async () => {
    if (!confirm('Discard this food?')) return;
    await db.kvDel('draft'); state.draft = null;
    location.hash = d.id ? `#/food/${encodeURIComponent(d.id)}` : '#/scan';
  };
  $('#save').onclick = saveDraft;
}

function renderIngredientRows(d) {
  const shares = ingredientShares(d.ingredients).rows;
  return d.ingredients.map((ing, i) => `
    <div class="ing">
      <div class="row gap center-v">
        <div class="grow">
          ${ing.name_original ? `<div class="muted small">${esc(ing.name_original)}</div>` : ''}
          <input data-bind="ingredients.${i}.name" value="${esc(ing.name)}" aria-label="Ingredient name">
        </div>
        <label class="w-pct">%<input data-bind="ingredients.${i}.percent" data-num inputmode="decimal" value="${inputVal(ing.percent)}" aria-label="Percent"></label>
        <button class="icon" data-action="del-ing" data-i="${i}" aria-label="Remove ingredient">×</button>
      </div>
      ${ing.percent === null && shares[i] ? `<div class="muted small">No percentage printed: counted as about ${shares[i].share.toFixed(2)}%</div>` : ''}
      <details><summary class="small">Composition per 100 g${ing.composition_source === 'manual' ? ' (edited)' : ' (AI estimate)'}</summary>
        <div class="comp-grid">
          ${INGREDIENT_NUTRIENTS.map(k => `<label class="small">${NUTRIENT_BY_KEY[k].label} (${NUTRIENT_BY_KEY[k].unit})<input data-bind="ingredients.${i}.per100g.${k}" data-num data-comp="${i}" inputmode="decimal" value="${inputVal(ing.per100g?.[k])}"></label>`).join('')}
        </div>
      </details>
    </div>`).join('') || '<p class="muted">No ingredients yet.</p>';
}

function renderDerived() {
  const d = state.draft;
  const c = computeDraft(d);
  const shown = NUTRIENTS.filter(n => REQUIRED.includes(n.key) || c.values[n.key] !== null || c.ingEst?.per100?.[n.key] || d.manual[n.key] !== undefined);
  const hidden = NUTRIENTS.filter(n => !shown.includes(n));
  const row = n => {
    const k = n.key;
    const lv = c.panel100?.values?.[k];
    const lr = c.panel100?.ranges?.[k];
    const iv = c.ingEst && !c.ingEst.incomplete.includes(k) ? c.ingEst.per100[k] : undefined;
    const isManual = d.manual[k] !== undefined;
    const val = c.values[k];
    const missing = REQUIRED.includes(k) && (val === null || val === undefined);
    const rangeTxt = lr && lv !== undefined && (lr[1] - lr[0]) > Math.max(0.15 * lv, 0.2) ? `<div class="muted tiny">${fmt(lr[0])}–${fmt(lr[1])}</div>` : '';
    return `<tr class="${missing ? 'missing' : ''}">
      <td>${n.label}<div class="muted tiny">${n.unit}</div></td>
      <td>${lv !== undefined ? fmt(lv) : '—'}${rangeTxt}</td>
      <td>${iv !== undefined ? fmt(iv) : '—'}</td>
      <td><input data-final="${k}" data-num inputmode="decimal" value="${val === null || val === undefined ? '' : roundForStorage(k, val)}" placeholder="${missing ? 'missing' : ''}" aria-label="${n.label} per 100 g">
        <div class="tiny ${isManual ? 'src-manual' : 'muted'}">${c.sources[k] ? SOURCE_LABEL[c.sources[k]] : ''}${isManual ? ` · <button class="link tiny" data-reset="${k}">undo</button>` : ''}</div></td>
    </tr>`;
  };
  $('#results').innerHTML = `
    <table class="results">
      <thead><tr><th></th><th>Label</th><th>Ingredients</th><th>Use</th></tr></thead>
      <tbody>${shown.map(row).join('')}</tbody>
    </table>
    ${hidden.length ? `<details><summary class="small">More nutrients</summary><table class="results"><tbody>${hidden.map(row).join('')}</tbody></table></details>` : ''}
    <p class="muted tiny">"Label" is the table scaled to 100 g; a range below it means rounding on the pack could put the real value anywhere in it.</p>`;
  renderChecks(c.checks);
}

function renderChecks(checks) {
  const icon = { ok: '✓', warn: '!', info: 'i' };
  $('#checks').innerHTML = checks.length
    ? checks.map(ch => `<div class="check ${ch.level}"><span class="check-icon">${icon[ch.level]}</span><div><b>${esc(ch.title)}</b>${ch.detail ? `<div class="small">${esc(ch.detail)}</div>` : ''}</div></div>`).join('')
    : '<p class="muted">Nothing to check yet.</p>';
}

function setPath(obj, path, value) {
  const keys = path.split('.');
  let o = obj;
  for (let i = 0; i < keys.length - 1; i++) {
    if (o[keys[i]] === null || o[keys[i]] === undefined) o[keys[i]] = {};
    o = o[keys[i]];
  }
  o[keys[keys.length - 1]] = value;
}

function onReviewInput(e) {
  const t = e.target;
  const d = state.draft;
  if (!d) return;
  if (t.dataset.bind) {
    let v = t.value;
    if (t.dataset.num !== undefined) v = num(v);
    setPath(d, t.dataset.bind, v);
    if (t.dataset.comp !== undefined) d.ingredients[+t.dataset.comp].composition_source = 'manual';
    persistDraft();
    renderDerived();
    return;
  }
  if (t.dataset.final) {
    d.manual[t.dataset.final] = num(t.value);
    persistDraft();
    // Only refresh the checks so the field being typed in keeps focus.
    renderChecks(computeDraft(d).checks);
  }
}

function onReviewChange(e) {
  const t = e.target;
  const d = state.draft;
  if (t.dataset.lessthan) {
    const lt = new Set(d.label_panel.less_than || []);
    t.checked ? lt.add(t.dataset.lessthan) : lt.delete(t.dataset.lessthan);
    d.label_panel.less_than = [...lt];
    persistDraft(); renderDerived();
  } else if (t.tagName === 'SELECT' && t.dataset.bind) {
    setPath(d, t.dataset.bind, t.value); persistDraft(); renderDerived();
  } else if (t.dataset.final) {
    renderDerived(); // show the "you" source once editing is done
  } else if (t.dataset.percent !== undefined || /ingredients\.\d+\.percent/.test(t.dataset.bind || '')) {
    $('#ingredients').innerHTML = renderIngredientRows(d);
  }
}

function onReviewClick(e) {
  const t = e.target.closest('[data-action],[data-reset]');
  if (!t) return;
  const d = state.draft;
  if (t.dataset.reset) {
    delete d.manual[t.dataset.reset];
    persistDraft(); renderDerived();
    return;
  }
  const i = +t.dataset.i;
  switch (t.dataset.action) {
    case 'add-serving': d.servings.push({ label: '', grams: null }); break;
    case 'del-serving': d.servings.splice(i, 1); break;
    case 'add-panel': d.label_panel = { serving_text: '', serving_g: null, servings_per_container: null, basis: 'serving', values: {}, less_than: [] }; break;
    case 'del-panel': if (!confirm('Remove the nutrition table?')) return; d.label_panel = null; break;
    case 'add-ing': d.ingredients.push({ name_original: '', name: '', percent: null, per100g: {}, composition_source: 'manual' }); break;
    case 'del-ing': d.ingredients.splice(i, 1); break;
    default: return;
  }
  persistDraft();
  const y = window.scrollY;
  renderReview().then(() => window.scrollTo(0, y));
}

async function saveDraft() {
  const d = state.draft;
  if (!d.name.trim()) { toast('Give the food an English name first.'); $('[data-bind="name"]').focus(); return; }
  const c = computeDraft(d);
  const now = new Date().toISOString();
  const id = d.id || newFoodId(d.name);
  const per100g = {};
  const sources = {};
  for (const n of NUTRIENTS) {
    per100g[n.key] = roundForStorage(n.key, c.values[n.key]);
    sources[n.key] = per100g[n.key] === null ? null : c.sources[n.key];
  }
  const btn = $('#save');
  btn.disabled = true; btn.textContent = 'Saving…';
  const newPhotos = [];
  if (state.settings.storePhotos) {
    let n = (d.existingPhotos || []).length;
    for (const ph of d.photos) {
      n += 1;
      try { newPhotos.push({ path: `photos/${id}/${n}.jpg`, base64: await shrinkForStorage(ph) }); } catch { /* skip */ }
    }
  }
  const food = {
    schema: SCHEMA_VERSION,
    id,
    name: d.name.trim(),
    name_original: d.name_original?.trim() || '',
    brand: d.brand?.trim() || '',
    net_weight_g: d.net_weight_g,
    barcode: (d.barcode || '').trim(),
    servings: d.servings.filter(s => s.label && s.grams > 0),
    per100g,
    sources,
    label_panel: d.label_panel,
    ingredients: d.ingredients.map(({ name_original, name, percent, per100g: comp, composition_source }) => ({ name_original, name, percent, per100g: comp, composition_source })),
    allergens: d.allergens || '',
    checks: c.checks,
    notes: d.notes || '',
    photos: [...(d.existingPhotos || []), ...newPhotos.map(p => p.path)],
    created_at: d.created_at || now,
    updated_at: now,
  };
  await db.saveFood(food, newPhotos);
  await db.kvDel('draft');
  state.draft = null;
  toast('Saved');
  location.hash = `#/food/${encodeURIComponent(id)}`;
  runSync({ quiet: true });
}

async function loadPhotos() {
  for (const img of $$('img[data-photo]')) {
    try {
      const b64 = await db.getPhoto(img.dataset.photo, github());
      if (b64) img.src = `data:image/jpeg;base64,${b64}`;
    } catch { /* offline */ }
  }
}

// ---------------------------------------------------------------------------
// Library
// ---------------------------------------------------------------------------

let libraryQuery = '';

async function renderLibrary() {
  const stale = navGuard();
  const foods = await db.allFoods();
  const q = libraryQuery.toLowerCase();
  const list = foods.filter(f => !q || [f.name, f.brand, f.name_original].join(' ').toLowerCase().includes(q));
  const last = await db.kvGet('lastSync');
  if (stale()) return;
  view().innerHTML = `
    <h1>Foods</h1>
    <a class="btn primary" href="#/scan">Scan a label</a>
    <div class="row gap center-v">
      <input type="search" id="search" class="grow" placeholder="Search ${foods.length} foods" value="${esc(libraryQuery)}">
      <button class="btn small" id="sync-now">Sync</button>
    </div>
    <p class="muted small" id="sync-status">${esc(state.syncStatus || (last ? `Last synced ${new Date(last).toLocaleString()}` : github().configured ? 'Not synced yet' : 'GitHub not set up'))}</p>
    <div class="food-list">
      ${list.map(f => `
        <a class="food-item" href="#/food/${encodeURIComponent(f.id)}">
          <div class="grow">
            <div class="food-name">${esc(f.name)}${f._pending ? ' <span class="pill">not synced</span>' : ''}</div>
            <div class="muted small">${esc([f.brand, f.name_original].filter(Boolean).join(' · '))}</div>
          </div>
          <div class="food-kcal"><b>${f.per100g?.energy_kcal == null ? '—' : Math.round(f.per100g.energy_kcal)}</b><div class="muted tiny">kcal/100 g</div></div>
        </a>`).join('') || `<p class="muted">${foods.length ? 'No matches.' : 'No foods yet. Scan one from the New tab.'}</p>`}
    </div>
    ${foods.length ? '<button class="btn small" id="export">Download CSV</button>' : ''}
  `;
  const search = $('#search');
  search.oninput = e => {
    libraryQuery = e.target.value;
    const pos = e.target.selectionStart;
    renderLibrary().then(() => { const s = $('#search'); s.focus(); s.setSelectionRange(pos, pos); });
  };
  $('#sync-now').onclick = () => runSync();
  $('#export')?.addEventListener('click', () => {
    const blob = new Blob([db.libraryCsv(foods)], { type: 'text/csv' });
    download(blob, 'food-library.csv');
  });
}


// ---------------------------------------------------------------------------
// Food detail
// ---------------------------------------------------------------------------

async function renderFood(id) {
  const stale = navGuard();
  const food = await db.getFood(id);
  if (stale()) return;
  if (!food) { view().innerHTML = '<p>Food not found.</p><a href="#/library">Back to library</a>'; return; }
  const values = NUTRIENTS.filter(n => food.per100g[n.key] !== null && food.per100g[n.key] !== undefined);
  const missing = REQUIRED.filter(k => food.per100g[k] === null || food.per100g[k] === undefined);
  view().innerHTML = `
    <a href="#/library" class="back">‹ Library</a>
    <h1>${esc(food.name)}</h1>
    <p class="muted">${esc([food.brand, food.name_original].filter(Boolean).join(' · '))}</p>
    ${missing.length ? `<div class="banner warn">Missing ${missing.map(k => NUTRIENT_BY_KEY[k].label.toLowerCase()).join(', ')}. Edit the food to add ${missing.length > 1 ? 'them' : 'it'}.</div>` : ''}
    <div class="row gap">
      <button class="btn primary grow" id="log-it">Log it</button>
      <a class="btn" href="#/label/${encodeURIComponent(food.id)}">Label image</a>
      <button class="btn" id="edit">Edit</button>
    </div>
    <section class="card">
      <h2>Per 100 g</h2>
      <table class="results">
        <tbody>${values.map(n => `<tr><td>${n.label}</td><td class="num">${fmt(food.per100g[n.key], n.unit)}</td><td class="muted tiny">${SOURCE_LABEL[food.sources?.[n.key]] || ''}</td></tr>`).join('')}</tbody>
      </table>
    </section>
    ${food.servings?.length ? `<section class="card"><h2>Serving sizes</h2><ul>${food.servings.map(s => `<li>${esc(s.label)}: ${s.grams} g (${fmt(food.per100g.energy_kcal * s.grams / 100, 'kcal')})</li>`).join('')}</ul></section>` : ''}
    ${food.checks?.length ? `<section class="card"><h2>Checks</h2><div id="checks"></div></section>` : ''}
    ${food.ingredients?.length ? `<section class="card"><h2>Ingredients</h2><ol class="small">${food.ingredients.map(i => `<li>${esc(i.name)}${i.percent !== null ? ` <b>${i.percent}%</b>` : ''} <span class="muted">${esc(i.name_original)}</span></li>`).join('')}</ol>${food.allergens ? `<p class="small">Allergens: ${esc(food.allergens)}</p>` : ''}</section>` : ''}
    ${food.notes ? `<section class="card"><h2>Notes</h2><p>${esc(food.notes)}</p></section>` : ''}
    ${food.photos?.length ? `<section class="card"><h2>Photos</h2><div class="photo-grid">${food.photos.map(p => `<div class="thumb"><img data-photo="${esc(p)}" alt=""></div>`).join('')}</div></section>` : ''}
    <p class="muted tiny">Saved ${new Date(food.updated_at).toLocaleString()} · ${esc(food.id)}</p>
    <button class="btn small danger-outline" id="delete">Delete food</button>
  `;
  if (food.checks?.length) renderChecks(food.checks);
  loadPhotos();
  $('#log-it').onclick = () => { setAddQuery(food.name); location.hash = `#/add/${localToday()}`; };
  $('#edit').onclick = async () => {
    state.draft = draftFromFood(food);
    await db.kvSet('draft', state.draft);
    location.hash = '#/review';
  };
  $('#delete').onclick = async () => {
    if (!confirm(`Delete ${food.name}? This also removes it from GitHub on the next sync.`)) return;
    await db.deleteFood(food.id);
    location.hash = '#/library';
    runSync({ quiet: true });
  };
}

// ---------------------------------------------------------------------------
// Label image
// ---------------------------------------------------------------------------

async function renderLabel(id) {
  const stale = navGuard();
  const food = await db.getFood(id);
  if (stale()) return;
  if (!food) { location.hash = '#/library'; return; }
  const options = [{ label: '100 g', grams: 100 }, ...(food.servings || [])];
  const missing = REQUIRED.filter(k => food.per100g[k] === null || food.per100g[k] === undefined);
  view().innerHTML = `
    <a href="#/food/${encodeURIComponent(food.id)}" class="back">‹ ${esc(food.name)}</a>
    <h1>Label image</h1>
    ${missing.length ? `<div class="banner warn"><b>${missing.map(k => NUTRIENT_BY_KEY[k].label).join(', ')} missing.</b> The label will leave ${missing.length > 1 ? 'them' : 'it'} out, and MacroFactor will treat ${missing.length > 1 ? 'them' : 'it'} as unknown. <a href="#" id="fix">Edit the food</a> to add ${missing.length > 1 ? 'them' : 'it'}.</div>` : ''}
    <label class="field">Label shows values for
      <select id="basis">${options.map((o, i) => `<option value="${i}">${esc(o.label)} (${o.grams} g)</option>`).join('')}</select>
    </label>
    <p class="muted small">100 g is the most precise choice: MacroFactor can then log any amount in grams. Add your own serving sizes in MacroFactor afterwards if you want them.</p>
    <img id="label-img" class="label-preview" alt="Nutrition Facts label">
    <div class="row gap">
      <button class="btn primary grow" id="save-label">Save label image</button>
      <button class="btn" id="share-label">Share</button>
    </div>
    <h2>Front of pack</h2>
    <p class="muted small">For MacroFactor's product photo step, if it asks for one.</p>
    <img id="front-img" class="label-preview" alt="Front card">
    <div class="row gap">
      <button class="btn grow" id="save-front">Save front image</button>
    </div>
    <p class="muted small">Saved images go to your Downloads folder, which gallery apps show. In MacroFactor, create a food from a label and pick the image from your gallery.</p>
  `;
  $('#fix')?.addEventListener('click', async ev => {
    ev.preventDefault();
    state.draft = draftFromFood(food);
    await db.kvSet('draft', state.draft);
    location.hash = '#/review';
  });
  const base = (food.name || 'food').replace(/[^\w-]+/g, '-').slice(0, 40);
  let labelBlob, frontBlob;
  const draw = async () => {
    const opt = options[+$('#basis').value];
    const c = drawNutritionLabel(document.createElement('canvas'), food.per100g, opt);
    labelBlob = await canvasToBlob(c);
    $('#label-img').src = URL.createObjectURL(labelBlob);
  };
  await draw();
  const fc = drawFrontCard(document.createElement('canvas'), food);
  frontBlob = await canvasToBlob(fc);
  $('#front-img').src = URL.createObjectURL(frontBlob);
  $('#basis').onchange = draw;
  $('#save-label').onclick = () => download(labelBlob, `${base}-nutrition.png`);
  $('#save-front').onclick = () => download(frontBlob, `${base}-front.png`);
  $('#share-label').onclick = async () => {
    const file = new File([labelBlob], `${base}-nutrition.png`, { type: 'image/png' });
    if (navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file], title: food.name }); } catch { /* cancelled */ }
    } else toast('Sharing images isn\'t supported here. Use Save instead.');
  };
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

function renderSettings() {
  const s = state.settings;
  view().innerHTML = `
    <h1>Settings</h1>
    <p class="muted small">Everything here stays on this phone.</p>

    <section class="card">
      <h2>Gemini (reads the labels)</h2>
      <label class="field">API key <input type="password" id="geminiKey" value="${esc(s.geminiKey)}" autocomplete="off"></label>
      <p class="muted small">Get a free key at <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">aistudio.google.com/apikey</a>. No card needed.</p>
      <label class="field">Model
        <select id="model"><option value="${esc(s.model)}">${esc(s.model || 'Pick automatically')}</option></select>
      </label>
      <button class="btn small" id="load-models">Load models</button>
    </section>

    <section class="card">
      <h2>GitHub (where the library is kept)</h2>
      <label class="field">Owner <input id="ghOwner" value="${esc(s.ghOwner)}" autocapitalize="off" placeholder="your GitHub username"></label>
      <div class="row gap">
        <label class="field grow">Repo <input id="ghRepo" value="${esc(s.ghRepo)}" autocapitalize="off"></label>
        <label class="field w-num">Branch <input id="ghBranch" value="${esc(s.ghBranch)}" autocapitalize="off"></label>
      </div>
      <label class="field">Token <input type="password" id="ghToken" value="${esc(s.ghToken)}" autocomplete="off"></label>
      <details class="small"><summary>How to make the token</summary>
        <ol>
          <li>Open <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">github.com/settings/personal-access-tokens/new</a>.</li>
          <li>Under <b>Repository access</b>, choose <b>Only select repositories</b> and pick your private library repo.</li>
          <li>Under <b>Permissions → Repository permissions</b>, set <b>Contents</b> to <b>Read and write</b>. Leave everything else alone.</li>
          <li>Set an expiry, generate it, and paste it here.</li>
        </ol>
      </details>
      <button class="btn small" id="test-gh">Test connection</button>
      <p class="small" id="gh-result"></p>
      <label class="check-row"><input type="checkbox" id="storePhotos" ${s.storePhotos ? 'checked' : ''}> Also save label photos to the repo</label>
    </section>

    <div id="tracker-settings"></div>

    <section class="card">
      <h2>This phone</h2>
      <button class="btn small danger-outline" id="reset">Clear local copy</button>
      <p class="muted small">Removes the library from this phone only, including changes not yet synced. Sync again to bring it back from GitHub.</p>
    </section>
  `;
  const bind = (id, key, prop = 'value') => {
    $(`#${id}`).addEventListener('change', e => { state.settings[key] = e.target[prop]; saveSettings(); });
  };
  bind('geminiKey', 'geminiKey'); bind('model', 'model');
  bind('ghOwner', 'ghOwner'); bind('ghRepo', 'ghRepo'); bind('ghBranch', 'ghBranch'); bind('ghToken', 'ghToken');
  bind('storePhotos', 'storePhotos', 'checked');

  $('#load-models').onclick = async () => {
    const key = $('#geminiKey').value.trim();
    if (!key) { toast('Enter the API key first.'); return; }
    try {
      const models = await listModels(key);
      const best = pickDefaultModel(models);
      const current = state.settings.model || best;
      $('#model').innerHTML = models.map(m => `<option value="${esc(m.id)}" ${m.id === current ? 'selected' : ''}>${esc(m.id)}${m.id === best ? ' (recommended)' : ''}</option>`).join('');
      state.settings.model = current; saveSettings();
      toast(`${models.length} models loaded`);
    } catch (e) { toast(e.message, 5000); }
  };
  $('#test-gh').onclick = async () => {
    const out = $('#gh-result');
    out.textContent = 'Checking…';
    try {
      const info = await github().check();
      const parts = [info.private ? '✓ Connected. The repo is private.' : '⚠ Connected, but this repo is PUBLIC: anyone can see your foods.'];
      if (info.canWrite === false) parts.push('⚠ The token can\'t write to it.');
      out.textContent = parts.join(' ');
      runSync({ quiet: true });
    } catch (e) { out.textContent = e.message; }
  };
  renderTrackerSettings($('#tracker-settings'));
  $('#reset').onclick = async () => {
    if (!confirm('Clear the library from this phone? Unsynced changes will be lost.')) return;
    await db.resetLocal();
    toast('Local copy cleared');
    updateStatusUI();
  };
}

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

window.addEventListener('hashchange', () => { freshView(); route(); });
window.addEventListener('online', () => runSync({ quiet: true }));
window.addEventListener('offline', () => updateStatusUI());
// Try to send waiting changes when the app goes to the background.
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState === 'hidden' && (await db.pendingCount())) runSync({ quiet: true });
});
// Every local change is saved to GitHub a moment later.
db.onLocalChange(() => { updateStatusUI(); scheduleSync(); });
// After a sync brings in changes from another device, refresh read-only screens.
onSynced(() => {
  const busy = document.activeElement && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
  const h = location.hash || '#/dashboard';
  if (!busy && !document.querySelector('dialog[open]') && /^#\/(dashboard|today|day|insights|library|strategy|more)/.test(h)) { freshView(); route(); }
});

applyTheme();
$('#plus').onclick = openPlusSheet;
db.requestPersistence();
route();
updateStatusUI();
if (navigator.onLine) runSync({ quiet: true });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
