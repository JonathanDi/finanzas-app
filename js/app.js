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
import * as analysis from './ui/analysis.js';
import * as settings from './ui/settings.js';

const ROUTES = {
  '/': home,
  '/movimientos': transactions,
  '/presupuesto': budget,
  '/deseos': wishlist,
  '/prestamos': loans,
  '/analisis': analysis,
  '/ajustes': settings,
};
const TITLES = {
  '/': 'Inicio', '/movimientos': 'Movimientos', '/presupuesto': 'Presupuesto',
  '/deseos': 'Deseos', '/prestamos': 'Préstamos', '/analisis': 'Análisis', '/ajustes': 'Ajustes',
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
  const [txs, allCats, budgets, wishes, loanList, cfg] = await Promise.all([
    store.getAll('transactions'),
    store.getAll('categories', { includeDeleted: true }),
    store.getAll('budgets'),
    store.getAll('wishlist'),
    store.getAll('loans'),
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
    if (a.dataset.route === path) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  document.getElementById('topbar-month').textContent = monthLabel(state.month);
  document.title = `${TITLES[path]} · Finanzas`;
  if (routeChanged) {
    state.lastPath = path;
    window.scrollTo(0, 0);
  }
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
    m.content = (forced ? forced === 'dark' : isDarkMeta) ? '#0d0d0d' : '#f6f6f3';
  });
}

/* ---------- Estado de sincronización ---------- */

const SYNC_LABEL = { off: 'Local', idle: 'Sincronizado', syncing: 'Sincronizando…', error: 'Error de sync' };

function bindSyncStatus() {
  const btn = document.getElementById('sync-status');
  sync.onStatus((s) => {
    btn.dataset.state = s.state;
    btn.querySelector('.sync-label').textContent = SYNC_LABEL[s.state] || 'Local';
    const last = s.lastSyncAt ? `Última sincronización: ${new Date(s.lastSyncAt).toLocaleString('es-CO')}` : 'Sin sincronizar';
    btn.title = s.state === 'error' ? `${s.error} · ${last}` : last;
  });
  btn.addEventListener('click', async () => {
    if (!(await sync.isConfigured())) { location.hash = '#/ajustes?s=sync'; return; }
    try {
      const r = await sync.syncNow();
      toast(`Sincronizado · ${r.pushed} enviados, ${r.pulled} recibidos`);
    } catch (err) {
      toast(err.message);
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
      if (tx) quickAdd({ tx });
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

  let pending = null;
  store.subscribe((evt) => {
    if (evt.store === 'meta' && QUIET_SETTINGS.has(evt.key)) return;
    clearTimeout(pending);
    pending = setTimeout(async () => { await loadData(); render(); }, 60);
  });

  desktopMq.addEventListener('change', render);
  darkMq.addEventListener('change', render);
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
  navigator.serviceWorker.register('./sw.js').catch((err) => console.warn('[sw] registro falló', err));
}

async function start() {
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
