// Dashboard, Strategy, More, and the + menu.

import { NUTRIENT_BY_KEY } from './schema.js';
import * as db from './store.js';
import { state, saveSettings, runSync } from './ctx.js';
import { $, $$, esc, toast, freshView, kcal, round, inputVal, navGuard } from './ui.js';
import { liveEntries, dayTotals } from './diary.js';
import { addDays, localToday } from './expenditure.js';
import { computeExpenditure, recentAverage } from './insights.js';
import { profileDoc, daysData, MACROS, openWeighIn, requestBarcodeScan } from './tracker.js';
import { targetsFor, displayTrend, goalProgress } from './strategy.js';

const num = v => { const n = parseFloat(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? n : null; };
const WD1 = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
const weekStart = date => { const d = new Date(`${date}T12:00:00`); return addDays(date, -((d.getDay() + 6) % 7)); };

// Small trend line for a stat card. Values may contain nulls (gaps).
function sparkline(values, color, { dots = false } = {}) {
  const pts = values.map((v, i) => [i, v]).filter(([, v]) => v !== null && v !== undefined);
  if (pts.length < 2) return '<div class="spark empty"></div>';
  const W = 140, H = 36, P = 4;
  const ys = pts.map(p => p[1]);
  let lo = Math.min(...ys), hi = Math.max(...ys);
  if (hi - lo < 1e-9) { lo -= 1; hi += 1; }
  const x = i => P + (i / Math.max(1, values.length - 1)) * (W - 2 * P);
  const y = v => H - P - ((v - lo) / (hi - lo)) * (H - 2 * P);
  const d = pts.map(([i, v], k) => `${k ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('');
  const last = pts[pts.length - 1];
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
    <path d="${d}" fill="none" stroke="${color}" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>
    ${dots ? pts.map(([i, v]) => `<circle cx="${x(i)}" cy="${y(v)}" r="2.5" fill="${color}"/>`).join('') : ''}
    <circle cx="${x(last[0])}" cy="${y(last[1])}" r="3" fill="${color}" stroke="var(--card)" stroke-width="1.5"/>
  </svg>`;
}

const fmt = (m, v) => (v === null || v === undefined ? '—' : m.unit === 'kcal' ? kcal(v) : round(v, 0));

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------

let weekMode = 'consumed';
let weekSel = null;

export async function renderDashboard() {
  const stale = navGuard();
  const today = localToday();
  const months = await db.allMonths();
  const doc = await profileDoc();
  const mf = await db.getDoc('mfHistory');
  const result = computeExpenditure(months, doc);
  const start = weekStart(today);
  const week = await daysData(Array.from({ length: 7 }, (_, i) => addDays(start, i)));
  const last30 = await daysData(Array.from({ length: 30 }, (_, i) => addDays(today, i - 29)));
  if (stale()) return;
  const root = freshView();
  const tg = d => targetsFor(doc, d);
  const goals = tg(today);
  const goal = doc.goal || null;
  if (!weekSel || weekSel < start || weekSel > addDays(start, 6)) weekSel = today;

  const series = result.series || [];
  const upto = series.filter(r => r.date <= today);
  const cur = upto.at(-1);
  const last7 = Array.from({ length: 7 }, (_, i) => addDays(today, i - 7)); // the 7 days before today
  const bySeries = Object.fromEntries(series.map(r => [r.date, r]));
  const expVals = last7.map(d => bySeries[d]?.expenditure ?? null);
  const trendOn = d => displayTrend(mf?.trend, result.weights, d);
  const trendVals = [...last7.slice(1), today].map(trendOn);
  const trendNow = trendOn(today);
  const intake = result.calories ? recentAverage(result.calories, 7, today) : null;
  const avgExp = expVals.filter(v => v !== null);
  const balance = intake && avgExp.length ? intake.avg - avgExp.reduce((a, b) => a + b, 0) / avgExp.length : null;

  // Weekly nutrition: grouped bars per day (calories, protein, fat, carbs) as a share of target.
  const totalsFor = d => dayTotals(week.find(w => w.date === d)?.day).totals;
  const selTotals = totalsFor(weekSel);
  const hasGoals = MACROS.some(m => goals[m.key] || tg(weekSel)[m.key]);
  const cols = week.map(({ date: d, day }, i) => {
    const t = dayTotals(day).totals;
    const bars = MACROS.map(m => {
      const g = tg(d)[m.key];
      const frac = g ? t[m.key] / g : 0;
      const shown = weekMode === 'consumed' ? Math.min(frac, 1.25) : Math.max(0, 1 - frac);
      return `<span class="wb" style="--h:${(shown / 1.25) * 100}%;--c:${m.color}"></span>`;
    }).join('');
    return `<button class="wk-col ${d === weekSel ? 'on' : ''} ${d > today ? 'future' : ''}" data-d="${d}" aria-label="${d}">
      <span class="wk-bars">${bars}<i class="wk-target"></i></span><span class="wk-day">${WD1[i]}</span></button>`;
  }).join('');

  // Habits: 30-day grids.
  const weighed = last30.map(w => w.day.weight?.kg ? 1 : 0);
  const logged = last30.map(w => (liveEntries(w.day).length ? (w.day.partial?.value ? 0.5 : 1) : 0));
  const thisWeek = arr => arr.slice(-((new Date().getDay() + 6) % 7 + 1)).filter(v => v === 1).length;
  const grid = arr => `<div class="habit-grid">${arr.map(v => `<i class="${v === 1 ? 'on' : v ? 'half' : ''}"></i>`).join('')}</div>`;

  // Scale weight: last 7 weigh-ins.
  const weighIns = Object.entries(result.weights || {}).sort((a, b) => a[0].localeCompare(b[0])).slice(-7);
  const todayTotals = totalsFor(today);
  const todayDay = week.find(w => w.date === today)?.day;
  const nutrientTiles = ['energy_kcal', 'protein_g', 'fat_g', 'carbs_g', 'fiber_g', 'sodium_mg', 'sugar_g', 'sat_fat_g', 'potassium_mg', 'calcium_mg'];

  const gp = goalProgress(goal, trendNow);
  const goalPct = gp === null ? null : gp * 100;

  root.innerHTML = `
    <header class="page-head"><h1>Dashboard</h1></header>

    <section class="card weekly">
      <div class="row center-v"><h2 class="grow">Weekly nutrition</h2>
        <div class="seg" role="group" aria-label="Show">
          <button class="${weekMode === 'consumed' ? 'on' : ''}" data-mode="consumed">Eaten</button><button class="${weekMode === 'remaining' ? 'on' : ''}" data-mode="remaining">Left</button>
        </div></div>
      ${hasGoals ? `
      <div class="wk-wrap">
        <div class="wk-cols">${cols}</div>
        <div class="wk-side">
          <div class="muted tiny">${weekSel === today ? 'Today' : esc(new Date(`${weekSel}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' }))} · ${weekMode === 'consumed' ? 'eaten' : 'left'}</div>
          ${MACROS.map(m => {
            const g = tg(weekSel)[m.key]; const v = selTotals[m.key];
            const shown = weekMode === 'consumed' ? v : (g ? g - v : null);
            return `<div class="wk-stat"><i class="key-sq" style="--c:${m.color}"></i><b>${fmt(m, shown)}</b> <span class="muted tiny">${m.unit === 'kcal' ? 'kcal' : `g ${m.label.toLowerCase()}`}</span></div>`;
          }).join('')}
        </div>
      </div>
      <div class="legend small">${MACROS.map(m => `<span><i class="key-sq" style="--c:${m.color}"></i>${m.label}</span>`).join('')}<span class="muted">Line = target</span></div>`
      : '<p class="muted">Set calorie and macro targets in <a href="#/strategy">Strategy</a> to see your week.</p>'}
    </section>

    <h2 class="section-title">Insights</h2>
    <div class="tile-grid">
      <a class="tile" href="#/insights">
        <div class="tile-title">Expenditure</div><div class="tile-sub">Last 7 days</div>
        ${sparkline(expVals, 'var(--c-kcal)')}
        <div class="tile-val">${cur ? kcal(cur.expenditure) : '—'} <span>kcal</span></div>
      </a>
      <a class="tile" href="#/insights">
        <div class="tile-title">Weight trend</div><div class="tile-sub">Last 7 days</div>
        ${sparkline(trendVals, 'var(--series-2)')}
        <div class="tile-val">${trendNow ? trendNow.toFixed(1) : '—'} <span>kg</span></div>
      </a>
      <a class="tile" href="#/insights">
        <div class="tile-title">Energy balance</div><div class="tile-sub">Last 7 days, logged days</div>
        <div class="balance-bar"><span style="--w:${balance === null ? 0 : Math.min(50, Math.abs(balance) / 20)}%" class="${balance > 0 ? 'surplus' : 'deficit'}"></span></div>
        <div class="tile-val">${balance === null ? '—' : kcal(Math.abs(balance))} <span>${balance === null ? 'kcal' : balance > 0 ? 'kcal surplus' : 'kcal deficit'}</span></div>
      </a>
      <a class="tile" href="#/strategy">
        <div class="tile-title">Goal progress</div><div class="tile-sub">${goal?.weight_kg ? `To ${Number(goal.weight_kg).toFixed(1)} kg` : 'No goal set'}</div>
        <div class="meter thin"><span style="width:${goalPct ?? 0}%"></span></div>
        <div class="tile-val">${goalPct === null ? '—' : Math.round(goalPct)} <span>%</span></div>
      </a>
    </div>

    <h2 class="section-title">Habits</h2>
    <div class="tile-grid">
      <button class="tile" id="dash-weigh">
        <div class="tile-title">Weigh-in</div><div class="tile-sub">Last 30 days</div>
        ${grid(weighed)}
        <div class="tile-val">${thisWeek(weighed)}/7 <span>this week</span></div>
      </button>
      <a class="tile" href="#/today">
        <div class="tile-title">Food logging</div><div class="tile-sub">Last 30 days</div>
        ${grid(logged)}
        <div class="tile-val">${thisWeek(logged)}/7 <span>this week</span></div>
      </a>
    </div>

    <h2 class="section-title">Body</h2>
    <div class="tile-grid">
      <a class="tile" href="#/insights">
        <div class="tile-title">Scale weight</div><div class="tile-sub">Last ${weighIns.length || 7} weigh-ins</div>
        ${sparkline(weighIns.map(([, kg]) => kg), 'var(--series-2)', { dots: true })}
        <div class="tile-val">${weighIns.length ? weighIns.at(-1)[1].toFixed(1) : '—'} <span>kg</span></div>
      </a>
      <button class="tile" id="dash-weigh2">
        <div class="tile-title">Today's weigh-in</div><div class="tile-sub">${todayDay?.weight?.kg ? 'Saved' : 'Not yet'}</div>
        <div class="tile-big-icon">${todayDay?.weight?.kg ? '✓' : '+'}</div>
        <div class="tile-val">${todayDay?.weight?.kg ? todayDay.weight.kg.toFixed(1) : '—'} <span>kg</span></div>
      </button>
    </div>

    <h2 class="section-title">Nutrition today</h2>
    <div class="tile-grid">
      ${nutrientTiles.map(k => {
        const n = NUTRIENT_BY_KEY[k]; const v = todayTotals[k]; const g = goals[k];
        const m = MACROS.find(x => x.key === k);
        const over = g && v > g;
        return `<a class="tile small-tile" href="#/today">
          <div class="tile-title">${n.label}</div>
          <div class="meter thin ${over && k === 'sodium_mg' ? 'over' : ''}"><span style="width:${g ? Math.min(100, (v / g) * 100) : 0}%;${m ? `background:${m.color}` : ''}"></span></div>
          <div class="tile-val">${n.unit === 'mg' || n.unit === 'kcal' ? kcal(v) : round(v, 1)}${g ? ` <span>/ ${g}</span>` : ''} <span>${n.unit}${k === 'sodium_mg' && g ? ' limit' : ''}</span></div>
        </a>`;
      }).join('')}
    </div>
    <dialog id="weigh-sheet" class="sheet"></dialog>
  `;

  $$('.seg [data-mode]').forEach(b => { b.onclick = () => { weekMode = b.dataset.mode; renderDashboard(); }; });
  $$('.wk-col').forEach(b => { b.onclick = () => { if (b.dataset.d <= today) { weekSel = b.dataset.d; renderDashboard(); } }; });
  const weigh = () => openWeighIn(today, todayDay?.weight?.kg ?? null, () => renderDashboard());
  $('#dash-weigh').onclick = weigh;
  $('#dash-weigh2').onclick = weigh;
}

// ---------------------------------------------------------------------------
// More
// ---------------------------------------------------------------------------

export function applyTheme() {
  document.documentElement.dataset.theme = state.settings.theme || 'dark';
  const bg = getComputedStyle(document.documentElement).getPropertyValue('--card').trim();
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', bg || '#181b1a');
}

export async function renderMore() {
  const stale = navGuard();
  const last = await db.kvGet('lastSync');
  const pending = await db.pendingCount();
  if (stale()) return;
  const root = freshView();
  const theme = state.settings.theme || 'dark';
  const item = (href, label, sub = '') => `<a class="list-item" href="${href}"><span class="grow">${label}${sub ? `<span class="muted tiny">${sub}</span>` : ''}</span><span class="chev">›</span></a>`;
  root.innerHTML = `
    <header class="page-head"><h1>More</h1></header>

    <h2 class="section-title">Foods</h2>
    <div class="list">
      ${item('#/library', 'My foods', 'Foods you\'ve scanned or entered')}
      ${item('#/scan', 'Scan a label', 'Thai, English or Chinese labels → MacroFactor-ready image')}
      ${item('#/new', 'Enter a food by hand', 'e.g. from the Thai Food Composition Database')}
    </div>

    <h2 class="section-title">Insights</h2>
    <div class="list">${item('#/insights', 'Expenditure and weight', 'Charts and data table')}</div>

    <h2 class="section-title">Settings</h2>
    <div class="list">
      ${item('#/settings', 'Label reading and GitHub backup', 'Gemini key, repo and token')}
      ${item('#/settings/tracker', 'Profile and MacroFactor import', 'Profile, import history, food data sources')}
      ${item('#/strategy', 'Goal and targets')}
    </div>

    <h2 class="section-title">Theme</h2>
    <div class="seg wide" role="group" aria-label="Theme">
      ${[['dark', 'Dark'], ['light', 'Light'], ['system', 'Phone setting']].map(([v, l]) => `<button class="${theme === v ? 'on' : ''}" data-theme="${v}">${l}</button>`).join('')}
    </div>

    <h2 class="section-title">Backup</h2>
    <div class="list">
      <div class="list-item"><span class="grow">${pending ? `${pending} change${pending === 1 ? '' : 's'} waiting` : 'Everything is on GitHub'}<span class="muted tiny">${last ? `Last sync ${esc(new Date(last).toLocaleString())}` : 'Not synced yet'}</span></span><button class="btn small" id="more-sync">Sync now</button></div>
    </div>
  `;
  $$('[data-theme]', root).forEach(b => {
    b.onclick = () => { state.settings.theme = b.dataset.theme; saveSettings(); applyTheme(); renderMore(); };
  });
  $('#more-sync').onclick = async () => { await runSync({ quiet: false }); renderMore(); };
}

// ---------------------------------------------------------------------------
// + menu
// ---------------------------------------------------------------------------

export function openPlusSheet() {
  const dlg = $('#plus-sheet');
  const today = localToday();
  const m = location.hash.match(/^#\/day\/(\d{4}-\d{2}-\d{2})/);
  const date = m ? m[1] : today;
  dlg.innerHTML = `
    <form method="dialog">
      <h2>Add${date !== today ? ` to ${esc(new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }))}` : ''}</h2>
      <div class="plus-grid">
        <button value="food"><svg class="pg-ic" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4 4"/></svg>Food</button>
        <button value="barcode"><svg class="pg-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8V5h3M17 5h3v3M20 16v3h-3M7 19H4v-3M8 9v6M11 9v6M14 9v6M17 9v6"/></svg>Barcode</button>
        <button value="quick"><svg class="pg-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M13 3L5 14h6l-1 7 8-11h-6z"/></svg>Quick add</button>
        <button value="weigh"><svg class="pg-ic" viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="4"/><path d="M9 9.5a4 4 0 0 1 6 0M12 9.5l1.2-1.6"/></svg>Weigh-in</button>
        <button value="label"><svg class="pg-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3h7l4 4v14H7z"/><path d="M10 11h5M10 14h5M10 17h3"/></svg>Scan a label</button>
        <button value="cancel"><svg class="pg-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>Close</button>
      </div>
    </form>`;
  dlg.onclose = async () => {
    const v = dlg.returnValue;
    if (v === 'food') location.hash = `#/add/${date}`;
    else if (v === 'barcode') { requestBarcodeScan(); location.hash = `#/add/${date}`; if (location.hash === `#/add/${date}`) window.dispatchEvent(new HashChangeEvent('hashchange')); }
    else if (v === 'quick') location.hash = `#/quick/${date}`;
    else if (v === 'label') location.hash = '#/scan';
    else if (v === 'weigh') {
      const month = await db.getMonth(date.slice(0, 7));
      setTimeout(() => openWeighIn(date, month?.days?.[date]?.weight?.kg ?? null, () => window.dispatchEvent(new HashChangeEvent('hashchange'))), 0);
    }
  };
  dlg.returnValue = '';
  dlg.showModal();
}
