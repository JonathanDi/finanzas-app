// Sincronización PC ↔ celular usando un archivo JSON en un repositorio PRIVADO de GitHub
// (API REST "Contents", que admite CORS desde el navegador). Ver docs/SYNC.md.
//
// Ciclo de syncNow():
//   1. GET del archivo (404 → documento vacío; se creará).
//   2. Fusión por id con last-write-wins (updatedAt) entre local (incluye borrados) y remoto.
//   3. Ganadores remotos → se aplican localmente con bulkPut(fromSync:true).
//   4. Si el documento fusionado difiere del remoto → PUT con el sha leído.
//      Si otro dispositivo escribió entre medio (409/422), se repite el ciclo (máx. 3 intentos).
//
// Las preferencias del usuario (SYNCED_SETTINGS) viajan en `settings: {clave: {value, updatedAt}}`
// y se fusionan por clave con last-write-wins (mergeSettings). Los ajustes del dispositivo
// (token, repo, tema…) nunca salen de él.

import * as store from './store.js';
import { SYNCED_STORES, SYNCED_SETTINGS, EPOCH_ISO, nowISO } from './model.js';
import { inboxPathFor, inboxToTransactions, mailTxId } from './bancolombia.js';

const API = 'https://api.github.com';
const TIMEOUT_MS = 15000;
const DEBOUNCE_MS = 1500;            // espera tras el último cambio local antes de enviar
const MAX_ATTEMPTS = 3;
const TOMBSTONE_TTL_DAYS = 90;           // borrados más viejos se podan del archivo remoto
const MIN_FOCUS_INTERVAL_MS = 30000;     // al volver a la pestaña, no sincronizar si se hizo hace <30 s
const REPO_RE = /^[\w.-]+\/[\w.-]+$/;

// pending: hay cambios locales que aún no llegaron al repositorio.
let status = { state: 'off', lastSyncAt: null, error: null, pending: false };
const statusListeners = new Set();

let running = null;     // promesa de la sincronización en curso
let rerun = false;      // llegaron cambios/solicitudes mientras se sincronizaba
let debounceTimer = null;
let autoStarted = false;
let lastSuccessMs = 0;
let dirtySeq = 0;       // cuenta cambios locales sincronizables
let syncedSeq = 0;      // último dirtySeq incluido en una sincronización exitosa

class ConflictError extends Error {}

// ───────────────────────── Estado ─────────────────────────

export function getStatus() { return { ...status }; }

/** fn(status) se llama de inmediato con el estado actual y luego en cada cambio. */
export function onStatus(fn) {
  statusListeners.add(fn);
  fn(getStatus());
  return () => statusListeners.delete(fn);
}

function setStatus(patch) {
  status = { ...status, ...patch };
  for (const fn of statusListeners) {
    try { fn(getStatus()); } catch (err) { console.error('[sync] listener falló', err); }
  }
}

export async function isConfigured() {
  const s = await store.getSettings();
  return Boolean(s.syncRepo && s.syncToken);
}

// ───────────────────────── Base64 UTF-8 ─────────────────────────

function base64ToText(b64) {
  const bin = atob(b64.replace(/\s/g, ''));
  const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function textToBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

// ───────────────────────── API de GitHub ─────────────────────────

/** Petición a la API. Devuelve {status, data}; 404 se devuelve (no lanza) si allow404. */
async function gh(path, token, { method = 'GET', body, allow404 = false } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(API + path, {
      method,
      cache: 'no-store', // la API responde con max-age=60: evitar leer un sha viejo
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    if (res.ok || (allow404 && res.status === 404)) {
      return { status: res.status, data: res.status === 404 ? null : await res.json() };
    }
    throw httpError(res);
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('GitHub tardó demasiado en responder (más de 15 s). Intenta de nuevo.');
    if (err instanceof TypeError) {
      throw new Error(navigator.onLine === false ? 'Sin conexión a internet.' : 'No se pudo contactar a GitHub. Revisa tu conexión.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function httpError(res) {
  const s = res.status;
  if (s === 401) return new Error('Token inválido o vencido. Crea uno nuevo en GitHub y pégalo en Ajustes.');
  if ((s === 403 || s === 429) && (res.headers.get('x-ratelimit-remaining') === '0' || s === 429)) {
    return new Error('GitHub limitó las peticiones temporalmente. Intenta de nuevo en unos minutos.');
  }
  if (s === 403 || s === 404) return new Error('El token no tiene acceso a ese repositorio (revisa el nombre y los permisos "Contents: Read and write").');
  if (s === 409 || s === 422) return new ConflictError('El archivo cambió en GitHub mientras se sincronizaba.');
  return new Error(`GitHub respondió con un error (HTTP ${s}).`);
}

function contentsPath(repo, path) {
  return `/repos/${repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}`;
}

/** Lee el documento remoto. Devuelve {doc|null, sha|null}. */
async function readRemote(repo, token, path) {
  const { data } = await gh(contentsPath(repo, path), token, { allow404: true });
  if (!data) return { doc: null, sha: null };
  if (Array.isArray(data) || data.type !== 'file') throw new Error(`"${path}" en el repositorio no es un archivo.`);
  let b64 = data.content;
  if (!b64 && data.size > 0) {
    // Archivos > 1 MB: la API de contenidos no incluye el contenido; se lee como blob.
    b64 = (await gh(`/repos/${repo}/git/blobs/${data.sha}`, token)).data.content;
  }
  let doc;
  try { doc = JSON.parse(base64ToText(b64 || '') || '{}'); } catch {
    throw new Error(`"${path}" en GitHub no es un JSON válido. Corrígelo o bórralo para recrearlo.`);
  }
  if (!doc || typeof doc !== 'object' || (doc.app && doc.app !== 'finanzas')) throw new Error(`"${path}" en GitHub no es un archivo de Finanzas.`);
  return { doc, sha: data.sha };
}

function deviceName() {
  return /Android|iPhone|iPad|Mobi/i.test(navigator.userAgent) ? 'celular' : 'pc';
}

/**
 * Prueba repositorio y token sin tocar datos. Exige que el repositorio sea privado.
 * Devuelve {ok:true, repo, message} o lanza Error legible.
 */
export async function testConnection(repo, token) {
  repo = (repo || '').trim();
  token = (token || '').trim();
  if (!REPO_RE.test(repo)) throw new Error('Escribe el repositorio como usuario/repositorio (p. ej. ana/finanzas-data).');
  if (!token) throw new Error('Falta el token.');
  const { data } = await gh(`/repos/${repo}`, token);
  if (data.private !== true) {
    throw new Error('El repositorio es PÚBLICO. Tus datos financieros quedarían expuestos: hazlo privado en GitHub (Settings → Danger Zone) o usa otro.');
  }
  if (data.permissions && data.permissions.push === false) {
    throw new Error('Tu usuario no tiene permiso de escritura en ese repositorio.');
  }
  return { ok: true, repo: data.full_name, message: `Conexión correcta con ${data.full_name} (privado).` };
}

/**
 * Valida y guarda repositorio, token y ruta; luego sincroniza.
 * Con repo o token vacíos, desactiva la sincronización.
 */
export async function configure(repo, token, path = 'finanzas.json') {
  repo = (repo || '').trim();
  token = (token || '').trim();
  path = (path || '').trim().replace(/^\/+/, '') || 'finanzas.json';
  if (repo && token) await testConnection(repo, token);
  await store.setSetting('syncRepo', repo);
  await store.setSetting('syncToken', token);
  await store.setSetting('syncPath', path);
  if (!repo || !token) {
    setStatus({ state: 'off', error: null });
    return null;
  }
  return syncNow();
}

// ───────────────────────── Fusión ─────────────────────────

/**
 * Fusiona listas local y remota de una entidad (LWW por updatedAt).
 * Devuelve {merged, toApply, pushed, changed}:
 *  - merged:  lo que debe quedar en el archivo remoto (sin tombstones viejos)
 *  - toApply: ganadores remotos que hay que guardar localmente
 *  - pushed:  registros locales que el remoto no tenía o tenía más viejos
 *  - changed: el archivo remoto debe reescribirse
 */
export function mergeEntity(localList, remoteList, cutoffIso) {
  const local = new Map(localList.map((o) => [o.id, o]));
  const remote = new Map(remoteList.filter((o) => o && o.id).map((o) => [o.id, o]));
  const ts = (o) => String(o?.updatedAt || '');
  const merged = [];
  const toApply = [];
  let pushed = 0;

  for (const id of new Set([...local.keys(), ...remote.keys()])) {
    const l = local.get(id);
    const r = remote.get(id);
    const remoteWins = r && (!l || ts(r) > ts(l));
    const winner = remoteWins ? r : l;
    if (remoteWins) toApply.push(r);
    if (winner.deleted && ts(winner) < cutoffIso) continue; // tombstone viejo: fuera del remoto
    if (!remoteWins && (!r || ts(l) > ts(r))) pushed++;
    merged.push(winner);
  }
  const changed = merged.length !== remote.size
    || merged.some((o) => ts(remote.get(o.id)) !== ts(o));
  return { merged, toApply, pushed, changed };
}

/**
 * Fusiona preferencias por clave (función pura).
 * @param {object} local  {clave: {value, updatedAt}} de este dispositivo (solo claves sincronizables)
 * @param {object} [remote] `settings` del documento remoto (puede faltar o venir mal formado)
 * @returns {{merged:object, toApply:object, pushed:number, changed:boolean}}
 *  - merged:  `settings` para el remoto; conserva claves remotas desconocidas (versiones más nuevas)
 *  - toApply: ganadores remotos a guardar localmente (solo claves sincronizables)
 *  - pushed:  claves locales que el remoto no tenía o tenía más viejas
 * Sin updatedAt cuenta como EPOCH_ISO. Empate de fecha con valores distintos → gana el remoto
 * (así los dispositivos convergen aunque ambos traigan ajustes viejos sin fecha).
 */
export function mergeSettings(local = {}, remote = undefined) {
  const rem = remote && typeof remote === 'object' && !Array.isArray(remote) ? remote : {};
  const valid = (e) => e && typeof e === 'object' && 'value' in e;
  const ts = (e) => String(e?.updatedAt || EPOCH_ISO);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const merged = { ...rem };
  const toApply = {};
  let pushed = 0;
  let changed = false;
  for (const key of new Set([...Object.keys(local || {}), ...Object.keys(rem)])) {
    const l = valid(local?.[key]) ? local[key] : null;
    const r = valid(rem[key]) ? rem[key] : null;
    if (!l) {
      if (r && SYNCED_SETTINGS.includes(key)) toApply[key] = r;
      continue;
    }
    if (r && (ts(r) > ts(l) || (ts(r) === ts(l) && !same(r.value, l.value)))) {
      toApply[key] = r;
      continue;
    }
    if (!r || ts(l) > ts(r)) {
      merged[key] = { value: l.value, updatedAt: ts(l) };
      pushed++;
      changed = true;
    }
  }
  return { merged, toApply, pushed, changed };
}

// ───────────────────────── Sincronización ─────────────────────────

/** Nunca hay dos sincronizaciones a la vez: si ya hay una, se devuelve esa y se agenda otra. */
export function syncNow() {
  if (running) { rerun = true; return running; }
  running = runSync().finally(() => {
    running = null;
    if (rerun) { rerun = false; schedule(); }
  });
  return running;
}

async function runSync() {
  const s = await store.getSettings();
  if (!s.syncRepo || !s.syncToken) {
    setStatus({ state: 'off', error: null });
    throw new Error('La sincronización no está configurada. Ve a Ajustes.');
  }
  setStatus({ state: 'syncing', error: null });
  const seq = dirtySeq;
  try {
    if (navigator.onLine === false) throw new Error('Sin conexión a internet.');
    if (!REPO_RE.test(s.syncRepo)) throw new Error('El repositorio configurado no es válido (usuario/repositorio).');
    const path = s.syncPath || 'finanzas.json';

    const totals = { pushed: 0, pulled: 0 };
    for (let attempt = 1; ; attempt++) {
      try {
        await syncCycle(s.syncRepo, s.syncToken, path, totals);
        break;
      } catch (err) {
        if (!(err instanceof ConflictError) || attempt >= MAX_ATTEMPTS) throw err;
      }
    }

    // Gastos que llegaron por correo (buzón escrito por el workflow). Va DESPUÉS de traer lo remoto para no pisar
    // un gasto ya importado y editado en otro dispositivo; si crea algo, se envía en otro ciclo.
    const imported = await importMailInbox(s.syncRepo, s.syncToken, path);
    if (imported) {
      totals.pulled += imported;
      for (let attempt = 1; ; attempt++) {
        try {
          await syncCycle(s.syncRepo, s.syncToken, path, totals);
          break;
        } catch (err) {
          if (!(err instanceof ConflictError) || attempt >= MAX_ATTEMPTS) throw err;
        }
      }
      for (const fn of mailListeners) fn(imported);
    }

    const at = nowISO();
    await store.setSetting('lastSyncAt', at);
    if (totals.pushed) await store.setSetting('lastPushAt', at);
    lastSuccessMs = Date.now();
    syncedSeq = Math.max(syncedSeq, seq);
    setStatus({ state: 'idle', lastSyncAt: at, error: null, pending: dirtySeq > syncedSeq });
    return { pushed: totals.pushed, pulled: totals.pulled, at };
  } catch (err) {
    setStatus({ state: 'error', error: err.message, offline: navigator.onLine === false });
    throw err;
  }
}

/** Avisa (n) cuando un sync crea gastos nuevos desde el buzón de correo. Devuelve la función para dejar de escuchar. */
export function onMailImported(fn) {
  mailListeners.add(fn);
  return () => mailListeners.delete(fn);
}
const mailListeners = new Set();

/**
 * Lee el buzón de Bancolombia (si existe) y guarda los gastos que aún no están. Es un extra: cualquier problema
 * con ese archivo (no existe, JSON dañado, formato raro) se ignora sin afectar la sincronización de los datos.
 * @returns {Promise<number>} gastos creados
 */
async function importMailInbox(repo, token, dataPath) {
  let inbox;
  try {
    const { data } = await gh(contentsPath(repo, inboxPathFor(dataPath)), token, { allow404: true });
    if (!data || Array.isArray(data) || data.type !== 'file') return 0;
    let b64 = data.content;
    if (!b64 && data.size > 0) b64 = (await gh(`/repos/${repo}/git/blobs/${data.sha}`, token)).data.content;
    inbox = JSON.parse(base64ToText(b64 || '') || '{}');
  } catch (err) {
    if (err instanceof ConflictError) throw err;
    return 0;
  }
  if (!inbox || inbox.app !== 'finanzas-inbox' || !Array.isArray(inbox.items) || !inbox.items.length) return 0;

  const existingIds = new Set();
  for (const it of inbox.items) {
    const id = it?.id && mailTxId(it.id);
    if (id && await store.get('transactions', id)) existingIds.add(id);   // get() incluye borrados
  }
  const { txs } = inboxToTransactions(inbox, {
    existingIds,
    categories: await store.getAll('categories'),
    transactions: await store.getAll('transactions'),
  });
  if (!txs.length) return 0;
  await store.bulkPut('transactions', txs);
  return txs.length;
}

/** Un ciclo GET → fusión → aplicar local → PUT. Actualiza totals (pulled se acumula entre reintentos). */
async function syncCycle(repo, token, path, totals) {
  const { doc, sha } = await readRemote(repo, token, path);
  const cutoff = new Date(Date.now() - TOMBSTONE_TTL_DAYS * 86400000).toISOString();
  // Se parte del documento remoto para conservar claves que esta versión no conoce (p. ej. una
  // entidad agregada en una versión más nueva de la app): nunca se descartan datos ajenos.
  // Un remoto viejo sin alguna entidad (p. ej. sin 'loans') se fusiona como lista vacía.
  const out = { ...(doc || {}), app: 'finanzas', version: 1, updatedAt: nowISO() };
  let pushed = 0;
  let changed = !doc;

  for (const name of SYNCED_STORES) {
    const localList = await store.getAll(name, { includeDeleted: true });
    const remoteList = Array.isArray(doc?.[name]) ? doc[name] : [];
    const m = mergeEntity(localList, remoteList, cutoff);
    if (m.toApply.length) {
      await store.bulkPut(name, m.toApply, { fromSync: true });
      totals.pulled += m.toApply.length;
    }
    out[name] = m.merged;
    pushed += m.pushed;
    changed = changed || m.changed;
  }

  // Preferencias (LWW por clave). Sin ajustes de ningún lado no se agrega la clave al documento.
  const ms = mergeSettings(await store.getSyncedSettingEntries(), doc?.settings);
  if (Object.keys(ms.toApply).length) totals.pulled += await store.applySyncedSettings(ms.toApply);
  if (Object.keys(ms.merged).length || (doc && 'settings' in doc)) out.settings = ms.merged;
  pushed += ms.pushed;
  changed = changed || ms.changed;

  if (changed) {
    await gh(contentsPath(repo, path), token, {
      method: 'PUT',
      body: {
        message: `sync: ${deviceName()} ${out.updatedAt}`,
        content: textToBase64(JSON.stringify(out)),
        ...(sha ? { sha } : {}),
      },
    });
  }
  totals.pushed = pushed;
}

// ───────────────────────── Sincronización automática ─────────────────────────

/** Sincroniza en segundo plano si está configurado; los errores quedan en getStatus(). */
async function autoSync() {
  try {
    if (await isConfigured()) await syncNow();
  } catch { /* ya reflejado en el estado */ }
}

/** Agenda una sincronización tras DEBOUNCE_MS; con la página oculta (app minimizada) va de inmediato. */
function schedule() {
  clearTimeout(debounceTimer);
  debounceTimer = null;
  if (document.visibilityState === 'hidden') { autoSync(); return; }
  debounceTimer = setTimeout(() => { debounceTimer = null; autoSync(); }, DEBOUNCE_MS);
}

function markDirty() {
  dirtySeq++;
  if (!status.pending) setStatus({ pending: true });
}

/** Al ocultarse la página (iOS puede congelarla en cualquier momento) se envía lo pendiente ya. */
function flushOnHide() {
  if (!debounceTimer && !status.pending) return;
  clearTimeout(debounceTimer);
  debounceTimer = null;
  autoSync();
}

export function startAutoSync() {
  if (autoStarted) return;
  autoStarted = true;

  store.getSettings().then((s) => {
    if (s.syncRepo && s.syncToken && status.state === 'off') setStatus({ state: 'idle', lastSyncAt: s.lastSyncAt });
  }).catch(() => {});
  autoSync();

  window.addEventListener('online', autoSync);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { flushOnHide(); return; }
    if (status.pending || status.state === 'error' || Date.now() - lastSuccessMs > MIN_FOCUS_INTERVAL_MS) autoSync();
  });
  window.addEventListener('pagehide', flushOnHide);

  store.subscribe((evt) => {
    // Solo cambios hechos aquí: los aplicados por el propio sync ('sync') o por otra
    // pestaña ('remote', que sincroniza por su cuenta) no deben disparar otro envío.
    if (evt.source !== 'local') return;
    if (SYNCED_STORES.includes(evt.store) || (evt.store === 'meta' && SYNCED_SETTINGS.includes(evt.key))) {
      markDirty();
      schedule();
    } else if (evt.store === 'meta' && ['syncRepo', 'syncToken', 'syncPath'].includes(evt.key)) schedule();
  });
}
