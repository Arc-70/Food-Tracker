// Small SVG line/dot charts over dates, with a touch crosshair and tooltip.
// Colours come from CSS variables (--series-1, --series-2) so light and dark
// mode each use their own validated steps.

import { esc, niceDate } from './ui.js';
import { daysBetween } from './expenditure.js';

// series: [{ name, points: [{ date, value }], kind: 'line' | 'dots', color: 'var(--series-1)', dashed, unit, digits }]
export function timeChart(container, { series, height = 200, yLabel = '' }) {
  const all = series.flatMap(s => s.points).filter(p => Number.isFinite(p.value));
  if (!all.length) { container.innerHTML = '<p class="muted small">Not enough data yet.</p>'; return; }
  const dates = all.map(p => p.date).sort();
  const d0 = dates[0], d1 = dates[dates.length - 1];
  const span = Math.max(1, daysBetween(d0, d1));
  let lo = Math.min(...all.map(p => p.value)), hi = Math.max(...all.map(p => p.value));
  const pad = (hi - lo) * 0.12 || Math.abs(hi) * 0.02 || 1;
  lo -= pad; hi += pad;

  const W = 360, H = height, L = 44, R = 64, T = 10, B = 24;
  const x = d => L + (daysBetween(d0, d) / span) * (W - L - R);
  const y = v => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);

  const ticks = niceTicks(lo, hi, 4);
  const grid = ticks.map(t => `<line x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}" class="grid"/><text x="${L - 6}" y="${y(t) + 4}" class="axis" text-anchor="end">${fmtNum(t)}</text>`).join('');
  const xt = [d0, d1].map((d, i) => `<text x="${x(d)}" y="${H - 6}" class="axis" text-anchor="${i ? 'end' : 'start'}">${esc(niceDate(d, { day: 'numeric', month: 'short', year: span > 300 ? '2-digit' : undefined }))}</text>`).join('');

  const marks = series.map(s => {
    const pts = s.points.filter(p => Number.isFinite(p.value)).sort((a, b) => a.date.localeCompare(b.date));
    if (!pts.length) return '';
    if (s.kind === 'dots') {
      return pts.map(p => `<circle cx="${x(p.date)}" cy="${y(p.value)}" r="3" fill="${s.color}" stroke="var(--card)" stroke-width="1" opacity="0.8"/>`).join('');
    }
    const d = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.date).toFixed(1)},${y(p.value).toFixed(1)}`).join('');
    const last = pts[pts.length - 1];
    return `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" ${s.dashed ? 'stroke-dasharray="5 4"' : ''}/>` +
      `<circle cx="${x(last.date)}" cy="${y(last.value)}" r="4" fill="${s.color}" stroke="var(--card)" stroke-width="2"/>`;
  }).join('');

  // Direct labels at line ends, nudged apart if they'd overlap.
  const ends = series.filter(s => s.kind !== 'dots' && s.points.length).map(s => {
    const last = [...s.points].filter(p => Number.isFinite(p.value)).sort((a, b) => a.date.localeCompare(b.date)).pop();
    return { s, yy: y(last.value), v: last.value };
  }).sort((a, b) => a.yy - b.yy);
  for (let i = 1; i < ends.length; i++) if (ends[i].yy - ends[i - 1].yy < 14) ends[i].yy = ends[i - 1].yy + 14;
  const labels = ends.map(e => `<text x="${W - R + 6}" y="${e.yy + 4}" class="end-label">${fmtNum(e.v, e.s.digits)}</text>`).join('');

  container.innerHTML = `
    ${series.length > 1 ? `<div class="legend">${series.map(s => `<span><i class="key ${s.kind === 'dots' ? 'dot' : s.dashed ? 'dash' : 'line'}" style="--c:${s.color}"></i>${esc(s.name)}</span>`).join('')}</div>` : ''}
    <div class="chart-wrap">
      <svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="${esc(yLabel)} chart">
        ${grid}${xt}${marks}${labels}
        <line class="crosshair" x1="0" x2="0" y1="${T}" y2="${H - B}" visibility="hidden"/>
        <rect class="hit" x="${L}" y="${T}" width="${W - L - R}" height="${H - T - B}" fill="transparent"/>
      </svg>
      <div class="tooltip" hidden></div>
    </div>`;

  // Crosshair + tooltip on touch or hover.
  const svg = container.querySelector('svg');
  const tip = container.querySelector('.tooltip');
  const cross = container.querySelector('.crosshair');
  const byDate = {};
  for (const s of series) for (const p of s.points) if (Number.isFinite(p.value)) (byDate[p.date] ||= {})[s.name] = p.value;
  const known = Object.keys(byDate).sort();
  const move = ev => {
    const r = svg.getBoundingClientRect();
    const px = ((ev.clientX - r.left) / r.width) * W;
    const t = Math.min(1, Math.max(0, (px - L) / (W - L - R)));
    const target = daysBetween(d0, d0) + t * span;
    let best = known[0];
    for (const d of known) if (Math.abs(daysBetween(d0, d) - target) < Math.abs(daysBetween(d0, best) - target)) best = d;
    const cx = x(best);
    cross.setAttribute('x1', cx); cross.setAttribute('x2', cx); cross.setAttribute('visibility', 'visible');
    tip.hidden = false;
    tip.innerHTML = `<b>${esc(niceDate(best))}</b>` + series.filter(s => byDate[best][s.name] !== undefined)
      .map(s => `<div><i class="key ${s.kind === 'dots' ? 'dot' : s.dashed ? 'dash' : 'line'}" style="--c:${s.color}"></i>${esc(s.name)}: <b>${fmtNum(byDate[best][s.name], s.digits)}</b>${s.unit ? ` ${esc(s.unit)}` : ''}</div>`).join('');
    const left = (cx / W) * r.width;
    tip.style.left = `${Math.min(Math.max(left, 70), r.width - 70)}px`;
  };
  const hide = () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); };
  svg.addEventListener('pointermove', move);
  svg.addEventListener('pointerdown', move);
  svg.addEventListener('pointerleave', hide);
}

function niceTicks(lo, hi, n) {
  const raw = (hi - lo) / n;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw) || raw;
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) out.push(Math.round(v * 1000) / 1000);
  return out;
}

function fmtNum(v, digits) {
  const d = digits ?? (Math.abs(v) >= 100 ? 0 : 1);
  return Number(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
}
