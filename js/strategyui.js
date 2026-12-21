// Strategy tab: goal, macro program, weekly check-in, and their wizards.
// The maths lives in strategy.js; this file only draws and saves.

import * as db from './store.js';
import { $, $$, esc, toast, freshView, kcal, round, inputVal, navGuard, niceDate } from './ui.js';
import { addDays, localToday } from './expenditure.js';
import { computeExpenditure, suspiciousDays, recentAverage } from './insights.js';
import { monthOf, getDay, liveEntries, nowIso } from './diary.js';
import { profileDoc, openWeighIn, MACROS } from './tracker.js';
import {
  DIETS, FLOORS, PROTEIN, TRAINING, GOAL_TYPES, WEEKDAYS, WD_SHORT, TISSUE_KCAL_PER_KG, CHECKIN_SMOOTHING, COACHED_SHIFT,
  normalizeGoal, rateBand, weeklyKg, averageBudget, projectedEnd, goalProgress, displayTrend, fatFloor, proteinPerKg,
  buildProgram, checkinProposal, nextCheckin, weekdayIndex, avgOf,
} from './strategy.js';

const num = v => { const n = parseFloat(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? n : null; };
const longDate = iso => niceDate(iso, { day: 'numeric', month: 'short', year: 'numeric' });
const shortDate = iso => niceDate(iso, { day: 'numeric', month: 'short' });
const signed = (v, d = 2) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(round(v, d)).toFixed(d)}`;

async function loadCtx() {
  const months = await db.allMonths();
  const doc = await profileDoc();
  const mf = await db.getDoc('mfHistory');
  const result = computeExpenditure(months, doc);
  const today = localToday();
  const cur = (result.series || []).filter(r => r.date <= today).at(-1) || null;
  const trendOn = d => displayTrend(mf?.trend, result.weights, d);
  return {
    months, doc, mf, result, today, cur, trendOn,
    expenditure: cur ? Math.round(cur.expenditure) : null,
    trend: trendOn(today),
    goal: normalizeGoal(doc.goal),
    heightCm: doc.profile?.height_cm || null,
  };
}

const saveDoc = async patch => db.setDoc('profile', { ...(await profileDoc()), ...patch });

// Makes `program` the current one from today; the old one is kept so past
// days still show the targets they had.
async function startProgram(program, today, extra = {}) {
  const doc = await profileDoc();
  const next = { ...program, created: today, from: today };
  let history = doc.program_history || [];
  if (doc.program?.days?.length === 7 && doc.program.from !== today) history = [{ ...doc.program, to: addDays(today, -1) }, ...history].slice(0, 100);
  // Pin the check-in day so a new program never moves it.
  const checkin = { ...(doc.checkin || {}), ...(extra.checkin || {}) };
  if (checkin.day === undefined || checkin.day === null) checkin.day = doc.program?.created ? weekdayIndex(doc.program.created) : weekdayIndex(today);
  await saveDoc({ program: next, program_history: history, ...extra, checkin });
}

function dayBlocks(days, today) {
  const ti = today ? weekdayIndex(today) : -1;
  return `<div class="day-blocks">${days.map((d, i) => `
    <div class="dblock ${i === ti ? 'today' : ''}">
      <div class="db-day">${WD_SHORT[i]}</div>
      <div class="db-kcal">${kcal(d.energy_kcal)}</div>
      <div class="db-m" style="--c:var(--c-pro)">${round(d.protein_g, 0)}<small>P</small></div>
      <div class="db-m" style="--c:var(--c-fat)">${round(d.fat_g, 0)}<small>F</small></div>
      <div class="db-m" style="--c:var(--c-carb)">${round(d.carbs_g, 0)}<small>C</small></div>
    </div>`).join('')}</div>`;
}

function checkRing(left) {
  const r = 26; const c = 2 * Math.PI * r;
  const f = Math.max(0, Math.min(1, (7 - Math.max(0, left)) / 7));
  return `<svg class="ci-ring" viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="${r}" class="ring-bg"/>
    <circle cx="32" cy="32" r="${r}" stroke="var(--accent)" stroke-dasharray="${(c * f).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 32 32)"/>
    <text x="32" y="37" text-anchor="middle">${left <= 0 ? '✓' : left}</text></svg>`;
}

const styleTitle = s => ({ coached: 'Coached program', collaborative: 'Collaborative program', manual: 'Manual program' }[s] || 'Program');
function prefsLine(p) {
  if (!p) return '';
  if (p.style === 'coached') return `${DIETS[p.prefs.diet]?.label || 'Balanced'} · ${PROTEIN[p.prefs.protein]?.label || 'Moderate'} protein · ${FLOORS[p.prefs.floor]?.label || 'Standard'} floor`;
  if (p.style === 'collaborative') return `${round(p.prefs.protein_g, 0)} g protein · carbs ${Math.round((p.prefs.carbShare ?? 0.5) * 100)}% of the rest`;
  return 'Your own targets, never changed automatically';
}

// ---------------------------------------------------------------------------
// Strategy overview
// ---------------------------------------------------------------------------

export async function renderStrategy() {
  const stale = navGuard();
  const c = await loadCtx();
  if (stale()) return;
  const root = freshView();
  const { doc, today, goal, trend, cur } = c;
  const program = doc.program?.days?.length === 7 ? doc.program : null;
  const ci = nextCheckin(doc.checkin, program, today);
  const history = doc.goal_history || [];
  const fixed = doc.goals || {};

  const g = goal;
  const end = g ? projectedEnd(g, trend, today) : null;
  const prog = g ? goalProgress(g, trend) : null;
  const kgNow = g && trend ? weeklyKg(g, trend) : null;

  root.innerHTML = `
    <header class="page-head"><h1>Strategy</h1></header>
    <div class="chip-row">
      <a class="chip" href="#/goal/new">New goal</a>
      ${g ? '<a class="chip" href="#/goal/edit">Edit goal</a>' : ''}
      <a class="chip" href="#/program/new">New program</a>
      ${program ? '<a class="chip" href="#/program/edit">Edit program</a>' : ''}
      ${program && program.style !== 'manual' ? '<a class="chip" href="#/checkin-day">Change check-in day</a>' : ''}
    </div>

    ${ci ? `
    <section class="card ci-card ${ci.due ? 'due' : ''}">
      ${checkRing(ci.daysLeft)}
      <div class="grow">
        <h2>${ci.due ? 'Check-in ready' : `${ci.daysLeft} day${ci.daysLeft === 1 ? '' : 's'} until check-in`}</h2>
        <p class="muted small">${ci.due ? 'Review last week and update your targets.' : `Every ${WEEKDAYS[doc.checkin?.day ?? weekdayIndex(program.created || today)]} · next ${esc(shortDate(ci.next))}`}</p>
      </div>
      ${ci.due ? '<a class="btn primary small" href="#/checkin">Check in</a>' : ''}
    </section>` : ''}

    <section class="card">
      ${program ? `
        <div class="row center-v"><h2 class="grow">${styleTitle(program.style)}</h2><span class="muted tiny">since ${esc(shortDate(program.from || program.created || today))}</span></div>
        <p class="muted small">${esc(prefsLine(program))}</p>
        ${dayBlocks(program.days, today)}
        <p class="muted tiny">Average ${kcal(avgOf(program.days))} kcal a day · ${kcal(program.days.reduce((s, d) => s + d.energy_kcal, 0))} kcal a week</p>
        ${program.style !== 'manual' ? '<a class="small" href="#/program/summary">How your program was designed</a>' : ''}`
      : `<h2>Macro program</h2><p class="muted">No program yet. A program turns your goal and expenditure into daily calorie and macro targets.</p>
         <a class="btn primary small" href="#/program/new">Create a program</a>`}
    </section>

    <section class="card">
      ${g ? `
        <div class="row center-v"><h2 class="grow">${GOAL_TYPES[g.type].title}</h2><span class="muted tiny">${esc(shortDate(g.start_date || today))} – Now</span></div>
        <div class="goal-stats">
          <div><b>${Number(g.weight_kg).toFixed(1)}</b><span>goal kg</span></div>
          ${g.type === 'maintain' ? `<div><b>±0.7</b><span>kg range</span></div>` : `
          <div><b>${kgNow === null ? '—' : signed(kgNow)}</b><span>kg / week now</span></div>
          <div><b>${signed(g.rate_pct)}%</b><span>body wt / week</span></div>`}
        </div>
        ${prog !== null ? `
        <div class="goal-track"><div class="meter"><span style="width:${(prog * 100).toFixed(1)}%"></span></div>
          <div class="row tiny muted"><span class="grow">Start ${round(g.start_weight_kg, 1)?.toFixed(1)} kg</span><span>Now ${trend.toFixed(1)}</span><span class="grow right">Goal ${Number(g.weight_kg).toFixed(1)}</span></div></div>` : ''}
        ${g.type === 'maintain' && trend ? `<p class="small">${Math.abs(trend - g.weight_kg) <= 0.7 ? 'Your trend is within 0.7 kg of your goal, so targets match your expenditure.' : `Your trend (${trend.toFixed(1)} kg) is outside the 0.7 kg range, so targets nudge you back at 0.15% of body weight a week.`}</p>` : ''}
        ${end ? `<p class="muted small">Estimated to reach ${Number(g.weight_kg).toFixed(1)} kg around <b>${esc(longDate(end))}</b>.</p>` : ''}
        <div class="row gap">
          <a class="btn small" href="#/goal/edit">Edit goal</a>
          ${history.length ? '<button class="btn small" id="reopen">Reopen previous</button>' : ''}
          <a class="btn small" href="#/goal/history">Goal history</a>
        </div>`
      : `<h2>Goal</h2><p class="muted">No goal yet.</p><a class="btn primary small" href="#/goal/new">Set a goal</a>`}
    </section>

    <section class="card">
      <h2>Expenditure</h2>
      ${cur ? `<p><b>${kcal(cur.expenditure)}</b> kcal a day${trend ? ` · trend weight <b>${trend.toFixed(1)}</b> kg` : ''}</p>
        ${program?.expenditure_basis && program.style !== 'manual' ? `<p class="muted tiny">Your program was last set from ${kcal(program.expenditure_basis)} kcal. Check-ins bring it closer.</p>` : ''}`
      : `<p class="muted">${esc(c.result.error || 'Log food and weigh-ins to get an estimate.')}</p>`}
    </section>

    <section class="card">
      <h2>Fiber and sodium</h2>
      <p class="muted small">Fixed targets, kept the same every day.</p>
      <div class="row gap">
        <label class="field grow">Fiber (g)<input id="t-fiber" inputmode="decimal" value="${inputVal(fixed.fiber_g)}"></label>
        <label class="field grow">Sodium limit (mg)<input id="t-sodium" inputmode="decimal" value="${inputVal(fixed.sodium_mg)}"></label>
      </div>
      <button class="btn small" id="save-fixed">Save</button>
    </section>
  `;

  $('#save-fixed').onclick = async () => {
    const goals = { ...(await profileDoc()).goals, fiber_g: num($('#t-fiber').value), sodium_mg: num($('#t-sodium').value) };
    await saveDoc({ goals });
    toast('Saved');
  };
  $('#reopen')?.addEventListener('click', async () => {
    const prev = history[0];
    if (!confirm(`Reopen your previous goal (${GOAL_TYPES[normalizeGoal(prev).type].label.toLowerCase()}, ${Number(prev.weight_kg).toFixed(1)} kg from ${longDate(prev.start_date)})? This deletes your current goal.`)) return;
    const { end_date, end_weight_kg, ...goalBack } = prev;
    await saveDoc({ goal: goalBack, goal_history: history.slice(1) });
    goalWizard = { mode: 'edit', step: 'after' };
    location.hash = '#/goal/edit';
  });
}

// ---------------------------------------------------------------------------
// Goal wizard
// ---------------------------------------------------------------------------

let goalWizard = null;

export async function renderGoalWizard(mode) {
  const stale = navGuard();
  const c = await loadCtx();
  if (stale()) return;
  const root = freshView();
  const { today, trend, expenditure } = c;
  const existing = c.goal;
  if (!goalWizard || goalWizard.mode !== mode) {
    const base = mode === 'edit' && existing ? existing : null;
    goalWizard = {
      mode,
      step: mode === 'edit' ? (base ? 'target' : 'type') : 'type',
      type: base?.type || 'lose',
      weight: base?.weight_kg ?? (trend ? Math.round(trend) : 60),
      pct: base?.rate_pct ? Math.abs(base.rate_pct) : 0.5,
    };
  }
  const w = goalWizard;
  if (!trend || expenditure === null) {
    root.innerHTML = `<header class="page-head"><h1>${mode === 'edit' ? 'Edit goal' : 'New goal'}</h1></header>
      <div class="banner">A goal needs your trend weight and expenditure. ${esc(c.result.error || 'Add weigh-ins and log food first.')}</div>
      <a class="btn" href="#/strategy">Back</a>`;
    return;
  }
  const draft = () => ({ type: w.type, weight_kg: round(w.weight, 1), rate_pct: w.type === 'maintain' ? 0 : (w.type === 'lose' ? -1 : 1) * w.pct, start_date: today, start_weight_kg: round(trend, 2) });
  const back = (to) => `<button class="btn" data-go="${to}">Back</button>`;

  if (w.step === 'type') {
    root.innerHTML = `
      <header class="page-head"><h1>New goal</h1><a class="icon-btn" href="#/strategy">Cancel</a></header>
      <p class="muted">What would you like to do? Your trend weight is ${trend.toFixed(1)} kg.</p>
      <div class="choices">${Object.entries(GOAL_TYPES).map(([k, v]) => `
        <label class="choice big"><input type="radio" name="gt" value="${k}" ${w.type === k ? 'checked' : ''}><span><b>${v.label}</b></span></label>`).join('')}</div>
      <button class="btn primary big" data-go="target">Next</button>`;
  } else if (w.step === 'target') {
    const lo = Math.floor(Math.min(trend, w.weight) - 25), hi = Math.ceil(Math.max(trend, w.weight) + 25);
    const maxPct = w.type === 'gain' ? 1 : 1.5;
    root.innerHTML = `
      <header class="page-head"><h1>${mode === 'edit' ? 'Edit goal' : GOAL_TYPES[w.type].label}</h1><a class="icon-btn" href="#/strategy">Cancel</a></header>
      <section class="card">
        <h2>${w.type === 'maintain' ? 'Weight to maintain' : 'Target weight'}</h2>
        <div class="big-num"><span id="w-out"></span> <small>kg</small></div>
        <input type="range" id="w" min="${lo}" max="${hi}" step="0.1" value="${w.weight}">
        <div class="row gap center-v"><label class="field grow">Or type it<input id="w-type" inputmode="decimal" value="${w.weight}"></label><span class="muted small">Trend now ${trend.toFixed(1)} kg</span></div>
        <p class="small warn-text" id="w-warn" hidden></p>
      </section>
      ${w.type !== 'maintain' ? `
      <section class="card">
        <h2>Goal rate</h2>
        <div class="big-num"><span id="r-out"></span><small>% of body weight / week</small></div>
        <div class="band" id="r-band"></div>
        <input type="range" id="r" min="0.05" max="${maxPct}" step="0.01" value="${w.pct}">
        <p class="muted small" id="r-kg"></p>
      </section>` : `
      <section class="card"><p class="small">Targets match your expenditure while your trend stays within 0.7 kg of this weight. Outside that, they nudge you back at 0.15% of body weight a week.</p></section>`}
      <section class="card stat-pair">
        <div><b id="budget"></b><span>kcal initial daily budget</span></div>
        <div><b id="end"></b><span>projected end date</span></div>
      </section>
      <div class="row gap">${mode === 'new' ? back('type') : ''}<button class="btn primary grow" data-go="summary" id="to-sum">Next</button></div>`;
    const upd = () => {
      $('#w-out').textContent = Number(w.weight).toFixed(1);
      const d = draft();
      const wrong = (w.type === 'lose' && w.weight >= trend) || (w.type === 'gain' && w.weight <= trend);
      $('#w-warn').hidden = !wrong;
      $('#w-warn').textContent = wrong ? `To ${w.type} weight, the target must be ${w.type === 'lose' ? 'below' : 'above'} your trend of ${trend.toFixed(1)} kg.` : '';
      $('#to-sum').disabled = wrong;
      if ($('#r-out')) {
        $('#r-out').textContent = `${w.type === 'lose' ? '−' : '+'}${w.pct.toFixed(2)}`;
        const b = rateBand(w.type, d.rate_pct);
        $('#r-band').textContent = b.label;
        $('#r-band').className = `band ${b.ok ? '' : 'bad'}`;
        const kg = weeklyKg(d, trend);
        $('#r-kg').textContent = `${signed(kg)} kg / week · ${signed(kg * 30.44 / 7, 1)} kg / month at ${trend.toFixed(1)} kg`;
      }
      $('#budget').textContent = kcal(averageBudget(expenditure, d, trend));
      const e = projectedEnd(d, trend, today);
      $('#end').textContent = w.type === 'maintain' ? 'Ongoing' : e ? longDate(e) : '—';
    };
    $('#w').oninput = ev => { w.weight = Number(ev.target.value); $('#w-type').value = w.weight; upd(); };
    $('#w-type').oninput = ev => { const v = num(ev.target.value); if (v && v > 20 && v < 300) { w.weight = v; $('#w').value = v; upd(); } };
    $('#r')?.addEventListener('input', ev => { w.pct = Number(ev.target.value); upd(); });
    upd();
  } else if (w.step === 'summary') {
    const d = draft();
    const budget = averageBudget(expenditure, d, trend);
    const e = projectedEnd(d, trend, today);
    root.innerHTML = `
      <header class="page-head"><h1>Goal summary</h1><a class="icon-btn" href="#/strategy">Cancel</a></header>
      <section class="card sum-list">
        <div class="sum-item"><span class="sum-n">1</span><div><div class="muted tiny">Goal</div><b>${GOAL_TYPES[w.type].label}${w.type === 'maintain' ? ` at ${d.weight_kg.toFixed(1)} kg` : `: ${d.weight_kg.toFixed(1)} kg at ${signed(d.rate_pct)}% body weight a week`}</b>
          ${w.type !== 'maintain' ? `<p class="muted small">That's ${signed(weeklyKg(d, trend))} kg a week now. The kg amount shrinks as your weight changes, because the rate is a share of your body weight.</p>` : ''}</div></div>
        <div class="sum-item"><span class="sum-n">2</span><div><div class="muted tiny">Initial daily budget</div><b>${kcal(budget)} kcal</b>
          <p class="muted small">From your current expenditure (${kcal(expenditure)} kcal)${w.type === 'maintain' ? '' : ` ${budget < expenditure ? 'minus' : 'plus'} ${kcal(Math.abs(budget - expenditure))} kcal for the rate, using ${TISSUE_KCAL_PER_KG.toLocaleString('en-US')} kcal per kg`}. Each week at check-in it's adjusted to keep you on track.</p></div></div>
        <div class="sum-item"><span class="sum-n">3</span><div><div class="muted tiny">Estimated end date</div><b>${w.type === 'maintain' ? 'Ongoing' : e ? esc(longDate(e)) : '—'}</b></div></div>
        ${mode === 'new' && existing ? `<p class="muted tiny">Your current goal moves to your goal history.</p>` : ''}
        ${mode === 'edit' ? `<p class="muted tiny">Editing keeps the start date (${esc(longDate(existing.start_date || today))}) and start weight.</p>` : ''}
      </section>
      <div class="row gap">${back('target')}<button class="btn primary grow" id="save-goal">Save goal</button></div>`;
    $('#save-goal').onclick = async () => {
      const doc = await profileDoc();
      const cur = normalizeGoal(doc.goal);
      let goal, goal_history = doc.goal_history || [];
      if (mode === 'edit' && cur) {
        goal = { ...cur, weight_kg: d.weight_kg, rate_pct: d.rate_pct };
        delete goal.rate_kg_week;
      } else {
        goal = { id: `g${Date.now().toString(36)}`, ...d };
        if (cur) goal_history = [{ ...cur, end_date: today, end_weight_kg: round(trend, 2) }, ...goal_history];
      }
      await saveDoc({ goal, goal_history });
      w.step = 'after';
      toast('Goal saved');
      renderGoalWizard(mode);
    };
  } else if (w.step === 'after') {
    const program = c.doc.program;
    const adaptable = program?.days?.length === 7 && program.style !== 'manual';
    root.innerHTML = `
      <header class="page-head"><h1>Goal saved</h1></header>
      <section class="card">
        ${adaptable ? `<p>Update your program for this goal now, or let your next check-in do it.</p>
          <p class="muted small">Updating now builds your targets straight from today's expenditure with your current program settings.</p>
          <div class="row gap"><a class="btn" href="#/strategy" id="later">At next check-in</a><button class="btn primary grow" id="now">Update program now</button></div>`
        : `<p>${program?.days ? 'Your program is manual, so its targets stay as they are.' : 'Next, create a program to turn this goal into daily targets.'}</p>
           <a class="btn primary" href="${program?.days ? '#/strategy' : '#/program/new'}">${program?.days ? 'Done' : 'Create a program'}</a>`}
      </section>`;
    $('#later')?.addEventListener('click', () => { goalWizard = null; });
    $('#now')?.addEventListener('click', async () => {
      const fresh = await loadCtx();
      const p = buildProgram(program.style, program.prefs, { expenditure: fresh.expenditure, goal: fresh.goal, trend: fresh.trend, heightCm: fresh.heightCm });
      await startProgram(p, fresh.today);
      goalWizard = null;
      toast('Program updated');
      location.hash = '#/strategy';
    });
    return;
  }

  $$('[data-go]').forEach(b => b.addEventListener('click', () => {
    if (w.step === 'type') w.type = $('input[name=gt]:checked').value;
    if (w.step === 'type' && w.type === 'lose' && w.weight >= trend) w.weight = round(trend - 3, 1);
    if (w.step === 'type' && w.type === 'gain' && w.weight <= trend) w.weight = round(trend + 3, 1);
    if (w.step === 'type' && w.type === 'maintain') w.weight = round(trend, 1);
    if (w.step === 'type' && w.type === 'gain' && w.pct > 0.5) w.pct = 0.25;
    w.step = b.dataset.go;
    renderGoalWizard(mode);
  }));
}

export async function renderGoalHistory() {
  const stale = navGuard();
  const c = await loadCtx();
  if (stale()) return;
  const root = freshView();
  const list = [...(c.goal ? [{ ...c.goal, current: true }] : []), ...(c.doc.goal_history || []).map(normalizeGoal)];
  const row = (g, i) => `
    <div class="list-item">
      <div class="grow">
        <b>${esc(GOAL_TYPES[g.type].label)}</b> <span class="muted small">${esc(longDate(g.start_date || c.today))} – ${g.current ? 'Now' : esc(longDate(g.end_date))}</span>
        <div class="small">${g.start_weight_kg ? `${Number(g.start_weight_kg).toFixed(1)} kg → ` : ''}${g.current ? `${c.trend?.toFixed(1) ?? '—'} kg now` : g.end_weight_kg ? `${Number(g.end_weight_kg).toFixed(1)} kg` : '—'} · goal ${Number(g.weight_kg).toFixed(1)} kg${g.type !== 'maintain' ? ` at ${signed(g.rate_pct)}%/wk` : ''}</div>
      </div>
      ${g.current ? '<span class="chip on tiny">Current</span>' : `<button class="btn small danger-outline" data-del="${i - (c.goal ? 1 : 0)}">Delete</button>`}
    </div>`;
  root.innerHTML = `
    <header class="page-head"><h1>Goal history</h1><a class="icon-btn" href="#/strategy">Done</a></header>
    <p class="muted small">Start and end weights are your trend weight on those days.</p>
    <section class="card list">${list.length ? list.map(row).join('') : '<p class="muted">No goals yet.</p>'}</section>`;
  $$('[data-del]').forEach(b => b.addEventListener('click', async () => {
    if (!confirm('Delete this past goal from your history?')) return;
    const h = [...((await profileDoc()).goal_history || [])];
    h.splice(Number(b.dataset.del), 1);
    await saveDoc({ goal_history: h });
    renderGoalHistory();
  }));
}

// ---------------------------------------------------------------------------
// Program wizard
// ---------------------------------------------------------------------------

let progWizard = null;
const COACHED_STEPS = ['diet', 'floor', 'training', 'distribution', 'protein', 'summary'];

function choiceStep(title, desc, name, opts, value) {
  return `<h2 class="wiz-title">${title}</h2>${desc ? `<p class="muted">${desc}</p>` : ''}
    <div class="choices">${opts.map(([k, label, sub]) => `
      <label class="choice big"><input type="radio" name="${name}" value="${k}" ${value === k ? 'checked' : ''}><span><b>${esc(label)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</span></label>`).join('')}</div>`;
}

function designNotes(p, c) {
  const g = c.goal;
  const items = [];
  items.push(['Estimated expenditure', `${kcal(p.expenditure_basis)} kcal`, 'Worked out from the food and weight you\'ve logged.']);
  let why;
  if (!g) why = 'No goal is set, so this matches your expenditure.';
  else if (g.type === 'maintain') why = `To maintain ${Number(g.weight_kg).toFixed(1)} kg.`;
  else why = `To ${g.type} weight at ${Math.abs(g.rate_pct).toFixed(2)}% of body weight a week (${signed(weeklyKg(g, c.trend))} kg now).`;
  if (p.floor_applied) why += ` Raised to your ${FLOORS[p.prefs.floor]?.label.toLowerCase()} floor of ${kcal(FLOORS[p.prefs.floor]?.kcal)} kcal.`;
  if (p.prefs.distribution === 'shift' && p.prefs.highDays?.length) why += ` ${p.prefs.highDays.map(i => WEEKDAYS[i]).join(', ')} get about ${Math.round(COACHED_SHIFT * 100)}% more; the other days give it back.`;
  items.push(['Average target', `${kcal(avgOf(p.days))} kcal`, why]);
  if (p.style === 'coached') {
    items.push(['Target protein', `${round(p.protein_gkg, 1).toFixed(1)} g/kg`, `${PROTEIN[p.prefs.protein]?.label} protein with ${TRAINING[p.prefs.training]?.label.toLowerCase()}, at your trend weight of ${c.trend?.toFixed(1)} kg: ${p.days[0].protein_g} g a day.`]);
    const dietWhy = {
      balanced: 'Fat about 30% of calories; carbs fill the rest.',
      low_fat: 'Fat about 20% of calories; carbs fill the rest.',
      low_carb: 'Carbs capped near 30% of calories (200 g at most); fat fills the rest.',
      keto: 'Carbs kept to about 25 g; fat fills the rest.',
    }[p.prefs.diet];
    items.push(['Diet type', DIETS[p.prefs.diet]?.label, `${dietWhy} Fat never goes under ${p.fat_min_g} g, the minimum for your height.`]);
  } else {
    items.push(['Protein', `${p.prefs.protein_g} g`, 'Your choice.']);
    items.push(['Carbs and fat', `${Math.round((p.prefs.carbShare ?? 0.5) * 100)}% / ${100 - Math.round((p.prefs.carbShare ?? 0.5) * 100)}%`, 'Your split of the calories left after protein. Collaborative programs have no calorie floor or fat minimum.']);
  }
  return `<section class="card sum-list">${items.map(([t, v, s], i) => `
    <div class="sum-item"><span class="sum-n">${i + 1}</span><div><div class="muted tiny">${t}</div><b>${esc(v)}</b><p class="muted small">${esc(s)}</p></div></div>`).join('')}</section>`;
}

export async function renderProgramWizard(mode) {
  const stale = navGuard();
  const c = await loadCtx();
  if (stale()) return;
  const root = freshView();
  const cur = c.doc.program?.days?.length === 7 ? c.doc.program : null;
  if (!progWizard || progWizard.mode !== mode) {
    const style = mode === 'edit' && cur ? cur.style : 'coached';
    const basePrefs = cur?.style === style ? cur.prefs : {};
    progWizard = {
      mode, style,
      step: mode === 'edit' && cur ? (style === 'coached' ? 'diet' : style) : 'style',
      prefs: {
        diet: 'balanced', floor: 'standard', training: 'both', distribution: 'even', highDays: [], protein: 'moderate',
        protein_g: c.trend ? Math.round(2 * c.trend) : 120, carbShare: 0.55, shift: 0.2,
        ...basePrefs,
      },
      manual: (cur?.days || Array(7).fill(null)).map(d => ({ energy_kcal: d?.energy_kcal ?? null, protein_g: d?.protein_g ?? null, fat_g: d?.fat_g ?? null, carbs_g: d?.carbs_g ?? null })),
    };
  }
  const w = progWizard;
  const p = w.prefs;
  const needData = w.style !== 'manual' && (c.expenditure === null || !c.trend);
  const ctx = { expenditure: c.expenditure, goal: c.goal, trend: c.trend, heightCm: c.heightCm };
  const title = mode === 'edit' ? 'Edit program' : 'New program';
  const steps = w.style === 'coached' ? COACHED_STEPS : [w.style, 'summary'];
  const idx = steps.indexOf(w.step);
  const prevStep = w.step === 'style' ? null : idx > 0 ? steps[idx - 1] : (mode === 'new' ? 'style' : null);
  const nextStep = w.step === 'style' ? (w.style === 'coached' ? 'diet' : w.style) : steps[idx + 1];
  const nav = (nextLabel = 'Next') => `<div class="row gap wiz-nav">${prevStep ? `<button class="btn" data-go="${prevStep}">Back</button>` : '<a class="btn" href="#/strategy">Cancel</a>'}<button class="btn primary grow" data-go="${nextStep}">${nextLabel}</button></div>`;
  const dots = w.step === 'style' ? '' : `<div class="wiz-dots">${steps.map((s, i) => `<i class="${i <= idx ? 'on' : ''}"></i>`).join('')}</div>`;
  let body = '';

  if (needData && w.step !== 'style') {
    root.innerHTML = `<header class="page-head"><h1>${title}</h1></header>
      <div class="banner">This program style needs your expenditure and trend weight. ${esc(c.result.error || 'Add weigh-ins and log food first.')} A manual program works without them.</div>
      <a class="btn" href="#/strategy">Back</a>`;
    return;
  }

  if (w.step === 'style') {
    body = choiceStep('Program style', 'How much should the app decide for you?', 'style', [
      ['coached', 'Coached', 'The app sets calories and macros from your goal and preferences, and updates them at each check-in.'],
      ['collaborative', 'Collaborative', 'You choose protein, the carb and fat split and calorie shifts; the app still adjusts calories each week. No floor or fat minimum.'],
      ['manual', 'Manual', 'You set every target. Nothing changes automatically.'],
    ], w.style) + nav();
  } else if (w.step === 'diet') {
    body = choiceStep('Preferred diet', 'This decides how the calories left after protein are shared between carbs and fat.', 'diet', Object.entries(DIETS).map(([k, v]) => [k, v.label, v.desc]), p.diet) + nav();
  } else if (w.step === 'floor') {
    body = choiceStep('Calorie floor', 'A safety limit: daily targets never go below it.', 'floor', Object.entries(FLOORS).map(([k, v]) => [k, `${v.label} (${kcal(v.kcal)} kcal)`, v.desc]), p.floor) + nav();
  } else if (w.step === 'training') {
    body = choiceStep('Training', 'Mainly changes your protein target: lowest with no exercise, higher with cardio, highest with lifting.', 'training', Object.entries(TRAINING).map(([k, v]) => [k, v.label, '']), p.training) + nav();
  } else if (w.step === 'distribution') {
    body = choiceStep('Weekly calories', 'Your weekly total stays the same either way.', 'distribution', [
      ['even', 'Distribute evenly', 'The same targets every day.'],
      ['shift', 'Shift calories', `Pick days that get about ${Math.round(COACHED_SHIFT * 100)}% more; the other days get a little less.`],
    ], p.distribution) + `
      <div id="hd" ${p.distribution === 'shift' ? '' : 'hidden'}><p class="small">Higher days:</p>
        <div class="chips">${WD_SHORT.map((d, i) => `<button class="chip ${p.highDays.includes(i) ? 'on' : ''}" data-hd="${i}">${d}</button>`).join('')}</div></div>` + nav();
  } else if (w.step === 'protein') {
    body = choiceStep('Protein', `At your trend weight (${c.trend.toFixed(1)} kg) with ${TRAINING[p.training].label.toLowerCase()}:`, 'protein',
      Object.entries(PROTEIN).map(([k, v]) => [k, v.label, `${round(proteinPerKg({ protein: k, training: p.training }), 1).toFixed(1)} g/kg · about ${Math.round(proteinPerKg({ protein: k, training: p.training }) * c.trend)} g a day`]), p.protein) + nav('Get program');
  } else if (w.step === 'collaborative') {
    body = `<h2 class="wiz-title">Your macros</h2><p class="muted">Calories still come from your goal and expenditure, and change at each check-in.</p>
      <section class="card">
        <div class="row center-v"><b class="grow">Protein</b><span><b id="pg-out"></b> g · <span id="pk-out"></span> g/kg</span></div>
        <input type="range" id="pg" min="${Math.round(0.8 * c.trend)}" max="${Math.round(3 * c.trend)}" step="1" value="${p.protein_g}">
        <div class="row center-v"><b class="grow">Carbs vs fat</b><span id="cs-out"></span></div>
        <input type="range" id="cs" min="0" max="1" step="0.05" value="${p.carbShare}">
        <p class="muted tiny">Share of the calories left after protein.</p>
        <div class="row center-v"><b class="grow">Higher days</b><span id="sh-out"></span></div>
        <input type="range" id="sh" min="0" max="0.5" step="0.05" value="${p.shift}">
        <div class="chips">${WD_SHORT.map((d, i) => `<button class="chip ${p.highDays.includes(i) ? 'on' : ''}" data-hd="${i}">${d}</button>`).join('')}</div>
      </section>
      <div id="collab-prev"></div>` + nav();
  } else if (w.step === 'manual') {
    const f = k => w.manual.map((d, i) => `<input class="mt-in" data-i="${i}" data-k="${k}" inputmode="decimal" value="${inputVal(d[k])}" aria-label="${WEEKDAYS[i]} ${k}">`);
    const cols = { energy_kcal: f('energy_kcal'), protein_g: f('protein_g'), fat_g: f('fat_g'), carbs_g: f('carbs_g') };
    body = `<h2 class="wiz-title">Your targets</h2><p class="muted">Set each day. The app never changes these on its own.</p>
      <div class="manual-table"><div class="mt-h"></div><div class="mt-h">kcal</div><div class="mt-h">P</div><div class="mt-h">F</div><div class="mt-h">C</div>
      ${WD_SHORT.map((d, i) => `<div class="mt-d">${d}</div>${cols.energy_kcal[i]}${cols.protein_g[i]}${cols.fat_g[i]}${cols.carbs_g[i]}`).join('')}</div>
      <button class="btn small" id="copy-mon">Copy Monday to every day</button>
      <p class="muted tiny" id="mt-check"></p>
      <div class="row gap wiz-nav">${mode === 'new' ? '<button class="btn" data-go="style">Back</button>' : '<a class="btn" href="#/strategy">Cancel</a>'}<button class="btn primary grow" id="save-manual">Start program</button></div>`;
  } else if (w.step === 'summary') {
    const prog = buildProgram(w.style, { ...p, ...(w.style === 'coached' ? {} : { protein_g: p.protein_g }) }, ctx);
    body = `<h2 class="wiz-title">Your macro program is ready</h2>
      ${designNotes(prog, c)}
      ${dayBlocks(prog.days, c.today)}
      <div class="row gap wiz-nav"><button class="btn" data-go="${steps[idx - 1]}">Back</button><button class="btn primary grow" id="start">${mode === 'edit' ? 'Save program' : 'Start program'}</button></div>`;
  }

  root.innerHTML = `<header class="page-head"><h1>${title}</h1><a class="icon-btn" href="#/strategy">Cancel</a></header>${dots}${body}`;

  const readStep = () => {
    if (w.step === 'style') w.style = $('input[name=style]:checked').value;
    for (const k of ['diet', 'floor', 'training', 'distribution', 'protein']) if (w.step === k) p[k] = $(`input[name=${k}]:checked`).value;
  };
  $$('[data-go]').forEach(b => b.addEventListener('click', () => {
    readStep();
    let to = b.dataset.go;
    if (w.step === 'style' && to !== 'style') to = w.style === 'coached' ? 'diet' : w.style;
    w.step = to;
    renderProgramWizard(mode);
  }));
  $$('input[name=distribution]').forEach(r => r.addEventListener('change', () => { $('#hd').hidden = r.value !== 'shift' || !r.checked; }));
  $$('[data-hd]').forEach(b => b.addEventListener('click', () => {
    const i = Number(b.dataset.hd);
    p.highDays = p.highDays.includes(i) ? p.highDays.filter(x => x !== i) : [...p.highDays, i].sort();
    b.classList.toggle('on');
    if (w.step === 'collaborative') collabPreview();
  }));

  function collabPreview() {
    $('#pg-out').textContent = p.protein_g;
    $('#pk-out').textContent = (p.protein_g / c.trend).toFixed(1);
    $('#cs-out').textContent = `${Math.round(p.carbShare * 100)}% carbs · ${100 - Math.round(p.carbShare * 100)}% fat`;
    $('#sh-out').textContent = p.shift && p.highDays.length ? `+${Math.round(p.shift * 100)}%` : 'none';
    const prog = buildProgram('collaborative', p, ctx);
    $('#collab-prev').innerHTML = dayBlocks(prog.days, c.today) + (Math.min(...prog.days.map(d => d.energy_kcal)) < 1200 ? '<p class="small warn-text">Some days are under 1,200 kcal. Collaborative programs have no floor.</p>' : '');
  }
  if (w.step === 'collaborative') {
    $('#pg').oninput = ev => { p.protein_g = Number(ev.target.value); collabPreview(); };
    $('#cs').oninput = ev => { p.carbShare = Number(ev.target.value); collabPreview(); };
    $('#sh').oninput = ev => { p.shift = Number(ev.target.value); collabPreview(); };
    collabPreview();
  }
  if (w.step === 'manual') {
    const check = () => {
      const msgs = w.manual.map((d, i) => {
        if ([d.energy_kcal, d.protein_g, d.fat_g, d.carbs_g].some(v => v === null)) return null;
        const m = 4 * d.protein_g + 9 * d.fat_g + 4 * d.carbs_g;
        return Math.abs(m - d.energy_kcal) > Math.max(50, 0.05 * d.energy_kcal) ? `${WD_SHORT[i]}: macros give ${kcal(m)} kcal` : null;
      }).filter(Boolean);
      $('#mt-check').textContent = msgs.length ? `Check: ${msgs.join(' · ')}.` : '';
    };
    $$('.mt-in').forEach(inp => inp.addEventListener('input', () => { w.manual[Number(inp.dataset.i)][inp.dataset.k] = num(inp.value); check(); }));
    $('#copy-mon').onclick = () => { w.manual = w.manual.map(() => ({ ...w.manual[0] })); renderProgramWizard(mode); };
    $('#save-manual').onclick = async () => {
      if (w.manual.some(d => !d.energy_kcal)) { toast('Enter calories for every day.'); return; }
      const days = w.manual.map(d => ({ energy_kcal: Math.round(d.energy_kcal), protein_g: d.protein_g ?? 0, fat_g: d.fat_g ?? 0, carbs_g: d.carbs_g ?? 0 }));
      await startProgram(buildProgram('manual', { days }, ctx), c.today);
      progWizard = null;
      toast('Program saved');
      location.hash = '#/strategy';
    };
    check();
  }
  $('#start')?.addEventListener('click', async () => {
    const prog = buildProgram(w.style, p, ctx);
    const d = await profileDoc();
    // A new program counts as this week's check-in.
    await startProgram(prog, c.today, { checkin: { ...(d.checkin || {}), day: d.checkin?.day ?? weekdayIndex(c.today), last_date: c.today } });
    progWizard = null;
    toast(mode === 'edit' ? 'Program saved' : 'Program started');
    location.hash = '#/strategy';
  });
}

export async function renderProgramSummary() {
  const stale = navGuard();
  const c = await loadCtx();
  if (stale()) return;
  const root = freshView();
  const p = c.doc.program;
  if (!p?.days || p.style === 'manual') { location.replace('#/strategy'); return; }
  root.innerHTML = `<header class="page-head"><h1>How your program was designed</h1><a class="icon-btn" href="#/strategy">Done</a></header>
    <p class="muted small">${styleTitle(p.style)}, set on ${esc(longDate(p.from || p.created || c.today))}.</p>
    ${designNotes(p, c)}
    ${dayBlocks(p.days, c.today)}
    <p class="muted tiny">Some numbers here are estimates where MacroFactor doesn't publish its formula: protein per level, the low-fat and keto splits, the size of calorie shifts, and how far each check-in moves (${Math.round(CHECKIN_SMOOTHING * 100)}% of an expenditure change).</p>`;
}

// ---------------------------------------------------------------------------
// Check-in day (Strategy > Change check-in day)
// ---------------------------------------------------------------------------

export async function renderCheckinDay() {
  const stale = navGuard();
  const doc = await profileDoc();
  if (stale()) return;
  const root = freshView();
  const today = localToday();
  const program = doc.program?.days?.length === 7 ? doc.program : null;
  if (!program || program.style === 'manual') { location.replace('#/strategy'); return; }
  const current = doc.checkin?.day ?? weekdayIndex(program.created || today);
  let pick = current;
  root.innerHTML = `
    <header class="page-head"><a class="icon-btn" href="#/strategy">Cancel</a><h1 class="grow center">Check-in day</h1>
      <button class="icon-btn accent" id="cid-save" aria-label="Save">✓</button></header>
    <p class="muted">Each week on this day, you review your progress and get updated targets.</p>
    <div class="choices">${WEEKDAYS.map((w, i) => `<label class="choice"><input type="radio" name="cid" value="${i}" ${i === current ? 'checked' : ''}><span><b>${w}</b>${i === current ? '<small>Current</small>' : ''}</span></label>`).join('')}</div>
    <p class="small" id="cid-next"></p>
    <p class="muted small">Changing your check-in day won't reset your goal progress or change your program.</p>`;
  const show = () => {
    const n = nextCheckin({ ...(doc.checkin || {}), day: pick }, program, today);
    $('#cid-next').innerHTML = n.due ? 'Your check-in would be ready <b>now</b>.' : `Next check-in: <b>${esc(niceDate(n.next))}</b> (${n.daysLeft} day${n.daysLeft === 1 ? '' : 's'}).`;
  };
  $$('input[name=cid]').forEach(r => r.addEventListener('change', () => { pick = Number(r.value); show(); }));
  $('#cid-save').onclick = async () => {
    const d = await profileDoc();
    await saveDoc({ checkin: { ...(d.checkin || {}), day: pick } });
    toast(`Check-in day: ${WEEKDAYS[pick]}`);
    location.hash = '#/strategy';
  };
  show();
}

// ---------------------------------------------------------------------------
// Weekly check-in
// ---------------------------------------------------------------------------

export async function renderCheckin() {
  const stale = navGuard();
  const c = await loadCtx();
  if (stale()) return;
  const root = freshView();
  const { doc, today, result, trendOn } = c;
  const program = doc.program?.days?.length === 7 ? doc.program : null;
  if (!program || program.style === 'manual') {
    root.innerHTML = `<header class="page-head"><h1>Check-in</h1></header><p class="muted">Check-ins update coached and collaborative programs. ${program ? 'Your program is manual, so its targets never change on their own.' : 'Create a program first.'}</p><a class="btn" href="#/strategy">Back</a>`;
    return;
  }
  const week = Array.from({ length: 7 }, (_, i) => addDays(today, i - 7));
  const monthsByKey = Object.fromEntries(c.months.map(m => [m.month, m]));
  const dayOf = d => getDay(monthsByKey[monthOf(d)], d);
  const partialCand = suspiciousDays(result, { lookback: 7, today }).filter(s => !dayOf(s.date)?.partial?.value);
  const unlogged = week.filter(d => !liveEntries(dayOf(d)).length);
  const weighIns = Object.entries(result.weights || {}).filter(([d]) => d <= today).sort((a, b) => a[0].localeCompare(b[0]));
  const lastW = weighIns.at(-1);
  const weighedThisWeek = weighIns.filter(([d]) => d >= week[0]).length;
  const updatedDays = (result.series || []).filter(r => week.includes(r.date) && r.updated).length;
  const intake = result.calories ? recentAverage(result.calories, 7, today) : null;
  const tNow = c.trend, tThen = trendOn(addDays(today, -7));
  const proposal = c.expenditure !== null && c.trend ? checkinProposal(program, { expenditure: c.expenditure, goal: c.goal, trend: c.trend, heightCm: c.heightCm }) : null;
  const oldAvg = avgOf(program.days), newAvg = proposal ? avgOf(proposal.days) : null;

  const mod = (title, inner) => `<section class="card module"><h2>${title}</h2>${inner}</section>`;
  root.innerHTML = `
    <header class="page-head"><h1>Weekly check-in</h1><a class="icon-btn" href="#/strategy">Later</a></header>
    <p class="muted small">${esc(shortDate(week[0]))} – ${esc(shortDate(week[6]))}</p>

    ${partialCand.length ? mod('Partly logged days?', `<p class="small">These days look much lower than your expenditure. If you didn't log everything, mark them so the estimate skips them.</p>
      ${partialCand.map(s => `<label class="check-row"><input type="checkbox" data-partial="${s.date}"> ${esc(niceDate(s.date))} · ${kcal(s.calories)} kcal logged</label>`).join('')}`) : ''}

    ${unlogged.length ? mod('Unlogged days', `<p class="small">Days with no food are left out of the estimate, not counted as zero. Tick any day you actually fasted.</p>
      ${unlogged.map(d => `<label class="check-row"><input type="checkbox" data-fast="${d}" ${dayOf(d)?.fasted?.value ? 'checked' : ''}> ${esc(niceDate(d))} · fasted (0 kcal)</label>`).join('')}`) : ''}

    ${mod('Weigh-in', `<p class="small">${lastW ? `Last weigh-in: <b>${Number(lastW[1]).toFixed(1)} kg</b> on ${esc(niceDate(lastW[0]))}.` : 'No weigh-ins yet.'} ${weighedThisWeek ? `${weighedThisWeek} this week.` : 'None this week: a weigh-in helps the update.'}</p>
      ${lastW?.[0] === today ? '' : '<button class="btn small" id="ci-weigh">Weigh in now</button>'}`)}

    ${updatedDays === 0 ? mod('Logging break', '<p class="small">Your expenditure has been on hold this week: it needs at least 3 logged days and weigh-ins in a week to update. Only goal changes affect this check-in.</p>') : ''}

    ${mod('Program update', proposal ? `
      <div class="stat-pair three">
        <div><b>${intake ? kcal(intake.avg) : '—'}</b><span>avg kcal eaten${intake ? ` (${intake.days} days)` : ''}</span></div>
        <div><b>${tNow && tThen ? signed(tNow - tThen) : '—'}</b><span>trend kg this week</span></div>
        <div><b>${kcal(c.expenditure)}</b><span>expenditure</span></div>
      </div>
      <p class="small">Your targets were set from ${kcal(program.expenditure_basis)} kcal. ${Math.abs(c.expenditure - program.expenditure_basis) < 1 ? 'Your expenditure hasn\'t changed.' : `Expenditure is now ${kcal(c.expenditure)}, so the update moves ${Math.round(CHECKIN_SMOOTHING * 100)}% of the way, to ${kcal(proposal.expenditure_basis)}, to avoid over-reacting to water weight.`}</p>
      <div class="ci-change"><span>${kcal(oldAvg)}</span><span class="muted">→</span><b>${kcal(newAvg)}</b><span class="muted small">kcal / day average (${newAvg - oldAvg >= 0 ? '+' : '−'}${kcal(Math.abs(newAvg - oldAvg))})</span></div>
      ${dayBlocks(proposal.days, today)}
      <div class="row gap"><button class="btn" id="ci-decline">Keep current targets</button><button class="btn primary grow" id="ci-accept">Accept new targets</button></div>`
      : `<p class="muted">${esc(result.error || 'Needs your expenditure and trend weight.')}</p><button class="btn" id="ci-decline">Skip this week</button>`)}
    <dialog id="weigh-sheet" class="sheet"></dialog>
  `;

  const setFlag = async (d, key, value) => {
    await db.updateMonth(monthOf(d), m => { (m.days[d] ||= { entries: {}, weight: null, partial: null })[key] = { value, updated_at: nowIso() }; return m; });
  };
  $$('[data-partial]').forEach(i => i.addEventListener('change', async () => { await setFlag(i.dataset.partial, 'partial', i.checked); renderCheckin(); }));
  $$('[data-fast]').forEach(i => i.addEventListener('change', async () => { await setFlag(i.dataset.fast, 'fasted', i.checked); renderCheckin(); }));
  $('#ci-weigh')?.addEventListener('click', () => openWeighIn(today, null, () => renderCheckin()));
  const finish = async accepted => {
    const d = await profileDoc();
    const entry = { date: today, expenditure: c.expenditure, from_kcal: oldAvg, to_kcal: accepted ? newAvg : oldAvg, accepted };
    const checkin = { ...(d.checkin || {}), day: d.checkin?.day ?? weekdayIndex(program.created || today), last_date: today, history: [entry, ...(d.checkin?.history || [])].slice(0, 104) };
    if (accepted && proposal) await startProgram(proposal, today, { checkin });
    else await saveDoc({ checkin });
    toast(accepted ? 'Targets updated' : 'Kept your targets');
    location.hash = '#/strategy';
  };
  $('#ci-accept')?.addEventListener('click', () => finish(true));
  $('#ci-decline')?.addEventListener('click', () => finish(false));
}

