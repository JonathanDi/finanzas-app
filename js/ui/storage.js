// Estado de almacenamiento: uso de espacio, último respaldo, exportar e importar con validación.
// Lo abre el botón "Local / Sincronizar" de la barra superior. La fecha del último respaldo vive en
// localStorage de este dispositivo (cada dispositivo tiene su propio respaldo).

import * as store from '../store.js';
import * as sync from '../sync.js';
import { todayStr } from '../model.js';
import { esc, number } from '../format.js';
import {
  openSheet, closeSheet, sheetHeader, confirmDialog, toast, download, transactionsCsv, readLocal, writeLocal,
} from './components.js';

const LAST_EXPORT_KEY = 'finanzas.lastExportAt';
export const STALE_DAYS = 15;

/* ---------- Último respaldo ---------- */

export const lastExportAt = () => readLocal(LAST_EXPORT_KEY, null);

/** Días desde el último respaldo exportado; null si nunca se exportó. */
export function backupAgeDays(now = Date.now()) {
  const at = lastExportAt();
  const t = at ? Date.parse(at) : NaN;
  return Number.isFinite(t) ? Math.floor((now - t) / 86_400_000) : null;
}

/** ¿Toca avisar? Hay datos y el último respaldo tiene más de STALE_DAYS días (o nunca se hizo). */
export function backupIsStale(hasData, now = Date.now()) {
  if (!hasData) return false;
  const age = backupAgeDays(now);
  return age == null || age > STALE_DAYS;
}

/* ---------- Exportar ---------- */

export async function exportJson() {
  const data = await store.exportAll();
  download(`tunjo-respaldo-${todayStr()}.json`, JSON.stringify(data, null, 2), 'application/json');
  writeLocal(LAST_EXPORT_KEY, new Date().toISOString());
  window.dispatchEvent(new CustomEvent('finanzas:backup'));
}

export function exportCsv(ctx) {
  download(`tunjo-movimientos-${todayStr()}.csv`, transactionsCsv(ctx.transactions, ctx.catMap), 'text/csv');
}

/* ---------- Importar con validación de esquema ---------- */

const COLLECTIONS = ['transactions', 'categories', 'budgets', 'wishlist', 'loans', 'usd', 'planned'];
const COLLECTION_LABEL = {
  transactions: 'movimientos', categories: 'categorías', budgets: 'presupuestos', wishlist: 'deseos', loans: 'préstamos', usd: 'movimientos en dólares', planned: 'gastos de un solo mes',
};

/**
 * Valida la forma del archivo antes de tocar nada. Devuelve {data, counts} o lanza Error con un
 * mensaje legible. Acepta respaldos (`exportAll`) y el seed (sin `app`, con `transactions`).
 */
export function validateBackup(raw) {
  let data = raw;
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('El archivo no tiene el formato de un respaldo de Tunjo.');
  if (!data.app && Array.isArray(data.transactions)) data = { app: 'finanzas', version: 1, ...data };
  if (data.app !== 'finanzas') throw new Error('El archivo no es un respaldo de Tunjo (falta app: "finanzas").');
  if (data.version != null && (!Number.isInteger(data.version) || data.version > 1)) {
    throw new Error(`Versión de respaldo no soportada (${data.version}). Actualiza la app e inténtalo de nuevo.`);
  }
  const counts = {};
  for (const name of COLLECTIONS) {
    if (data[name] == null) continue;
    if (!Array.isArray(data[name])) throw new Error(`"${name}" debe ser una lista.`);
    const bad = data[name].findIndex((o) => !o || typeof o !== 'object' || Array.isArray(o));
    if (bad >= 0) throw new Error(`"${name}" tiene un elemento inválido (posición ${bad + 1}).`);
    counts[name] = data[name].length;
  }
  for (const [i, t] of (data.transactions || []).entries()) {
    const okAmount = Number.isFinite(Number(t.amount));
    const okDate = typeof t.date === 'string' && /^\d{4}-\d{2}-\d{2}/.test(t.date);
    if (!okAmount || !okDate) throw new Error(`El movimiento ${i + 1} no tiene monto o fecha válidos.`);
  }
  const badPlan = (data.planned || []).findIndex((x) => !/^\d{4}-\d{2}$/.test(x.month || '') || !Number.isFinite(Number(x.amount)));
  if (badPlan >= 0) throw new Error(`El gasto de un solo mes ${badPlan + 1} no tiene monto o mes válidos.`);
  if (!Object.keys(counts).length) throw new Error('El archivo no contiene datos para importar.');
  return { data, counts };
}

const countsText = (counts) => Object.entries(counts)
  .filter(([, n]) => n > 0)
  .map(([k, n]) => `${number(n)} ${COLLECTION_LABEL[k]}`).join(', ') || 'sin registros';

/** Lee, valida y, tras confirmar, importa. Devuelve el mensaje a mostrar o null si se canceló. */
export async function importFileSafely(file, mode) {
  let raw;
  try { raw = JSON.parse(await file.text()); } catch { throw new Error('El archivo no es un JSON válido.'); }
  const { data, counts } = validateBackup(raw);
  const replace = mode === 'replace';
  const ok = await confirmDialog({
    title: replace ? '¿Reemplazar todos los datos?' : '¿Combinar con tus datos?',
    message: `El archivo trae ${countsText(counts)}. ${replace
      ? 'Lo que no esté en el archivo se eliminará de este dispositivo (y del repositorio al sincronizar).'
      : 'Se conserva lo más reciente de cada registro; no se borra nada.'}`,
    ok: replace ? 'Reemplazar' : 'Importar', danger: replace,
  });
  if (!ok) return null;
  const toImport = replace && !Array.isArray(data.categories)
    ? { ...data, categories: await store.getAll('categories') }   // un seed sin categorías no debe borrar las actuales
    : data;
  await store.importAll(toImport, { mode });
  return `Importado: ${countsText(counts)} ✓`;
}

export function pickAndImport(mode = 'merge') {
  const input = Object.assign(document.createElement('input'), { type: 'file', accept: 'application/json,.json' });
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      const msg = await importFileSafely(file, mode);
      if (msg) toast(msg);
    } catch (err) { toast(err.message, { duration: 8000 }); }
  });
  input.click();
}

/* ---------- Uso de espacio ---------- */

function kb(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toLocaleString('es-CO', { maximumFractionDigits: 1 })} KB`;
  return `${(bytes / 1024 / 1024).toLocaleString('es-CO', { maximumFractionDigits: 1 })} MB`;
}

function localStorageBytes() {
  try {
    let n = 0;
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      n += (k.length + (localStorage.getItem(k) || '').length) * 2;   // UTF-16
    }
    return n;
  } catch { return null; }
}

async function usageInfo() {
  const est = await navigator.storage?.estimate?.().catch(() => null);
  const persisted = await navigator.storage?.persisted?.().catch(() => null);
  // Tamaño de los datos tal como se exportan (más fiable que `usage`, que incluye la caché de la app).
  const dataBytes = new Blob([JSON.stringify(await store.exportAll())]).size;
  return { usage: est?.usage ?? null, quota: est?.quota ?? null, persisted, dataBytes, lsBytes: localStorageBytes() };
}

/* ---------- Hoja ---------- */

const when = (iso) => new Date(iso).toLocaleString('es-CO', { dateStyle: 'medium', timeStyle: 'short' });

function syncLine(s) {
  if (s.state === 'off') return 'Sin sincronizar: los datos solo están en este dispositivo.';
  if (s.state === 'error') return `⚠ ${s.error || 'Error al sincronizar'}`;
  if (!s.lastSyncAt) return 'Aún sin sincronizar.';
  return `${s.pending ? 'Hay cambios sin enviar · ' : ''}Última sincronización: ${when(s.lastSyncAt)}`;
}

export async function openStorageSheet(ctx) {
  const hasData = ctx.transactions.length > 0;
  const inner = openSheet(`${sheetHeader('Estado de almacenamiento')}<div class="sheet-body"><p class="muted">Cargando…</p></div>`);
  const info = await usageInfo();
  const st = sync.getStatus();
  const last = lastExportAt();
  const age = backupAgeDays();
  const stale = backupIsStale(hasData);
  const pctUsed = info.quota && info.usage != null ? info.usage / info.quota : null;

  const badToken = st.state === 'error' && /^Token/.test(st.error || '');
  inner.querySelector('.sheet-body').innerHTML = `
    ${badToken ? `<form class="form-grid token-fix" novalidate>
      <p class="storage-alert" role="alert">${esc(st.error)} Tus datos siguen en este dispositivo.</p>
      <label class="field"><span>Token nuevo</span>
        <input class="input" type="password" name="token" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="github_pat_…"></label>
      <button type="submit" class="btn primary">Guardar y sincronizar</button>
      <p class="hint"><a href="https://github.com/settings/personal-access-tokens" target="_blank" rel="noopener">Ver o crear el token en GitHub</a></p>
    </form>` : ''}
    <dl class="kv-list storage-kv">
      <div class="kv"><dt>Datos guardados</dt><dd class="num">${esc(kb(info.dataBytes))}</dd></div>
      <div class="kv"><dt>Espacio usado por la app</dt><dd class="num">${info.usage != null ? `${esc(kb(info.usage))}${pctUsed != null ? ` de ${esc(kb(info.quota))} (${pctUsed < 0.0001 ? '<0,01' : (pctUsed * 100).toLocaleString('es-CO', { maximumFractionDigits: 2 })} %)` : ''}` : 'no disponible'}</dd></div>
      <div class="kv"><dt>localStorage</dt><dd class="num">${info.lsBytes != null ? esc(kb(info.lsBytes)) : 'no disponible'}</dd></div>
      <div class="kv"><dt>Almacenamiento persistente</dt><dd>${info.persisted == null ? 'no disponible' : info.persisted ? 'Sí' : 'No (el navegador podría liberarlo)'}</dd></div>
      <div class="kv"><dt>Último respaldo (.json)</dt><dd>${last ? `${esc(when(last))}${age != null ? ` · hace ${age} d` : ''}` : 'Nunca'}</dd></div>
      <div class="kv"><dt>Sincronización</dt><dd>${esc(badToken ? 'Detenida hasta que pegues un token nuevo' : syncLine(st))}</dd></div>
    </dl>
    ${stale ? `<p class="storage-alert" role="status">${last ? `Han pasado más de ${STALE_DAYS} días desde tu último respaldo.` : 'Aún no has exportado un respaldo.'} Exporta uno para estar tranquilo.</p>` : ''}
    <div class="btn-row">
      <button type="button" class="btn primary grow" data-st-json>Exportar backup (.json)</button>
      <button type="button" class="btn grow" data-st-csv>Exportar a CSV</button>
    </div>
    <div class="import-row">
      <label class="field"><span>Al importar</span>
        <select class="input" name="stImportMode">
          <option value="merge">Combinar</option>
          <option value="replace">Reemplazar todo</option>
        </select></label>
      <label class="btn">Importar backup…
        <input type="file" accept="application/json,.json" class="visually-hidden" data-st-import></label>
    </div>
    <div class="btn-row">
      ${st.state === 'off'
        ? '<a class="btn grow" href="#/ajustes?s=sync" data-close>Configurar sincronización</a>'
        : '<button type="button" class="btn grow" data-st-sync>Sincronizar ahora</button>'}
    </div>`;

  inner.querySelector('[data-st-json]').addEventListener('click', async () => {
    await exportJson();
    toast('Respaldo exportado ✓');
    closeSheet();
  });
  inner.querySelector('[data-st-csv]').addEventListener('click', () => exportCsv(ctx));
  const fileEl = inner.querySelector('[data-st-import]');
  fileEl.addEventListener('change', async () => {
    const file = fileEl.files?.[0];
    const mode = inner.querySelector('select[name="stImportMode"]').value;
    fileEl.value = '';
    if (!file) return;
    try {
      const msg = await importFileSafely(file, mode);
      if (msg) { toast(msg); closeSheet(); }
    } catch (err) { toast(err.message, { duration: 8000 }); }
  });
  inner.querySelector('.token-fix')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const btn = form.querySelector('button');
    const token = form.elements.token.value.trim();
    if (!token) { form.elements.token.focus(); return; }
    btn.disabled = true;
    try {
      const s = await store.getSettings();
      sync.startAutoSync();
      const r = await sync.configure(s.syncRepo, token, s.syncPath);
      toast(`Sincronizado ✓ · ${r.pushed} enviados, ${r.pulled} recibidos`);
      closeSheet();
    } catch (err) {
      toast(err.message, { duration: 8000 });
      btn.disabled = false;
    }
  });
  inner.querySelector('[data-st-sync]')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;   // después del await, e.currentTarget ya es null
    btn.disabled = true;
    try {
      sync.startAutoSync();
      const r = await sync.syncNow();
      toast(`Sincronizado: ${r.pushed} enviados, ${r.pulled} recibidos`);
      closeSheet();
    } catch (err) {
      toast(err.message, { duration: 8000 });
      btn.disabled = false;
    }
  });
}
