// Bootstrap: datos, router por hash, tema, estado de sincronización y atajos globales.

import * as store from './store.js';
import * as sync from './sync.js';
import { todayStr, monthKey } from './model.js';
import { addMonths, setPrivacy } from './format.js';
import { destroyCharts } from './ui/charts.js';
import { openQuickAdd } from './ui/quickadd.js';
import { openMailInbox, pendingMail } from './ui/mailinbox.js';
import { toast, monthNav, readLocal, writeLocal, flushPendingSaves } from './ui/components.js';
import { applyRecurring, coveredRecurring } from './recurring.js';
import { openStorageSheet, backupIsStale, lastExportAt } from './ui/storage.js';
import * as home from './ui/home.js';
import * as transactions from './ui/transactions.js';
import * as planning from './ui/planning.js';
import * as wealth from './ui/wealth.js';
import * as analysis from './ui/analysis.js';
import * as settings from './ui/settings.js';
import * as dollars from './ui/usd.js';

// 5 secciones + Ajustes (engranaje de la barra superior).
const ROUTES = {
  '/': home,
  '/movimientos': transactions,
  '/planificacion': planning,
  '/patrimonio': wealth,
  '/analisis': analysis,
  '/ajustes': settings,
};
const TITLES = {
  '/': 'Inicio', '/movimientos': 'Movimientos', '/planificacion': 'Planificación',
  '/patrimonio': 'Patrimonio', '/analisis': 'Análisis', '/ajustes': 'Ajustes',
};
// Rutas anteriores → sección + pestaña. Los enlaces viejos (alertas, favoritos) siguen funcionando.
const LEGACY = {
  '/presupuesto': ['/planificacion', 'presupuesto'],
  '/deseos': ['/planificacion', 'deseos'],
  '/prestamos': ['/patrimonio', 'prestamos'],
  '/dolares': ['/patrimonio', 'dolares'],
  '/mas': ['/', null],
};
// Vistas filtradas por el mes global de la barra superior.
const usesMonth = (path, params) => path === '/' || path === '/movimientos' || path === '/analisis'
  || (path === '/planificacion' && (params.get('t') || 'presupuesto') === 'presupuesto');
// Ajustes que cambian solos (sync) y no deben redibujar la vista.
const QUIET_SETTINGS = new Set(['lastSyncAt', 'lastPushAt', 'seeded']);

const MONTHS_AHEAD = 12;   // hasta dónde se puede planificar (y ver lo pagado por adelantado)

const viewEl = document.getElementById('view');
const desktopMq = matchMedia('(min-width: 1024px)');
const darkMq = matchMedia('(prefers-color-scheme: dark)');

const state = {
  month: monthKey(todayStr()),
  data: null,
  lastPath: null,
};

function parseHash() {
  const raw = location.hash.replace(/^#/, '') || '/';
  const [rawPath, query = ''] = raw.split('?');
  const params = new URLSearchParams(query);
  let path = rawPath;
  let canonical = false;
  if (LEGACY[path]) {
    const [to, tab] = LEGACY[path];
    path = to;
    if (tab) params.set('t', tab);
    canonical = true;
  }
  if (!ROUTES[path]) path = '/';
  return { path, params, canonical };
}

async function loadData() {
  const [txs, allCats, budgets, wishes, loanList, usdMoves, planned, cfg] = await Promise.all([
    store.getAll('transactions'),
    store.getAll('categories', { includeDeleted: true }),
    store.getAll('budgets'),
    store.getAll('wishlist'),
    store.getAll('loans'),
    store.getAll('usd'),
    store.getAll('planned'),
    store.getSettings(),
  ]);
  const categories = allCats.filter((c) => !c.deleted).sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
  state.data = {
    transactions: txs,
    categories,
    catMap: new Map(allCats.map((c) => [c.id, c])),   // incluye borradas para mostrar históricos
    budgets,
    wishlist: wishes,
    loans: loanList,
    usd: usdMoves,
    planned,
    settings: cfg,
  };
  state.data.mailPending = await pendingMail(state.data);
  applyTheme(cfg.theme);
}

// Pagos de Bancolombia por confirmar: al entrar (y cuando un sync trae nuevos) se ofrecen una vez por sesión,
// sin interrumpir otra hoja abierta ni un campo que se esté editando. El aviso de Inicio queda para reabrirlos.
const offeredMail = new Set();
function offerPendingMail() {
  const pending = state.data?.mailPending || [];
  if (!pending.some((t) => !offeredMail.has(t.id))) return;
  if (document.querySelector('dialog[open]') || isEditingView()) return;
  pending.forEach((t) => offeredMail.add(t.id));
  openMailInbox({ data: state.data, drafts: pending });
}
function reviewMail() {
  const drafts = state.data?.mailPending || [];
  if (drafts.length) openMailInbox({ data: state.data, drafts });
}

function quickAdd(opts = {}) {
  openQuickAdd({ ...opts, data: state.data });
}

function context(params) {
  const today = todayStr();
  return {
    ...state.data,
    month: state.month,
    thisMonth: monthKey(today),
    maxMonth: addMonths(monthKey(today), MONTHS_AHEAD),
    today,
    params,
    isDesktop: desktopMq.matches,
    setMonth,
    quickAdd,
    reviewMail,
    refresh: render,
  };
}

/* Conserva foco, cursor y valor del campo activo entre renders (p. ej. al guardar un presupuesto). */
function captureFocus() {
  const el = document.activeElement;
  const key = el && viewEl.contains(el) ? el.dataset.focusKey : null;
  return key ? { key, value: el.value, start: el.selectionStart, end: el.selectionEnd } : null;
}

function restoreFocus(f) {
  if (!f) return;
  const el = viewEl.querySelector(`[data-focus-key="${CSS.escape(f.key)}"]`);
  if (!el) return;
  if (typeof f.value === 'string' && 'value' in el) el.value = f.value;
  el.focus({ preventScroll: true });
  try { if (f.start != null) el.setSelectionRange(f.start, f.end); } catch { /* tipo sin selección */ }
}

function render() {
  if (!state.data) return;
  const { path, params, canonical } = parseHash();
  // Ruta anterior: se reescribe la URL a la nueva sin disparar otro render.
  if (canonical) {
    const q = params.toString();
    history.replaceState(null, '', `#${path}${q ? `?${q}` : ''}`);
  }
  const routeChanged = path !== state.lastPath;
  const focus = routeChanged ? null : captureFocus();
  destroyCharts();
  ROUTES[path].render(viewEl, context(params));
  restoreFocus(focus);

  document.querySelectorAll('a[data-route]').forEach((a) => {
    if (a.dataset.route === path) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  document.body.dataset.route = path;
  const monthEl = document.getElementById('topbar-month');
  monthEl.hidden = !usesMonth(path, params);
  if (!monthEl.hidden) monthEl.innerHTML = monthNav(state.month, context(params).maxMonth);
  updateBackupFlag();
  document.title = `${TITLES[path]} · Tunjo`;
  if (routeChanged) {
    state.lastPath = path;
    window.scrollTo(0, 0);
  }
}

/** ¿Hay un campo de texto de la vista enfocado? */
function isEditingView() {
  const el = document.activeElement;
  return Boolean(el && viewEl.contains(el)
    && el.matches('input:not([type="checkbox"]):not([type="radio"]):not([type="color"]):not([type="file"]), textarea'));
}

function setMonth(month) {
  state.month = month;
  render();
}

/* ---------- Tema ---------- */

function applyTheme(theme) {
  const root = document.documentElement;
  if (theme === 'light' || theme === 'dark') root.dataset.theme = theme;
  else delete root.dataset.theme;
  const forced = root.dataset.theme;
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => {
    const isDarkMeta = m.media.includes('dark');
    m.content = (forced ? forced === 'dark' : isDarkMeta) ? '#0e0e0d' : '#f4f4f1';
  });
}

/* ---------- Movimientos recurrentes ---------- */

/** Registra las repeticiones mensuales que ya tocan y quita las que ya se pagaron a mano (idempotente; ver js/recurring.js). */
async function registerRecurring() {
  try {
    const templates = await store.getSetting('templates', []);
    if (!Array.isArray(templates) || !templates.length) return 0;
    return await applyRecurring({
      templates, today: todayStr(), covered: coveredRecurring(await store.getAll('transactions')),
      getTx: (id) => store.get('transactions', id),
      putTx: (tx) => store.put('transactions', tx, { updatedAt: tx.updatedAt }),
    });
  } catch (err) {
    console.warn('[recurring] no se pudieron registrar', err);
    return 0;
  }
}

/* ---------- Modo privacidad ---------- */

const PRIVACY_KEY = 'finanzas.privacy';

function applyPrivacy(on, { redraw = true } = {}) {
  setPrivacy(on);
  document.body.classList.toggle('privacy', on);
  const btn = document.getElementById('privacy-toggle');
  btn.setAttribute('aria-pressed', String(on));
  btn.setAttribute('aria-label', on ? 'Mostrar montos' : 'Ocultar montos');
  btn.title = `${on ? 'Mostrar' : 'Ocultar'} montos (Shift + P)`;
  btn.querySelector('.eye-open').hidden = on;
  btn.querySelector('.eye-off').hidden = !on;
  if (redraw) render();
}

function togglePrivacy() {
  const on = !document.body.classList.contains('privacy');
  writeLocal(PRIVACY_KEY, on);
  applyPrivacy(on);
}

/* ---------- Aviso de respaldo atrasado ---------- */

function updateBackupFlag() {
  const btn = document.getElementById('sync-status');
  if (!btn || !state.data) return;
  const stale = backupIsStale(state.data.transactions.length > 0);
  btn.dataset.backup = stale ? 'stale' : 'ok';
  const base = btn.dataset.baseTitle || btn.title;
  btn.title = stale ? `${base} · Respaldo pendiente: ${lastExportAt() ? 'más de 15 días' : 'aún no exportas uno'}` : base;
}

/* ---------- Estado de sincronización ---------- */

const hhmm = (iso) => new Date(iso).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit', hour12: false });

/** Texto del botón de sincronización: [texto visible, texto corto (celular)]. */
function syncLabel(s) {
  if (s.state === 'off') return ['Local', 'Local'];
  if (s.state === 'syncing') return ['Sincronizando…', 'Sincronizando…'];
  if (s.state === 'error' && s.offline) return ['Sin conexión', 'Sin red'];
  if (s.state === 'error' && /^Token/.test(s.error || '')) return ['⚠ Token rechazado', '⚠ Token'];
  if (s.state === 'error') return ['⚠ Error', '⚠ Error'];
  if (s.pending || !s.lastSyncAt) return ['Sincronizar', 'Sincronizar'];
  return [`✓ Sincronizado ${hhmm(s.lastSyncAt)}`, `✓ ${hhmm(s.lastSyncAt)}`];
}

function bindSyncStatus() {
  const btn = document.getElementById('sync-status');
  sync.onMailInbox(async () => { await loadData(); offerPendingMail(); });
  sync.onStatus((s) => {
    const [label, short] = syncLabel(s);
    // Sin red no es un error: el listener 'online' reintenta solo (ver sync.js).
    btn.dataset.state = s.state === 'error' && s.offline ? 'offline' : s.state;
    btn.dataset.pending = String(Boolean(s.pending) && s.state !== 'off');
    btn.querySelector('.sync-label').textContent = label;
    btn.querySelector('.sync-label').dataset.short = short;
    btn.setAttribute('aria-busy', String(s.state === 'syncing'));
    const last = s.lastSyncAt ? `Última sincronización: ${new Date(s.lastSyncAt).toLocaleString('es-CO')}` : 'Sin sincronizar';
    const pend = s.pending && s.state !== 'off' ? ' · Hay cambios sin sincronizar' : '';
    btn.dataset.baseTitle = s.state === 'off' ? 'Solo en este dispositivo · Estado de almacenamiento'
      : s.state === 'error' ? `${s.error} · ${last}` : `${last}${pend}`;
    btn.title = btn.dataset.baseTitle;
    updateBackupFlag();
    btn.setAttribute('aria-label', `${label}${pend}`);
  });
  // El botón abre el estado de almacenamiento (uso de espacio, respaldo, exportar/importar, sincronizar).
  btn.addEventListener('click', () => openStorageSheet({ ...state.data }));
  window.addEventListener('finanzas:backup', updateBackupFlag);
}

/* ---------- Eventos globales ---------- */

function bindGlobalEvents() {
  window.addEventListener('hashchange', render);

  document.addEventListener('click', (e) => {
    const add = e.target.closest('[data-action="quick-add"]');
    if (add) { quickAdd(); return; }
    const edit = e.target.closest('[data-edit-tx]');
    if (edit) {
      const tx = state.data.transactions.find((t) => t.id === edit.dataset.editTx);
      // Los ingresos recibidos en dólares se editan en su propia hoja (dólares + valor en pesos).
      if (tx?.usdMoveId) dollars.openLinked(tx.usdMoveId, state.data);
      else if (tx?.usdCents > 0) dollars.openReceipt({ data: state.data, tx });
      else if (tx) quickAdd({ tx });
      else dollars.openLinked(edit.dataset.editTx, state.data);   // traslado con OnTop (vive en el store 'usd')
      return;
    }
    const step = e.target.closest('[data-month-step]');
    if (step && !step.disabled) setMonth(addMonths(state.month, Number(step.dataset.monthStep)));
  });

  document.addEventListener('keydown', (e) => {
    const k = e.key.toLowerCase();
    if (k !== 'n' && k !== 'p') return;
    if (e.ctrlKey || e.metaKey || e.altKey || document.querySelector('dialog[open]')) return;
    if (e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
    if (k === 'n' && !e.shiftKey) { e.preventDefault(); quickAdd(); }
    else if (k === 'p' && e.shiftKey) { e.preventDefault(); togglePrivacy(); }
  });
  document.getElementById('privacy-toggle').addEventListener('click', togglePrivacy);

  // Con un campo de texto de la vista enfocado (p. ej. un presupuesto que se guarda mientras se
  // escribe) no se redibuja: en el celular reemplazar el campo cierra el teclado. Los datos se
  // recargan igual y la vista se redibuja al salir del campo.
  let pending = null;
  let recheck = false;   // cambiaron movimientos o llegó algo del sync: puede que un pago cubra (o descubra) un recurrente
  let renderDeferred = false;
  store.subscribe((evt) => {
    if (evt.store === 'meta' && QUIET_SETTINGS.has(evt.key)) return;
    if (evt.store === 'transactions' || evt.source === 'sync') recheck = true;
    clearTimeout(pending);
    pending = setTimeout(async () => {
      if (recheck) { recheck = false; await registerRecurring(); }
      await loadData();
      if (isEditingView()) { renderDeferred = true; return; }
      render();
    }, 60);
  });
  const flushDeferred = () => {
    if (!renderDeferred || isEditingView()) return;
    renderDeferred = false;
    render();
  };
  // Si se sale del campo tocando un botón, se redibuja después del clic (no antes: se perdería).
  let pointerDown = false;
  document.addEventListener('pointerdown', () => { pointerDown = true; }, true);
  const pointerEnd = () => { pointerDown = false; if (renderDeferred) setTimeout(flushDeferred, 0); };
  document.addEventListener('pointerup', pointerEnd, true);
  document.addEventListener('pointercancel', pointerEnd, true);
  viewEl.addEventListener('focusout', () => {
    if (renderDeferred && !pointerDown) setTimeout(flushDeferred, 0);
  });
  window.addEventListener('hashchange', () => { renderDeferred = false; });

  // Al volver a la app (p. ej. al día siguiente) se registran las repeticiones que ya tocan.
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') registerRecurring(); });

  desktopMq.addEventListener('change', render);
  darkMq.addEventListener('change', render);
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
  // En la primera instalación no hay controlador previo: no hay nada "nuevo" que anunciar.
  const hadController = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.register('./sw.js').then((reg) => {
    // Instalada en el iPhone la app casi nunca se recarga: al volver a ella se busca una versión nueva.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') reg.update().catch(() => {});
    });
  }).catch((err) => console.warn('[sw] registro falló', err));
  let announced = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || announced) return;
    announced = true;
    const show = () => toast('Hay una versión nueva de la app', {
      actionLabel: 'Actualizar',
      duration: Infinity,
      onAction: () => { flushPendingSaves(); location.reload(); },
    });
    // Con una hoja abierta, el aviso se borraría al cerrarla: se muestra cuando se cierre.
    const dlg = [...document.querySelectorAll('dialog[open]')].pop();
    if (dlg) dlg.addEventListener('close', () => setTimeout(show, 0), { once: true });
    else show();
  });
}

async function start() {
  // Un guardado que falla por falta de espacio no puede pasar en silencio: el movimiento se perdería.
  window.addEventListener('unhandledrejection', (e) => {
    if (e.reason?.name !== 'QuotaExceededError') return;
    toast('Sin espacio para guardar. Exporta un respaldo y libera almacenamiento del dispositivo.', { duration: 12000 });
  });
  // Pide almacenamiento persistente para que iOS/Chrome no borren IndexedDB por falta de espacio o
  // inactividad. Si el navegador lo niega o no lo soporta, la app funciona igual.
  try { navigator.storage?.persist?.()?.catch?.(() => {}); } catch { /* sin soporte */ }
  try {
    await store.ensureSeeded();
  } catch (err) {
    console.error('[app] no se pudieron preparar los datos', err);
    toast('No se pudo abrir la base de datos local. ¿Navegación privada?');
  }
  await registerRecurring();
  await loadData();
  applyPrivacy(Boolean(readLocal(PRIVACY_KEY, false)), { redraw: false });
  bindGlobalEvents();
  bindSyncStatus();

  const { params } = parseHash();
  if (params.has('nuevo')) {
    history.replaceState(null, '', '#/');
    quickAdd();
  }
  render();

  offerPendingMail();
  if (await sync.isConfigured()) sync.startAutoSync();
  registerServiceWorker();
}

start();
