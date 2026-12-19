// Local copy of the library plus a queue of changes waiting to go to GitHub.
//
// GitHub is the real copy. This cache lets the app open instantly and keep
// working without signal; queued saves are sent the next time sync() runs.

import { NUTRIENTS } from './schema.js';

const DB_NAME = 'food-label-maker';
const DB_VERSION = 1;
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

// ---------------------------------------------------------------------------
// Small key-value store (draft in progress, last sync time)
// ---------------------------------------------------------------------------

export async function kvGet(key) { return (await get('kv', key))?.value ?? null; }
export async function kvSet(key, value) { return put('kv', { key, value }); }
export async function kvDel(key) { return del('kv', key); }

// ---------------------------------------------------------------------------
// Library
// ---------------------------------------------------------------------------

export async function allFoods() {
  const rows = await getAll('foods');
  return rows.map(r => ({ ...r.food, _pending: r.pending }))
    .sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''));
}

export async function getFood(id) { return (await get('foods', id))?.food ?? null; }

export async function pendingCount() { return (await getAll('queue')).length; }

// photos: [{ path, base64 }] that are new with this save.
export async function saveFood(food, photos = []) {
  const existing = await get('foods', food.id);
  await put('foods', { id: food.id, food, sha: existing?.sha ?? null, pending: true });
  for (const p of photos) await put('photos', p);
  await put('queue', { op: 'save', id: food.id, photos: photos.map(p => p.path), ts: Date.now() });
}

export async function deleteFood(id) {
  const existing = await get('foods', id);
  await del('foods', id);
  await put('queue', { op: 'delete', id, photos: existing?.food?.photos || [], ts: Date.now() });
}

export async function cachedPhoto(path) { return (await get('photos', path))?.base64 ?? null; }

export async function getPhoto(path, gh) {
  const local = await cachedPhoto(path);
  if (local) return local;
  if (!gh?.configured) return null;
  const files = await gh.listFiles();
  const f = files.find(x => x.path === path);
  if (!f) return null;
  const base64 = await gh.blobBase64(f.sha);
  await put('photos', { path, base64 });
  return base64;
}

export async function resetLocal() {
  await clear('foods'); await clear('queue'); await clear('photos');
}

// ---------------------------------------------------------------------------
// CSV of the whole library (also committed as library.csv)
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
// Sync with GitHub
// ---------------------------------------------------------------------------

const FOOD_PATH = /^foods\/([^/]+)\.json$/;

export async function sync(gh, onStatus = () => {}) {
  if (!gh?.configured) throw new Error('Set up the GitHub repo in Settings to sync.');
  onStatus('Checking GitHub…');
  let remote = await gh.listFiles();

  // 1. Send queued changes, oldest first.
  const queue = (await getAll('queue')).sort((a, b) => a.seq - b.seq);
  for (const item of queue) {
    const remotePaths = new Set(remote.map(f => f.path));
    const files = [];
    let message;
    if (item.op === 'save') {
      const row = await get('foods', item.id);
      if (!row) { await del('queue', item.seq); continue; } // deleted since
      const food = row.food;
      onStatus(`Saving ${food.name || food.id}…`);
      files.push({ path: `foods/${food.id}.json`, content: JSON.stringify(food, null, 2) + '\n', encoding: 'utf-8' });
      for (const path of item.photos || []) {
        const base64 = await cachedPhoto(path);
        if (base64) files.push({ path, content: base64, encoding: 'base64' });
      }
      message = `${row.sha ? 'Update' : 'Add'} ${food.name || food.id}`;
    } else {
      onStatus('Deleting…');
      const paths = [`foods/${item.id}.json`, ...(item.photos || [])].filter(p => remotePaths.has(p));
      paths.forEach(path => files.push({ path, delete: true }));
      message = `Delete ${item.id}`;
      if (!files.length) { await del('queue', item.seq); continue; }
    }
    files.push({ path: 'library.csv', content: libraryCsv(await allFoods()), encoding: 'utf-8' });
    const { shas } = await gh.commit(files, message);
    if (item.op === 'save') {
      const row = await get('foods', item.id);
      if (row) {
        const stillQueued = (await getAll('queue')).some(q => q.seq !== item.seq && q.id === item.id);
        await put('foods', { ...row, sha: shas[`foods/${item.id}.json`] || row.sha, pending: stillQueued });
      }
    }
    await del('queue', item.seq);
    remote = await gh.listFiles();
  }

  // 2. Bring in changes made elsewhere.
  onStatus('Fetching library…');
  const localRows = await getAll('foods');
  const local = new Map(localRows.map(r => [r.id, r]));
  const remoteIds = new Set();
  for (const f of remote) {
    const m = f.path.match(FOOD_PATH);
    if (!m) continue;
    const id = m[1];
    remoteIds.add(id);
    const row = local.get(id);
    if (row && (row.sha === f.sha || row.pending)) continue;
    const food = JSON.parse(await gh.blobText(f.sha));
    await put('foods', { id, food, sha: f.sha, pending: false });
  }
  const queuedIds = new Set((await getAll('queue')).map(q => q.id));
  for (const row of localRows) {
    if (!remoteIds.has(row.id) && !row.pending && !queuedIds.has(row.id)) await del('foods', row.id);
  }
  await kvSet('lastSync', new Date().toISOString());
  onStatus('Up to date');
}
