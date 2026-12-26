// Persistencia local en IndexedDB (fuente de verdad del dispositivo, funciona offline).
// Contrato: ver "store.js" en ARCHITECTURE.md.
//
// Eventos de subscribe(fn): fn({store, op, source, key?})
//   store:  'transactions' | 'categories' | 'budgets' | 'wishlist' | 'loans' | 'usd' | 'planned' | 'meta'
//   op:     'put' | 'remove' | 'bulkPut' | 'setting' | 'import' | 'seed'
//   source: 'local'  → cambio hecho en esta pestaña
//           'sync'   → cambio aplicado por sync.js al recibir datos del servidor
//           'remote' → cambio hecho en otra pestaña (vía BroadcastChannel)
//   key:    solo para op 'setting' (nombre del ajuste)

import {
  SYNCED_STORES, DEFAULT_CATEGORIES, DEFAULT_SETTINGS, SYNCED_SETTINGS, EPOCH_ISO,
  createTransaction, createCategory, createBudget, createWishItem, createLoan, createUsdMove, createPlanned, nowISO, gmfId, gmfAmount, gmfApplies, GMF_CATEGORY,
} from './model.js';

const DB_NAME = 'finanzas';
// Historial de versiones (onupgradeneeded solo crea lo que falta: nunca borra datos existentes):
//   1 → transactions, categories, budgets, wishlist, meta
//   2 → + loans
//   3 → + usd (cuenta en dólares)
//   4 → + planned (gastos de un solo mes)
// Un dispositivo que ya abrió una versión no puede volver a una app anterior (IndexedDB no baja de versión).
const DB_VERSION = 4;

// Marca de tiempo fija para las categorías por defecto: así un dispositivo nuevo nunca
// "gana" (LWW) sobre una categoría que el usuario ya editó en otro dispositivo.
const DEFAULT_CATEGORY_TS = '2026-01-01T00:00:00.000Z';

// Ajustes que no deben viajar en un respaldo (son propios de este dispositivo o secretos).
const LOCAL_ONLY_SETTINGS = ['syncToken', 'syncRepo', 'syncPath', 'lastSyncAt', 'lastPushAt', 'seeded', 'theme', 'mailInbox'];

// Normalizan registros importados/sembrados a la forma exacta de model.js.
const FACTORIES = {
  transactions: createTransaction,
  categories: createCategory,
  budgets: createBudget,
  wishlist: createWishItem,
  loans: createLoan,
  usd: createUsdMove,
  planned: createPlanned,
};

// ───────────────────────── IndexedDB básico ─────────────────────────

let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      // Sirve para crear desde cero y para migrar (p. ej. v1 → v2 agrega 'loans'): los stores
      // existentes y sus datos se conservan tal cual.
      const db = req.result;
      for (const name of SYNCED_STORES) {
        if (db.objectStoreNames.contains(name)) continue;
        const os = db.createObjectStore(name, { keyPath: 'id' });
        os.createIndex('updatedAt', 'updatedAt');
        if (name === 'transactions') os.createIndex('date', 'date');
        if (name === 'budgets' || name === 'planned') os.createIndex('month', 'month');
        if (name === 'loans') os.createIndex('status', 'status');
      }
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
    };
    req.onsuccess = () => {
      const db = req.result;
      // Si otra pestaña abre una versión más nueva, cerramos para no bloquearla.
      db.onversionchange = () => { db.close(); dbPromise = null; };
      resolve(db);
    };
    req.onerror = () => { dbPromise = null; reject(req.error); };
    req.onblocked = () => console.warn('[store] IndexedDB bloqueada por otra pestaña abierta.');
  });
  return dbPromise;
}

/** Promesa de un IDBRequest. */
function reqP(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Promesa que se resuelve cuando la transacción se confirma. */
function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new DOMException('Transacción abortada', 'AbortError'));
  });
}

async function objectStore(name, mode = 'readonly') {
  const db = await openDB();
  const tx = db.transaction(name, mode);
  return { tx, os: tx.objectStore(name) };
}

// ───────────────────────── Notificaciones ─────────────────────────

const listeners = new Set();
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('finanzas') : null;

if (channel) {
  channel.onmessage = (e) => emit({ ...e.data, source: 'remote' });
}

function emit(evt) {
  for (const fn of listeners) {
    try { fn(evt); } catch (err) { console.error('[store] listener falló', err); }
  }
}

/** Notifica a esta pestaña y a las demás (sin re-difundir lo que llega de otras). */
function notify(evt) {
  emit(evt);
  if (channel) {
    try { channel.postMessage({ store: evt.store, op: evt.op, key: evt.key }); } catch { /* pestaña cerrándose */ }
  }
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// ───────────────────────── CRUD ─────────────────────────

export async function getAll(store, { includeDeleted = false } = {}) {
  const { os } = await objectStore(store);
  const all = await reqP(os.getAll());
  return includeDeleted ? all : all.filter((o) => !o.deleted);
}

export async function get(store, id) {
  const { os } = await objectStore(store);
  return reqP(os.get(id));
}

/** `updatedAt` fijo: para lo generado solo (recurrentes), de modo que cualquier edición a mano le gane. */
export async function put(store, obj, { updatedAt } = {}) {
  const rec = store === 'meta' ? { ...obj } : { ...obj, updatedAt: updatedAt || nowISO() };
  const { tx, os } = await objectStore(store, 'readwrite');
  os.put(rec);
  await txDone(tx);
  notify({ store, op: 'put', source: 'local' });
  return rec;
}

/** Borrado lógico: deja un tombstone para que la sincronización propague el borrado. */
export async function remove(store, id) {
  const { tx, os } = await objectStore(store, 'readwrite');
  const cur = await reqP(os.get(id));
  if (!cur) return;
  os.put({ ...cur, deleted: true, updatedAt: nowISO() });
  await txDone(tx);
  notify({ store, op: 'remove', source: 'local' });
}

/**
 * Escribe varios registros en una sola transacción.
 *  - stamp: pone updatedAt = ahora en cada registro.
 *  - lww:   last-write-wins; solo sobrescribe si entrante.updatedAt >= existente.updatedAt.
 * Devuelve cuántos registros se escribieron.
 */
async function writeMany(store, objs, { stamp, lww }) {
  if (!objs.length) return 0;
  const { tx, os } = await objectStore(store, 'readwrite');
  const now = nowISO();
  let written = 0;
  for (const o of objs) {
    const rec = stamp ? { ...o, updatedAt: now } : o;
    if (!lww) { os.put(rec); written++; continue; }
    const g = os.get(rec.id);
    g.onsuccess = () => {
      const cur = g.result;
      if (!cur || String(rec.updatedAt || '') >= String(cur.updatedAt || '')) { os.put(rec); written++; }
    };
  }
  await txDone(tx);
  return written;
}

export async function bulkPut(store, objs, { fromSync = false } = {}) {
  const written = await writeMany(store, objs, { stamp: !fromSync, lww: fromSync });
  if (written) notify({ store, op: 'bulkPut', source: fromSync ? 'sync' : 'local' });
}

/** Pone o quita el 4x1000 de un movimiento; si cambió el monto o la fecha, lo recalcula. */
export async function setGmf(parent, on) {
  const id = gmfId(parent.id);
  const cur = await get('transactions', id);
  if (on && !parent.deleted && gmfApplies(parent)) {
    await put('transactions', createTransaction({
      id, type: 'expense', amount: gmfAmount(parent.amount), date: parent.date, countMonth: parent.countMonth, accountId: 'bank', categoryId: GMF_CATEGORY,
      description: `4x1000 · ${parent.description || 'movimiento'}`, createdAt: cur?.createdAt,
    }));
  } else if (cur && !cur.deleted) await remove('transactions', id);
}

// ───────────────────────── Ajustes (store 'meta') ─────────────────────────

export async function getSetting(key, fallback) {
  const rec = await get('meta', key);
  if (rec !== undefined) return rec.value;
  return fallback !== undefined ? fallback : DEFAULT_SETTINGS[key];
}

// Cada fila de 'meta' es {key, value, updatedAt}. updatedAt permite fusionar por clave (LWW) las
// preferencias sincronizadas; filas de versiones anteriores no lo traen y cuentan como EPOCH_ISO.

export async function setSetting(key, value) {
  const { tx, os } = await objectStore('meta', 'readwrite');
  os.put({ key, value, updatedAt: nowISO() });
  await txDone(tx);
  notify({ store: 'meta', op: 'setting', key, source: 'local' });
}

/**
 * Preferencias sincronizables guardadas en este dispositivo: {clave: {value, updatedAt}}.
 * Solo las que el usuario fijó alguna vez (los valores por defecto no se envían).
 */
export async function getSyncedSettingEntries() {
  const rows = await getAll('meta', { includeDeleted: true });
  const out = {};
  for (const r of rows) {
    if (SYNCED_SETTINGS.includes(r.key)) out[r.key] = { value: r.value, updatedAt: r.updatedAt || EPOCH_ISO };
  }
  return out;
}

/**
 * Aplica preferencias recibidas por sincronización ({clave: {value, updatedAt}}), respetando LWW
 * contra lo guardado (solo claves sincronizables). Devuelve cuántas escribió.
 */
export async function applySyncedSettings(entries) {
  const list = Object.entries(entries || {}).filter(([k, e]) => SYNCED_SETTINGS.includes(k) && e && typeof e === 'object');
  if (!list.length) return 0;
  const { tx, os } = await objectStore('meta', 'readwrite');
  let written = 0;
  for (const [key, e] of list) {
    const g = os.get(key);
    g.onsuccess = () => {
      const cur = g.result;
      const ts = String(e.updatedAt || EPOCH_ISO);
      if (!cur || ts >= String(cur.updatedAt || EPOCH_ISO)) { os.put({ key, value: e.value, updatedAt: ts }); written++; }
    };
  }
  await txDone(tx);
  if (written) notify({ store: 'meta', op: 'setting', source: 'sync' });
  return written;
}

export async function getSettings() {
  const rows = await getAll('meta', { includeDeleted: true });
  const saved = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return { ...DEFAULT_SETTINGS, ...saved };
}

// ───────────────────────── Respaldo ─────────────────────────

export async function exportAll() {
  const out = { app: 'finanzas', version: 1, exportedAt: nowISO() };
  for (const name of SYNCED_STORES) out[name] = await getAll(name, { includeDeleted: true });
  const settings = await getSettings();
  for (const k of LOCAL_ONLY_SETTINGS) delete settings[k];
  out.settings = settings;
  return out;
}

/**
 * Acepta respaldos de exportAll() y el seed generado desde el Excel (private/seed.json)
 * ({app, version, transactions, budgets, wishlist}; categories, loans y settings opcionales:
 * respaldos anteriores a los préstamos no traen 'loans' y no los tocan).
 * mode 'merge':   combina con lo existente; gana la versión más reciente (updatedAt).
 * mode 'replace': lo importado pasa a ser la verdad: se escribe con updatedAt = ahora y lo
 *                 que no venga en el archivo se borra (tombstone, para que se propague al sync).
 */
export async function importAll(data, { mode = 'merge' } = {}) {
  if (!data || typeof data !== 'object' || data.app !== 'finanzas') {
    throw new Error('El archivo no es un respaldo válido de Finanzas.');
  }
  if (mode !== 'merge' && mode !== 'replace') throw new Error(`Modo de importación desconocido: ${mode}`);

  for (const name of SYNCED_STORES) {
    // Una entidad ausente en el archivo (p. ej. el seed no trae categorías) no se toca.
    if (!Array.isArray(data[name])) continue;
    const incoming = data[name].map((o) => FACTORIES[name](o));
    if (mode === 'merge') {
      await writeMany(name, incoming, { stamp: false, lww: true });
    } else {
      const keep = new Set(incoming.map((o) => o.id));
      const gone = (await getAll(name)).filter((o) => !keep.has(o.id)).map((o) => ({ ...o, deleted: true }));
      await writeMany(name, [...incoming, ...gone], { stamp: true, lww: false });
    }
    notify({ store: name, op: 'import', source: 'local' });
  }

  if (data.settings && typeof data.settings === 'object') {
    for (const [k, v] of Object.entries(data.settings)) {
      if (!(k in DEFAULT_SETTINGS) || LOCAL_ONLY_SETTINGS.includes(k)) continue;
      if (mode === 'replace') await setSetting(k, v);
      else await mergeSetting(k, v, data.exportedAt);
    }
  }
}

/**
 * "Combinar": un ajuste del archivo solo entra si es más reciente que el local, y conserva la fecha del
 * respaldo para que no le gane a ediciones posteriores de otro dispositivo al sincronizar.
 */
async function mergeSetting(key, value, exportedAt) {
  const cur = await get('meta', key);
  const at = String(exportedAt || EPOCH_ISO);
  if (cur ? String(cur.updatedAt || EPOCH_ISO) >= at : JSON.stringify(value) === JSON.stringify(DEFAULT_SETTINGS[key])) return;
  const { tx, os } = await objectStore('meta', 'readwrite');
  os.put({ key, value, updatedAt: at });
  await txDone(tx);
  notify({ store: 'meta', op: 'setting', key, source: 'local' });
}

// ───────────────────────── Datos iniciales ─────────────────────────

let seedPromise = null;

/** Idempotente: puede llamarse en cada arranque. */
export function ensureSeeded() {
  if (!seedPromise) seedPromise = seed().finally(() => { seedPromise = null; });
  return seedPromise;
}

async function seed() {
  // 1) Categorías por defecto que falten (primera ejecución o categorías nuevas en una versión futura).
  const have = new Set((await getAll('categories', { includeDeleted: true })).map((c) => c.id));
  const missing = DEFAULT_CATEGORIES
    .filter((c) => !have.has(c.id))
    .map((c) => createCategory({ ...c, updatedAt: DEFAULT_CATEGORY_TS }));
  if (await writeMany('categories', missing, { stamp: false, lww: true })) {
    notify({ store: 'categories', op: 'seed', source: 'local' });
  }

  // 2) Seed opcional en ./data/seed.json, solo una vez por dispositivo. El repo público NO lo
  //    incluye (datos personales): normalmente se importa private/seed.json desde Ajustes.
  if (await getSetting('seeded', false)) return;
  const data = await fetchSeed();
  if (data === undefined) return; // error de red: se reintenta en el próximo arranque
  if (data) {
    for (const name of ['transactions', 'budgets', 'wishlist']) {
      const recs = (Array.isArray(data[name]) ? data[name] : []).map((o) => FACTORIES[name](o));
      // Ids deterministas + LWW: nunca duplica ni pisa ediciones más nuevas.
      if (await writeMany(name, recs, { stamp: false, lww: true })) {
        notify({ store: name, op: 'seed', source: 'local' });
      }
    }
  }
  await setSetting('seeded', true);
}

/** Objeto del seed, null si no existe (404/inválido), undefined si falló la red. */
async function fetchSeed() {
  const base = globalThis.document?.baseURI || globalThis.location?.href;
  try {
    const res = await fetch(new URL('./data/seed.json', base), { cache: 'no-cache' });
    if (!res.ok) return null;
    const data = await res.json();
    return data && data.app === 'finanzas' ? data : null;
  } catch (err) {
    if (err instanceof SyntaxError) return null;
    console.warn('[store] No se pudo descargar data/seed.json; se reintentará.', err);
    return undefined;
  }
}
