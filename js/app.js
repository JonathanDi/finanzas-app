// Bootstrap: datos, router por hash, tema, estado de sincronización y atajos globales.

import * as store from './store.js';
import * as sync from './sync.js';
import { todayStr, monthKey } from './model.js';
import { monthLabel, addMonths } from './format.js';
import { destroyCharts } from './ui/charts.js';
import { openQuickAdd } from './ui/quickadd.js';
import { toast } from './ui/components.js';
import * as home from './ui/home.js';
import * as transactions from './ui/transactions.js';
import * as budget from './ui/budget.js';
import * as wishlist from './ui/wishlist.js';
import * as loans from './ui/loans.js';
import * as dollars from './ui/usd.js';
import * as analysis from './ui/analysis.js';
import * as settings from './ui/settings.js';
import * as more from './ui/more.js';

const ROUTES = {
  '/': home,
  '/movimientos': transactions,
  '/presupuesto': budget,
  '/deseos': wishlist,
  '/prestamos': loans,
  '/dolares': dollars,
  '/analisis': analysis,
  '/ajustes': settings,
  '/mas': more,
};
const TITLES = {
  '/': 'Inicio', '/movimientos': 'Movimientos', '/presupuesto': 'Presupuesto',
  '/deseos': 'Deseos', '/prestamos': 'Préstamos', '/dolares': 'Dólares', '/analisis': 'Análisis', '/ajustes': 'Ajustes',
  '/mas': 'Más',
};
// Ajustes que cambian solos (sync) y no deben redibujar la vista.
const QUIET_SETTINGS = new Set(['lastSyncAt', 'lastPushAt', 'seeded']);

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
  const [path, query = ''] = raw.split('?');
  return { path: ROUTES[path] ? path : '/', params: new URLSearchParams(query) };
}

async function loadData() {
  const [txs, allCats, budgets, wishes, loanList, usdMoves, cfg] = await Promise.all([
    store.getAll('transactions'),
    store.getAll('categories', { includeDeleted: true }),
    store.getAll('budgets'),
    store.getAll('wishlist'),
    store.getAll('loans'),
    store.getAll('usd'),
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
    settings: cfg,
  };
  applyTheme(cfg.theme);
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
    maxMonth: addMonths(monthKey(today), 1),
    today,
    params,
    isDesktop: desktopMq.matches,
    setMonth,
    quickAdd,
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
  const { path, params } = parseHash();
  const routeChanged = path !== state.lastPath;
  const focus = routeChanged ? null : captureFocus();
  destroyCharts();
  ROUTES[path].render(viewEl, context(params));
  restoreFocus(focus);

  document.querySelectorAll('.nav a[data-route]').forEach((a) => {
    // "Más" (celular) agrupa Préstamos, Dólares, Análisis y Ajustes: queda activo en cualquiera de ellas.
    const routes = (a.dataset.routes || a.dataset.route).split(',');
    if (routes.includes(path)) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  document.body.dataset.route = path;
  const monthEl = document.getElementById('topbar-month');
  monthEl.textContent = monthLabel(state.month);
  monthEl.dataset.short = monthLabel(state.month, true);   // celular: deja espacio al botón de sincronizar
  document.title = `${TITLES[path]} · Finanzas`;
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

/* ---------- Estado de sincronización ---------- */

const hhmm = (iso) => new Date(iso).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit', hour12: false });

/** Texto del botón de sincronización: [texto visible, texto corto (celular)]. */
function syncLabel(s) {
  if (s.state === 'off') return ['Local', 'Local'];
  if (s.state === 'syncing') return ['Sincronizando…', 'Sincronizando…'];
  if (s.state === 'error') return ['⚠ Error', '⚠ Error'];
  if (s.pending || !s.lastSyncAt) return ['Sincronizar', 'Sincronizar'];
  return [`✓ Sincronizado ${hhmm(s.lastSyncAt)}`, `✓ ${hhmm(s.lastSyncAt)}`];
}

function bindSyncStatus() {
  const btn = document.getElementById('sync-status');
  let current = sync.getStatus();
  sync.onStatus((s) => {
    current = s;
    const [label, short] = syncLabel(s);
    btn.dataset.state = s.state;
    btn.dataset.pending = String(Boolean(s.pending) && s.state !== 'off');
    btn.querySelector('.sync-label').textContent = label;
    btn.querySelector('.sync-label').dataset.short = short;
    btn.setAttribute('aria-busy', String(s.state === 'syncing'));
    const last = s.lastSyncAt ? `Última sincronización: ${new Date(s.lastSyncAt).toLocaleString('es-CO')}` : 'Sin sincronizar';
    const pend = s.pending && s.state !== 'off' ? ' · Hay cambios sin sincronizar' : '';
    btn.title = s.state === 'off' ? 'Sincronización no configurada: toca para configurarla'
      : s.state === 'error' ? `${s.error} · ${last}` : `${last}${pend}`;
    btn.setAttribute('aria-label', `${label}${pend}`);
  });
  btn.addEventListener('click', async () => {
    if (!(await sync.isConfigured())) { location.hash = '#/ajustes?s=sync'; return; }
    if (current.state === 'error' && current.error) toast(current.error, { duration: 8000 });
    try {
      sync.startAutoSync();
      const r = await sync.syncNow();
      toast(`Sincronizado: ${r.pushed} enviados, ${r.pulled} recibidos`);
    } catch (err) {
      toast(err.message, { duration: 8000 });
    }
  });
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
      return;
    }
    const step = e.target.closest('[data-month-step]');
    if (step && !step.disabled) setMonth(addMonths(state.month, Number(step.dataset.monthStep)));
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'n' && e.key !== 'N') return;
    if (e.ctrlKey || e.metaKey || e.altKey || document.querySelector('dialog[open]')) return;
    if (e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
    e.preventDefault();
    quickAdd();
  });

  // Con un campo de texto de la vista enfocado (p. ej. un presupuesto que se guarda mientras se
  // escribe) no se redibuja: en el celular reemplazar el campo cierra el teclado. Los datos se
  // recargan igual y la vista se redibuja al salir del campo.
  let pending = null;
  let renderDeferred = false;
  store.subscribe((evt) => {
    if (evt.store === 'meta' && QUIET_SETTINGS.has(evt.key)) return;
    clearTimeout(pending);
    pending = setTimeout(async () => {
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

  desktopMq.addEventListener('change', render);
  darkMq.addEventListener('change', render);
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
  navigator.serviceWorker.register('./sw.js').catch((err) => console.warn('[sw] registro falló', err));
}

async function start() {
  // Pide almacenamiento persistente para que iOS/Chrome no borren IndexedDB por falta de espacio o
  // inactividad. Si el navegador lo niega o no lo soporta, la app funciona igual.
  try { navigator.storage?.persist?.()?.catch?.(() => {}); } catch { /* sin soporte */ }
  try {
    await store.ensureSeeded();
  } catch (err) {
    console.error('[app] no se pudieron preparar los datos', err);
    toast('No se pudo abrir la base de datos local. ¿Navegación privada?');
  }
  await loadData();
  bindGlobalEvents();
  bindSyncStatus();

  const { params } = parseHash();
  if (params.has('nuevo')) {
    history.replaceState(null, '', '#/');
    quickAdd();
  }
  render();

  if (await sync.isConfigured()) sync.startAutoSync();
  registerServiceWorker();
}

start();
