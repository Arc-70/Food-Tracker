// Local copy of everything, plus syncing with the GitHub data repo.
//
// GitHub is the real copy. The local copy lets the app open instantly and
// keep working without signal. Every change is marked "dirty" here and sent
// on the next sync, which the app runs a couple of seconds after each change.
//
// Repo layout:
//   foods/<id>.json           one file per food
//   photos/<id>/<n>.jpg       label photos
//   library.csv               all foods in one table
//   log/YYYY-MM.json          diary + weigh-ins for one month (merged per entry)
//   settings/profile.json     profile, goals, expenditure starting point
//   history/macrofactor.json  imported MacroFactor expenditure and trend weight

import { NUTRIENTS } from './schema.js';
import { mergeMonth, emptyMonth, monthPath } from './diary.js';

const DB_NAME = 'food-label-maker';
const DB_VERSION = 2;
let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('foods')) db.createObjectStore('foods', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('queue')) db.createObjectStore('queue', { keyPath: 'seq', autoIncrement: true });
      if (!db.objectStoreNames.contains('photos')) db.createObjectStore('photos', { keyPath: 'path' });
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('months')) db.createObjectStore('months', { keyPath: 'month' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function wrap(req) {
  return new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
}
async function store(name, mode = 'readonly') {
  const db = await openDB();
  return db.transaction(name, mode).objectStore(name);
}
const getAll = async name => wrap((await store(name)).getAll());
const get = async (name, key) => wrap((await store(name)).get(key));
const put = async (name, value) => wrap((await store(name, 'readwrite')).put(value));
const del = async (name, key) => wrap((await store(name, 'readwrite')).delete(key));
const clear = async name => wrap((await store(name, 'readwrite')).clear());

// Ask the browser not to clear this site's storage when space runs low, so
// changes waiting to sync aren't lost.
export async function requestPersistence() {
  try {
    if (navigator.storage?.persisted && await navigator.storage.persisted()) return true;
    return navigator.storage?.persist ? await navigator.storage.persist() : false;
  } catch { return false; }
}

// ---------------------------------------------------------------------------
// Key-value store
// ---------------------------------------------------------------------------

export async function kvGet(key) { return (await get('kv', key))?.value ?? null; }
export async function kvSet(key, value) { return put('kv', { key, value }); }
export async function kvDel(key) { return del('kv', key); }

let changeListener = () => {};
export function onLocalChange(fn) { changeListener = fn; }

// ---------------------------------------------------------------------------
// Foods
// ---------------------------------------------------------------------------

export async function allFoods() {
  const rows = await getAll('foods');
  return rows.map(r => ({ ...r.food, _pending: r.pending }))
    .sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''));
}

export async function getFood(id) { return (await get('foods', id))?.food ?? null; }

export async function saveFood(food, photos = []) {
  const existing = await get('foods', food.id);
  await put('foods', { id: food.id, food, sha: existing?.sha ?? null, pending: true });
  for (const p of photos) await put('photos', p);
  await put('queue', { op: 'save', id: food.id, photos: photos.map(p => p.path), ts: Date.now() });
  changeListener();
}

export async function deleteFood(id) {
  const existing = await get('foods', id);
  await del('foods', id);
  await put('queue', { op: 'delete', id, photos: existing?.food?.photos || [], ts: Date.now() });
  changeListener();
}

export async function cachedPhoto(path) { return (await get('photos', path))?.base64 ?? null; }

export async function getPhoto(path, gh) {
  const local = await cachedPhoto(path);
  if (local) return local;
  if (!gh?.configured) return null;
  const f = (await gh.listFiles()).find(x => x.path === path);
  if (!f) return null;
  const base64 = await gh.blobBase64(f.sha);
  await put('photos', { path, base64 });
  return base64;
}

// ---------------------------------------------------------------------------
// Diary months
// ---------------------------------------------------------------------------

export async function getMonth(month) {
  return (await get('months', month))?.data ?? emptyMonth(month);
}

export async function allMonths() {
  return (await getAll('months')).map(r => r.data).sort((a, b) => a.month.localeCompare(b.month));
}

// fn receives a copy of the month and returns the changed month.
export async function updateMonth(month, fn) {
  const row = await get('months', month);
  const data = structuredClone(row?.data ?? emptyMonth(month));
  const next = fn(data) || data;
  await put('months', { month, data: next, sha: row?.sha ?? null, dirty: true, rev: (row?.rev || 0) + 1, dirtySince: row?.dirty ? row.dirtySince : Date.now() });
  changeListener();
  return next;
}

// Writes many months at once (import). Merges with what's already there.
export async function mergeMonths(months) {
  for (const m of months) {
    const row = await get('months', m.month);
    const data = mergeMonth(row?.data ?? null, m);
    await put('months', { month: m.month, data, sha: row?.sha ?? null, dirty: true, rev: (row?.rev || 0) + 1, dirtySince: row?.dirtySince || Date.now() });
  }
  changeListener();
}

// ---------------------------------------------------------------------------
// Profile and imported history (single documents, newest wins)
// ---------------------------------------------------------------------------

const DOCS = {
  profile: 'settings/profile.json',
  mfHistory: 'history/macrofactor.json',
};

export async function getDoc(name) { return (await kvGet(`doc:${name}`))?.data ?? null; }

export async function setDoc(name, data) {
  const row = await kvGet(`doc:${name}`);
  await kvSet(`doc:${name}`, { data: { ...data, updated_at: new Date().toISOString() }, sha: row?.sha ?? null, dirty: true, rev: (row?.rev || 0) + 1, dirtySince: row?.dirtySince || Date.now() });
  changeListener();
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

export async function pendingInfo() {
  const queue = await getAll('queue');
  const months = (await getAll('months')).filter(r => r.dirty);
  const docs = [];
  for (const name of Object.keys(DOCS)) { const r = await kvGet(`doc:${name}`); if (r?.dirty) docs.push(r); }
  const since = [...queue.map(q => q.ts), ...months.map(m => m.dirtySince), ...docs.map(d => d.dirtySince)].filter(Boolean);
  return { count: queue.length + months.length + docs.length, oldest: since.length ? Math.min(...since) : null };
}

export async function pendingCount() { return (await pendingInfo()).count; }

export async function resetLocal() {
  await clear('foods'); await clear('queue'); await clear('photos'); await clear('months');
  for (const name of Object.keys(DOCS)) await kvDel(`doc:${name}`);
  await kvDel('lastSync');
}

// ---------------------------------------------------------------------------
// CSV of the food library (also committed as library.csv)
// ---------------------------------------------------------------------------

function csvCell(v) {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function libraryCsv(foods) {
  const header = ['Name', 'Brand', 'Original name', 'Amount', ...NUTRIENTS.map(n => n.mf), 'Serving sizes', 'Net weight (g)', 'Sources', 'Updated', 'ID'];
  const lines = [header.map(csvCell).join(',')];
  for (const f of foods) {
    const servings = (f.servings || []).map(s => `${s.label} = ${s.grams} g`).join('; ');
    const sources = Object.entries(f.sources || {}).filter(([, v]) => v).map(([k, v]) => `${k}:${v}`).join(' ');
    lines.push([
      f.name, f.brand, f.name_original, '100 g',
      ...NUTRIENTS.map(n => f.per100g?.[n.key]),
      servings, f.net_weight_g, sources, f.updated_at, f.id,
    ].map(csvCell).join(','));
  }
  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// Sync
// ---------------------------------------------------------------------------

const FOOD_PATH = /^foods\/([^/]+)\.json$/;
const MONTH_PATH = /^log\/(\d{4}-\d{2})\.json$/;

export async function sync(gh, onStatus = () => {}) {
  if (!gh?.configured) throw new Error('Set up the GitHub repo in Settings to sync.');
  onStatus('Syncing…');

  // 1. Foods: queued saves and deletes, oldest first.
  const queue = (await getAll('queue')).sort((a, b) => a.seq - b.seq);
  for (const item of queue) {
    const result = await gh.commit(async remote => {
      const remotePaths = new Set(remote.map(f => f.path));
      const files = [];
      if (item.op === 'save') {
        const row = await get('foods', item.id);
        if (!row) return null; // deleted since
        files.push({ path: `foods/${item.id}.json`, content: JSON.stringify(row.food, null, 2) + '\n' });
        for (const path of item.photos || []) {
          const base64 = await cachedPhoto(path);
          if (base64) files.push({ path, content: base64, encoding: 'base64' });
        }
      } else {
        [`foods/${item.id}.json`, ...(item.photos || [])].filter(p => remotePaths.has(p)).forEach(path => files.push({ path, delete: true }));
        if (!files.length) return null;
      }
      files.push({ path: 'library.csv', content: libraryCsv(await allFoods()) });
      return files;
    }, item.op === 'save' ? `Save food ${item.id}` : `Delete food ${item.id}`);
    if (item.op === 'save' && result) {
      const row = await get('foods', item.id);
      const stillQueued = (await getAll('queue')).some(q => q.seq !== item.seq && q.id === item.id);
      if (row) await put('foods', { ...row, sha: null, pending: stillQueued });
    }
    await del('queue', item.seq);
  }

  // 2. Diary months and documents: merge with what's on GitHub, then save.
  const dirtyMonths = (await getAll('months')).filter(r => r.dirty);
  const dirtyDocs = [];
  for (const [name, path] of Object.entries(DOCS)) {
    const row = await kvGet(`doc:${name}`);
    if (row?.dirty) dirtyDocs.push({ name, path, row });
  }
  const prepared = {};
  if (dirtyMonths.length || dirtyDocs.length) {
    onStatus('Saving diary…');
    await gh.commit(async remote => {
      const remoteSha = Object.fromEntries(remote.map(f => [f.path, f.sha]));
      const files = [];
      for (const row of dirtyMonths) {
        const path = monthPath(row.month);
        let merged = row.data;
        if (remoteSha[path] && remoteSha[path] !== row.sha) {
          merged = mergeMonth(row.data, JSON.parse(await gh.blobText(remoteSha[path])));
        }
        prepared[path] = { kind: 'month', key: row.month, rev: row.rev, data: merged };
        files.push({ path, content: JSON.stringify(merged) + '\n' });
      }
      for (const d of dirtyDocs) {
        let data = d.row.data;
        if (remoteSha[d.path] && remoteSha[d.path] !== d.row.sha) {
          const remoteData = JSON.parse(await gh.blobText(remoteSha[d.path]));
          if ((remoteData.updated_at || '') > (data.updated_at || '')) data = remoteData;
        }
        prepared[d.path] = { kind: 'doc', key: d.name, rev: d.row.rev, data };
        files.push({ path: d.path, content: JSON.stringify(data, null, 2) + '\n' });
      }
      return files;
    }, dirtyMonths.length ? `Log ${dirtyMonths.map(r => r.month).join(', ')}` : 'Update settings');
  }

  // 3. Bring in changes made on other devices.
  onStatus('Fetching…');
  const remote = await gh.listFiles();
  const remoteSha = Object.fromEntries(remote.map(f => [f.path, f.sha]));

  // Rows just saved: record their new SHA, unless they changed during the save.
  for (const [path, p] of Object.entries(prepared)) {
    if (p.kind === 'month') {
      const row = await get('months', p.key);
      if (row && row.rev === p.rev) await put('months', { ...row, data: p.data, sha: remoteSha[path] ?? null, dirty: false, dirtySince: null });
      else if (row) await put('months', { ...row, data: mergeMonth(row.data, p.data), sha: remoteSha[path] ?? null });
    } else {
      const row = await kvGet(`doc:${p.key}`);
      if (row && row.rev === p.rev) await kvSet(`doc:${p.key}`, { ...row, data: p.data, sha: remoteSha[path] ?? null, dirty: false, dirtySince: null });
    }
  }

  // Foods.
  const localFoods = await getAll('foods');
  const localFoodMap = new Map(localFoods.map(r => [r.id, r]));
  const remoteFoodIds = new Set();
  for (const f of remote) {
    const m = f.path.match(FOOD_PATH);
    if (!m) continue;
    remoteFoodIds.add(m[1]);
    const row = localFoodMap.get(m[1]);
    if (row && (row.sha === f.sha || row.pending)) continue;
    await put('foods', { id: m[1], food: JSON.parse(await gh.blobText(f.sha)), sha: f.sha, pending: false });
  }
  const queuedIds = new Set((await getAll('queue')).map(q => q.id));
  for (const row of localFoods) {
    if (!remoteFoodIds.has(row.id) && !row.pending && !queuedIds.has(row.id)) await del('foods', row.id);
  }

  // Months: merge anything that changed elsewhere.
  for (const f of remote) {
    const m = f.path.match(MONTH_PATH);
    if (!m) continue;
    const row = await get('months', m[1]);
    if (row && row.sha === f.sha) continue;
    const remoteData = JSON.parse(await gh.blobText(f.sha));
    const latest = await get('months', m[1]);
    if (latest?.dirty) await put('months', { ...latest, data: mergeMonth(latest.data, remoteData) });
    else await put('months', { month: m[1], data: mergeMonth(latest?.data ?? null, remoteData), sha: f.sha, dirty: false, rev: latest?.rev || 0, dirtySince: null });
  }

  // Documents.
  for (const [name, path] of Object.entries(DOCS)) {
    if (!remoteSha[path]) continue;
    const row = await kvGet(`doc:${name}`);
    if (row?.sha === remoteSha[path] || row?.dirty) continue;
    await kvSet(`doc:${name}`, { data: JSON.parse(await gh.blobText(remoteSha[path])), sha: remoteSha[path], dirty: false, rev: row?.rev || 0 });
  }

  await kvSet('lastSync', new Date().toISOString());
  onStatus('Up to date');
}
