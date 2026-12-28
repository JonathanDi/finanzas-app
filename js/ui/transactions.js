// Vista Movimientos: lista agrupada por día con filtros, totales y exportación CSV.

import { TX, WALLETS, walletOf, usdTransferRows, budgetMonthOf, countMonthFor, gmfId } from '../model.js';
import * as store from '../store.js';
import { esc, money, dateLabel, number, pct, daysInMonth, addMonths, monthLabel, MONTHS } from '../format.js';
import { previousMonth, budgetDayOf } from '../analytics.js';
import { viewHead, emptyState, txItem, download, transactionsCsv, toast } from './components.js';

// Filtros que sobreviven a los re-render (la categoría vive en el hash: ?cat=ID).
const filters = { type: 'all', q: '', account: '' };
// Selección para pasar varios a otro mes: null = apagada.
let picked = null;
let pickedMonth = '';
/** Los traslados no cuentan para ningún mes. */
const movable = (t) => t.type !== TX.TRANSFER && !t.usdMove;
const row = (t, ctx, opts) => txItem(t, ctx.catMap.get(t.categoryId), { ...opts, selected: picked && movable(t) ? picked.has(t.id) : null });

/** Cambia el mes al que cuentan (y el de su 4x1000). Devuelve los registros como estaban, para deshacer. */
async function moveToMonth(ids, month, all) {
  const before = [];
  for (const id of ids) {
    for (const t of [all.find((x) => x.id === id), all.find((x) => x.id === gmfId(id))]) {
      if (!t || before.some((b) => b.id === t.id)) continue;
      const countMonth = countMonthFor({ type: t.type, date: t.date, countMonth: month });
      if (countMonth === countMonthFor(t)) continue;
      before.push(t);
      await store.put('transactions', { ...t, countMonth, recurringId: t.id.startsWith('rec:') ? `rec:${t.id.split(':')[1]}:${month}`   // movida, cubre la repetición del mes destino
        : t.recurringId?.endsWith(`:${month}`) ? t.recurringId : null });
    }
  }
  return before;
}

function selectBarHtml(ctx) {
  if (!picked) return '';
  const months = [-1, 0, 1, 2].map((i) => addMonths(ctx.month, i));
  return `<div class="select-bar card">
    <span><strong class="num">${number(picked.size)}</strong> seleccionados</span>
    <label>Pasar a <select class="input select-sm" data-move-to>${months.map((m, i) => `<option value="${m}"${i === 2 ? ' selected' : ''}>${esc(monthLabel(m))}</option>`).join('')}</select></label>
    <button type="button" class="btn primary small" data-move${picked.size ? '' : ' disabled'}>Aplicar</button>
  </div>`;
}

const fold = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

/** Movimientos que cumplen los filtros y `inScope` (qué mes), del más reciente al más antiguo. */
function filtered(ctx, cat, inScope) {
  const q = fold(filters.q.trim());
  const qDigits = filters.q.replace(/\D/g, '');
  return [...ctx.transactions, ...usdTransferRows(ctx.usd)].filter((t) => {
    if (!inScope(t)) return false;
    if (filters.type !== 'all' && t.type !== filters.type) return false;
    if (filters.account && walletOf(t) !== filters.account && t.toAccountId !== filters.account) return false;
    if (cat && t.categoryId !== cat) return false;
    if (!q) return true;
    const name = ctx.catMap.get(t.categoryId)?.name;
    return fold(t.description).includes(q) || fold(name).includes(q) || (qDigits && String(t.amount).includes(qDigits));
  }).sort((a, b) => b.date.localeCompare(a.date) || String(b.createdAt).localeCompare(String(a.createdAt)));
}

const TYPES = [['all', 'Todos'], [TX.EXPENSE, 'Gastos'], [TX.INCOME, 'Ingresos'], [TX.TRANSFER, 'Traslados']];
const SEARCH_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/></svg>';

export function render(el, ctx) {
  if (pickedMonth !== ctx.month) { picked = null; pickedMonth = ctx.month; }
  const cat = ctx.params.get('cat') || '';
  el.innerHTML = `
    ${viewHead('Movimientos')}
    <div class="filters" role="search">
      <label class="search-box">${SEARCH_ICON}
        <input class="input search" type="search" placeholder="Buscar" aria-label="Buscar descripción, categoría o monto"
          data-focus-key="tx-search" value="${esc(filters.q)}" enterkeyhint="search"></label>
      <div class="filter-row">
        <div class="seg seg-sm" role="group" aria-label="Tipo">
          ${TYPES.map(([v, label]) => `<button type="button" data-type-filter="${v}" aria-pressed="${filters.type === v}">${label}</button>`).join('')}
        </div>
        <select class="input select-sm" aria-label="Cuenta" data-filter="account">
          <option value="">Cuentas</option>
          ${WALLETS.map((a) => `<option value="${a.id}" ${a.id === filters.account ? 'selected' : ''}>${a.icon} ${esc(a.name)}</option>`).join('')}
        </select>
        <select class="input select-sm" aria-label="Categoría" data-filter="cat">
          <option value="">Categorías</option>
          ${cat && !ctx.categories.some((c) => c.id === cat) ? `<option value="${esc(cat)}" selected>${esc(ctx.catMap.get(cat)?.name || cat)}</option>` : ''}
          ${ctx.categories.map((c) => `<option value="${esc(c.id)}" ${c.id === cat ? 'selected' : ''}>${esc(c.icon)} ${esc(c.name)}</option>`).join('')}
        </select>
      </div>
    </div>
    <div data-list></div>`;

  const listEl = el.querySelector('[data-list]');
  const catSel = el.querySelector('[data-filter="cat"]');
  // La lista y los totales son de lo que CUENTA para el mes, igual que Inicio y Presupuesto. Lo pagado en el mes que
  // cuenta para otro se muestra aparte, sin sumar: si no, parecería que no se guardó.
  const counts = (t) => budgetMonthOf(t) === ctx.month;
  const elsewhere = (t) => t.date.startsWith(ctx.month) && !counts(t);
  let current = [];
  const paint = () => {
    current = filtered(ctx, catSel.value, counts);
    catSel.classList.toggle('active', Boolean(catSel.value));
    const to = listEl.querySelector('[data-move-to]')?.value;
    listEl.innerHTML = listHtml(current, ctx, catSel.value) + elsewhereHtml(filtered(ctx, catSel.value, elsewhere), ctx) + selectBarHtml(ctx);
    if (to) listEl.querySelector('[data-move-to]')?.querySelector(`[value="${to}"]`)?.setAttribute('selected', '');
  };

  el.querySelector('.search').addEventListener('input', (e) => { filters.q = e.target.value; picked?.clear(); paint(); });
  el.querySelector('.seg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-type-filter]');
    if (!b) return;
    filters.type = b.dataset.typeFilter;
    picked?.clear();
    el.querySelectorAll('[data-type-filter]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    paint();
  });
  const acctSel = el.querySelector('[data-filter="account"]');
  acctSel.addEventListener('change', (e) => { filters.account = e.target.value; picked?.clear(); acctSel.classList.toggle('active', Boolean(filters.account)); paint(); });
  acctSel.classList.toggle('active', Boolean(filters.account));
  catSel.addEventListener('change', (e) => {
    picked?.clear();
    const v = e.target.value;
    history.replaceState(null, '', v ? `#/movimientos?cat=${encodeURIComponent(v)}` : '#/movimientos');
    paint();
  });
  // En selección, la marca se atiende aquí antes de que app.js abra el movimiento.
  listEl.onclick = async (e) => {
    const item = e.target.closest('[data-edit-tx]');
    if (picked && item) {
      e.stopPropagation();   // en selección, tocar marca en vez de abrir
      const id = item.dataset.editTx;
      if (!item.hasAttribute('aria-pressed')) return;
      if (!picked.delete(id)) picked.add(id);
      paint();
      return;
    }
    if (e.target.closest('[data-select]')) { picked = picked ? null : new Set(); paint(); return; }
    if (e.target.closest('[data-move]')) {
      const month = listEl.querySelector('[data-move-to]').value;
      const ids = [...picked];
      picked = null;
      const before = await moveToMonth(ids, month, ctx.transactions);
      toast(`Ahora cuentan para ${monthLabel(month)} ✓`, { actionLabel: 'Deshacer', onAction: async () => { for (const t of before) await store.put('transactions', t); } });
      return;
    }
    if (e.target.closest('[data-clear-filters]')) {
      Object.assign(filters, { type: 'all', q: '', account: '' });
      el.querySelector('.search').value = '';
      el.querySelectorAll('[data-type-filter]').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.typeFilter === 'all')));
      acctSel.value = '';
      acctSel.classList.remove('active');
      catSel.value = '';
      history.replaceState(null, '', '#/movimientos');
      paint();
      return;
    }
    if (!e.target.closest('[data-export]')) return;
    download(`movimientos-${ctx.month}.csv`, transactionsCsv(current, ctx.catMap), 'text/csv');
  };
  paint();
}

/** Gasto del mes hasta el día N vs. el mes anterior hasta el mismo día (como spikeAlerts en alerts.js). */
function vsPrevHtml(ctx) {
  if (ctx.month > ctx.thisMonth) return '';
  const day = ctx.month === ctx.thisMonth ? Number(ctx.today.slice(8, 10)) : daysInMonth(ctx.month);
  const prevMonth = previousMonth(ctx.month);
  const prevCut = Math.min(day, daysInMonth(prevMonth));
  let cur = 0;
  let prev = 0;
  for (const t of ctx.transactions) {
    if (!t || t.deleted || t.type !== TX.EXPENSE) continue;
    const m = budgetMonthOf(t);
    const d = budgetDayOf(t);
    if (m === ctx.month && d <= day) cur += t.amount;
    else if (m === prevMonth && d <= prevCut) prev += t.amount;
  }
  if (cur <= 0 || prev <= 0) return '';
  const r = cur / prev - 1;
  return `<span class="hint" style="display:block">vs. mes anterior al día ${day}: ${r > 0 ? '+' : r < 0 ? '−' : ''}${esc(pct(Math.abs(r)))}</span>`;
}

function elsewhereHtml(txs, ctx) {
  if (!txs.length) return '';
  const name = MONTHS[Number(ctx.month.slice(5, 7)) - 1];
  return `<section class="day-group elsewhere" aria-labelledby="else-title">
    <h2 class="day-head"><span id="else-title">Con fecha de ${esc(name)}, cuentan para otro mes</span></h2>
    <ul class="tx-list card">${txs.map((t) => row(t, ctx, { showDate: true })).join('')}</ul>
    <p class="hint">No suman en los totales de ${esc(name)}. El saldo de tus cuentas sí cambió en su fecha.</p>
  </section>`;
}

function listHtml(txs, ctx, cat = '') {
  const expense = txs.filter((t) => t.type === TX.EXPENSE).reduce((n, t) => n + t.amount, 0);
  const income = txs.filter((t) => t.type === TX.INCOME).reduce((n, t) => n + t.amount, 0);
  const noFilters = filters.type === 'all' && !filters.q.trim() && !filters.account && !cat;
  const totals = `<div class="totals-bar">
      <span><strong class="num">−${esc(money(expense))}</strong>${income ? ` · <strong class="num good">+${esc(money(income))}</strong>` : ''}
        <span class="muted">· ${number(txs.length)} mov.</span>${noFilters ? vsPrevHtml(ctx) : ''}</span>
      <button type="button" class="btn ghost small" data-select aria-pressed="${Boolean(picked)}">${picked ? 'Cancelar' : 'Seleccionar'}</button>
      <button type="button" class="btn ghost small" data-export>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>CSV</button>
    </div>`;
  if (!txs.length) {
    const filteredOut = [...ctx.transactions, ...usdTransferRows(ctx.usd)].some((t) => budgetMonthOf(t) === ctx.month);
    return `<div class="card">${emptyState('🧾', filteredOut ? 'Ningún movimiento coincide con los filtros' : 'Aún no hay movimientos este mes',
      filteredOut ? '<button type="button" class="btn" data-clear-filters>Limpiar filtros</button>' : '<button type="button" class="btn primary" data-action="quick-add">Registrar un gasto</button>')}</div>`;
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
      <h2 class="day-head"><span>${esc(dateLabel(date))}</span><span class="num">${esc(total)}</span></h2>
      <ul class="tx-list card">${items.map((t) => row(t, ctx)).join('')}</ul>
    </section>`;
  });
  return totals + groups.join('');
}
