// Vista Movimientos: lista agrupada por día con filtros, totales y exportación CSV.

import { TX } from '../model.js';
import { esc, money, dateLabel, number } from '../format.js';
import { monthNav, emptyState, txItem, download, transactionsCsv } from './components.js';

// Filtros que sobreviven a los re-render (la categoría vive en el hash: ?cat=ID).
const filters = { type: 'all', q: '' };

const fold = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

function filtered(ctx, cat) {
  const q = fold(filters.q.trim());
  const qDigits = filters.q.replace(/\D/g, '');
  return ctx.transactions.filter((t) => {
    if (!t.date.startsWith(ctx.month)) return false;
    if (filters.type !== 'all' && t.type !== filters.type) return false;
    if (cat && t.categoryId !== cat) return false;
    if (!q) return true;
    const name = ctx.catMap.get(t.categoryId)?.name;
    return fold(t.description).includes(q) || fold(name).includes(q) || (qDigits && String(t.amount).includes(qDigits));
  }).sort((a, b) => b.date.localeCompare(a.date) || String(b.createdAt).localeCompare(String(a.createdAt)));
}

export function render(el, ctx) {
  const cat = ctx.params.get('cat') || '';
  el.innerHTML = `
    <div class="view-head">
      <h1>Movimientos</h1>
      ${monthNav(ctx.month, ctx.maxMonth)}
    </div>
    <div class="filters" role="search">
      <input class="input search" type="search" placeholder="Buscar descripción, categoría o monto" aria-label="Buscar"
        data-focus-key="tx-search" value="${esc(filters.q)}">
      <select class="input" aria-label="Tipo" data-filter="type">
        <option value="all">Todos</option>
        <option value="${TX.EXPENSE}" ${filters.type === TX.EXPENSE ? 'selected' : ''}>Gastos</option>
        <option value="${TX.INCOME}" ${filters.type === TX.INCOME ? 'selected' : ''}>Ingresos</option>
      </select>
      <select class="input" aria-label="Categoría" data-filter="cat">
        <option value="">Todas las categorías</option>
        ${cat && !ctx.categories.some((c) => c.id === cat) ? `<option value="${esc(cat)}" selected>${esc(ctx.catMap.get(cat)?.name || cat)}</option>` : ''}
        ${ctx.categories.map((c) => `<option value="${esc(c.id)}" ${c.id === cat ? 'selected' : ''}>${esc(c.icon)} ${esc(c.name)}</option>`).join('')}
      </select>
      <button type="button" class="btn" data-export>Exportar CSV</button>
    </div>
    <div class="card"><div data-list></div></div>`;

  const listEl = el.querySelector('[data-list]');
  let current = [];
  const paint = () => {
    current = filtered(ctx, el.querySelector('[data-filter="cat"]').value);
    listEl.innerHTML = listHtml(current, ctx);
  };

  el.querySelector('.search').addEventListener('input', (e) => { filters.q = e.target.value; paint(); });
  el.querySelector('[data-filter="type"]').addEventListener('change', (e) => { filters.type = e.target.value; paint(); });
  el.querySelector('[data-filter="cat"]').addEventListener('change', (e) => {
    const v = e.target.value;
    history.replaceState(null, '', v ? `#/movimientos?cat=${encodeURIComponent(v)}` : '#/movimientos');
    paint();
  });
  el.querySelector('[data-export]').addEventListener('click', () => {
    download(`movimientos-${ctx.month}.csv`, transactionsCsv(current, ctx.catMap), 'text/csv');
  });
  paint();
}

function listHtml(txs, ctx) {
  const expense = txs.filter((t) => t.type === TX.EXPENSE).reduce((n, t) => n + t.amount, 0);
  const income = txs.filter((t) => t.type === TX.INCOME).reduce((n, t) => n + t.amount, 0);
  const totals = `<div class="totals-bar">
      <span>${number(txs.length)} ${txs.length === 1 ? 'movimiento' : 'movimientos'}</span>
      <span>Gastos <strong class="num">${esc(money(expense))}</strong>${income ? ` · Ingresos <strong class="num good">${esc(money(income))}</strong>` : ''}</span>
    </div>`;
  if (!txs.length) {
    const filteredOut = ctx.transactions.some((t) => t.date.startsWith(ctx.month));
    return emptyState('🧾', filteredOut ? 'Ningún movimiento coincide con los filtros' : 'Aún no hay movimientos este mes',
      filteredOut ? '' : '<button type="button" class="btn primary" data-action="quick-add">Registrar un gasto</button>');
  }

  const days = new Map();
  for (const t of txs) {
    if (!days.has(t.date)) days.set(t.date, []);
    days.get(t.date).push(t);
  }
  const groups = [...days].map(([date, items]) => {
    const out = items.filter((t) => t.type === TX.EXPENSE).reduce((n, t) => n + t.amount, 0);
    const inc = items.filter((t) => t.type === TX.INCOME).reduce((n, t) => n + t.amount, 0);
    const total = [out ? `−${money(out)}` : '', inc ? `+${money(inc)}` : ''].filter(Boolean).join(' · ');
    return `<section class="day-group" aria-label="${esc(dateLabel(date))}">
      <div class="day-head"><span>${esc(dateLabel(date))}</span><span class="num">${esc(total)}</span></div>
      <ul class="tx-list">${items.map((t) => txItem(t, ctx.catMap.get(t.categoryId))).join('')}</ul>
    </section>`;
  });
  return totals + groups.join('');
}
