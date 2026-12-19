// App-wide state: settings, GitHub connection, and syncing with clear
// warnings when changes aren't reaching GitHub.

import { GitHubStore } from './github.js';
import * as db from './store.js';
import { $, esc, toast } from './ui.js';

const SETTINGS_KEY = 'flm-settings';
const DEFAULT_SETTINGS = { geminiKey: '', model: '', ghOwner: '', ghRepo: 'food-library', ghBranch: 'main', ghToken: '', storePhotos: true, usdaKey: '', fatsecretProxy: '' };

function loadSettings() {
  try { return { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') }; } catch { return { ...DEFAULT_SETTINGS }; }
}

export const state = {
  settings: loadSettings(),
  draft: null,
  syncing: false,
  again: false,
  syncStatus: '',
  authError: null,   // GitHub refused the token or repo
  lastError: null,   // any other failure (usually no signal)
};

export function saveSettings() { localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings)); }

export function github() {
  const s = state.settings;
  return new GitHubStore({ owner: s.ghOwner, repo: s.ghRepo, branch: s.ghBranch, token: s.ghToken });
}

let afterSync = () => {};
export function onSynced(fn) { afterSync = fn; }

let timer = null;
// Called after every change: saves to GitHub a moment later, batching quick edits.
export function scheduleSync(delay = 1500) {
  clearTimeout(timer);
  timer = setTimeout(() => runSync({ quiet: true }), delay);
}

export async function runSync({ quiet = false } = {}) {
  const gh = github();
  if (!gh.configured) { if (!quiet) toast('Set up GitHub in Settings first.'); await updateStatusUI(); return; }
  if (state.syncing) { state.again = true; return; }
  state.syncing = true;
  const setStatus = s => { state.syncStatus = s; const el = $('#sync-status'); if (el) el.textContent = s; };
  try {
    await db.sync(gh, setStatus);
    state.authError = null;
    state.lastError = null;
    afterSync();
  } catch (e) {
    if ([401, 403, 404].includes(e.status)) state.authError = e.message;
    else state.lastError = navigator.onLine ? e.message : 'offline';
    setStatus(state.lastError === 'offline' ? 'Offline' : `Sync failed: ${e.message}`);
    if (!quiet) toast(e.message, 5000);
  } finally {
    state.syncing = false;
    await updateStatusUI();
    if (state.again) { state.again = false; scheduleSync(300); }
  }
}

// The banner at the top of every screen and the badge on the tab bar.
export async function updateStatusUI() {
  const { count, oldest } = await db.pendingInfo();
  const badge = $('#pending-badge');
  if (badge) { badge.textContent = count; badge.hidden = count === 0; }
  const el = $('#status-banner');
  if (!el) return;
  const configured = github().configured;
  let html = '';
  if (state.authError) {
    html = `<div class="banner bad"><b>GitHub isn't accepting the app's access.</b> ${esc(state.authError)} Until this is fixed, ${count ? `${count} change${count > 1 ? 's are' : ' is'} only on this device` : 'new changes stay only on this device'}. <a href="#/settings">Fix in Settings</a></div>`;
  } else if (!configured && count) {
    html = `<div class="banner warn"><b>Not backed up.</b> Your log is only on this device. <a href="#/settings">Connect GitHub</a></div>`;
  } else if (count && (state.lastError || !navigator.onLine || (oldest && Date.now() - oldest > 120000))) {
    const why = !navigator.onLine || state.lastError === 'offline' ? 'You\'re offline.' : state.lastError ? `Last try failed: ${esc(state.lastError)}` : '';
    html = `<div class="banner warn"><b>${count} change${count > 1 ? 's' : ''} not saved to GitHub yet.</b> ${why} <button class="link" id="banner-sync">Try now</button></div>`;
  }
  el.innerHTML = html;
  $('#banner-sync')?.addEventListener('click', () => runSync());
}
