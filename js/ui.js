// Small DOM helpers shared by every screen.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const view = () => $('#view');
// Screens load data before drawing. If you move to another screen while one
// is still loading, the slow one must not draw over the new one: each screen
// takes a guard when it starts and stops if it has gone stale.
let navId = 0;
export function newNav() { return ++navId; }
export function navGuard() { const id = navId; return () => id !== navId; }
export const inputVal = v => (v === null || v === undefined ? '' : String(v));

// Swaps #view for an empty copy so listeners added by a previous render go away.
export function freshView() {
  const old = view();
  const fresh = old.cloneNode(false);
  old.replaceWith(fresh);
  return fresh;
}

export function toast(msg, ms = 3000) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, ms);
}

export function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export function niceDate(iso, opts = { weekday: 'short', day: 'numeric', month: 'short' }) {
  return new Date(`${iso}T12:00:00`).toLocaleDateString('en-GB', opts);
}

export const round = (v, d = 0) => (v === null || v === undefined || !Number.isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d);
export const kcal = v => (v === null || v === undefined || !Number.isFinite(v) ? '—' : Math.round(v).toLocaleString('en-US'));
