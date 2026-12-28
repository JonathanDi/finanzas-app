// Vista Dólares: saldo de la cuenta en dólares (OnTop), salario recibido, conversiones y otros movimientos.
// El ingreso se cuenta cuando llega el salario (valorado en pesos a la TRM del día); convertir no es
// ingreso, solo cambia de bolsillo (ver model.js).

import * as store from '../store.js';
import {
  TX, USD, USD_INCOME_CATEGORY, USD_FEE_CATEGORY, usdLinkedId, createUsdMove, validateUsdMove, createTransaction, validateTransaction,
  parseUsdCents, todayStr, monthKey, ACCOUNTS, ONTOP, LOAN_CATEGORY, accountOf, accountName,
} from '../model.js';
import { usdAccount, usdPosition } from '../analytics.js';
import { esc, money, moneyShort, number, usd, usdPlain, fxRate, dateLabel, monthLabel } from '../format.js';
import { cachedTrm, getTrm, getTrmOn, effectiveRate } from '../trm.js';
import {
  viewHead, emptyState, openSheet, closeSheet, sheetHeader, toast, confirmDialog,
  moneyInputHtml, bindMoneyInput, parseMoney, catIcon,
} from './components.js';
import { monthFieldsHtml, bindMonthFields, countNote } from './monthfield.js';

const KIND = {
  receive: { icon: '💼', color: '#2b8a3e', sign: '+', title: 'Salario recibido' },
  [USD.IN]: { icon: '⬇️', color: '#2f9e44', sign: '+', title: 'Entrada (no es ingreso)' },
  [USD.OUT]: { icon: '⬆️', color: '#e8590c', sign: '−', title: 'Salida' },
  [USD.CONVERT]: { icon: '🔄', color: '#1971c2', sign: '−', title: 'Convertido a pesos' },
};
const SHOWN = 15;
let showAll = false;
let trmRequested = null;   // día de la última consulta
let dataRef = { categories: [] };   // últimos datos cargados (categorías para el gasto pagado desde OnTop)

/** Abre un movimiento en dólares desde Movimientos: el que originó un gasto/fee o un traslado con OnTop. */
export function openLinked(moveId, data) {
  dataRef = data;
  const acc = usdAccount({ moves: data.usd, transactions: data.transactions });
  const item = data.usd.find((m) => m.id === moveId && !m.deleted);
  if (!item) { toast('Ese movimiento en dólares ya no existe'); return; }
  if (item.kind === USD.CONVERT) convertSheet({ item, balanceCents: acc.balanceCents });
  else moveSheet({ item, balanceCents: acc.balanceCents });
}

/**
 * Guarda el movimiento y deja sincronizados sus gastos en pesos: el fee de OnTop y, en una salida,
 * el gasto pagado directo desde OnTop. Sin fee/gasto, borra el gasto ligado si existía.
 * `loanId`: préstamo que abona ese gasto; `countMonth`: mes al que cuentan gasto y fee; `recurringId`: recurrente que paga
 * el gasto. Lo que no se pase se conserva como estaba.
 */
export async function saveMove(rec, { loanId, countMonth, recurringId } = {}) {
  await store.put('usd', rec);
  const wants = {
    expense: rec.kind === USD.OUT && rec.expenseCategoryId && rec.cop > 0
      ? { amount: rec.cop, categoryId: rec.expenseCategoryId, description: rec.description || 'Pago desde OnTop',
        ...(!Object.values(LOAN_CATEGORY).includes(rec.expenseCategoryId) ? { loanId: null } : loanId !== undefined ? { loanId } : {}) } : null,
    fee: rec.kind !== USD.IN && rec.feeCop > 0
      ? { amount: rec.feeCop, categoryId: USD_FEE_CATEGORY, description: rec.description ? `Fee OnTop · ${rec.description}` : 'Fee OnTop' } : null,
  };
  for (const role of ['expense', 'fee']) {
    const id = usdLinkedId(rec.id, role);
    const cur = await store.get('transactions', id);
    if (wants[role]) {
      const counts = { ...(countMonth !== undefined ? { countMonth } : {}), ...(role === 'expense' && recurringId !== undefined ? { recurringId } : {}) };
      await store.put('transactions', createTransaction({ ...cur, ...wants[role], ...counts, id, type: TX.EXPENSE, date: rec.date, usdMoveId: rec.id, deleted: false }));
    } else if (cur && !cur.deleted) await store.remove('transactions', id);
  }
}

/** Mes, recurrente y préstamo guardados en los gastos ligados a un movimiento (para editarlo y para deshacer). */
function linkedInfo(moveId) {
  const find = (role) => (dataRef.transactions || []).find((t) => t.id === usdLinkedId(moveId, role) && !t.deleted);
  const expense = find('expense');
  return { countMonth: (expense || find('fee'))?.countMonth || null, recurringId: expense?.recurringId || null, loanId: expense?.loanId || null };
}

export async function removeMove(m) {
  await store.remove('usd', m.id);
  for (const role of ['expense', 'fee']) await store.remove('transactions', usdLinkedId(m.id, role));
}

export function render(el, ctx) {
  dataRef = ctx;
  const acc = usdAccount({ moves: ctx.usd, transactions: ctx.transactions, month: ctx.thisMonth });
  const trm = cachedTrm();
  // Una consulta por sesión; al llegar una TRM distinta se redibuja (solo si seguimos en esta vista).
  if (trmRequested !== ctx.today) {
    trmRequested = ctx.today;
    getTrm(ctx.today).then((t) => {
      if (!t || t.fetchedOn !== ctx.today) { trmRequested = null; return; }   // solo una TRM fresca redibuja
      if (t.value !== trm?.value && document.body.dataset.route === '/patrimonio') ctx.refresh();
    });
  }

  const rows = showAll ? acc.rows : acc.rows.slice(0, SHOWN);
  el.innerHTML = `<div class="usd-view">
    ${viewHead('Dólares')}
    ${acc.rows.length ? `${tiles(acc, effectiveRate(ctx.settings), ctx)}
      ${positionBlock(ctx)}
      ${actions()}
      <section class="card" aria-labelledby="usd-moves-title">
        <div class="card-head"><h2 id="usd-moves-title">Movimientos en OnTop</h2></div>
        <ul class="tx-list">${rows.map((r) => rowHtml(r, ctx)).join('')}</ul>
        ${acc.rows.length > SHOWN ? `<button type="button" class="btn ghost small more-btn" data-all>${showAll ? 'Ver menos' : `Ver todos (${acc.rows.length})`}</button>` : ''}
      </section>
      <p class="hint page-hint">El salario cuenta como ingreso el día que llega a OnTop, en pesos a la TRM de ese día. Convertirlo a pesos no suma otro ingreso: solo cambia de bolsillo.</p>`
    : `<div class="card">${emptyState('💵', 'Lleva aquí la cuenta de los dólares que tienes en OnTop. Registra el salario cuando te llegue, o tu saldo actual como entrada.',
      `<div class="btn-row center">
        <button type="button" class="btn primary" data-act="receive">Registrar salario recibido</button>
        <button type="button" class="btn" data-act="in">Registrar saldo actual</button>
      </div>`)}</div>`}
  </div>`;

  const view = el.querySelector('.usd-view');
  view.querySelector('[data-rate-form]')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const rate = parseUsdCents(e.currentTarget.elements.rate.value) / 100;
    if (!(rate > 0)) { toast('Escribe una tasa mayor que 0, por ejemplo 3.950,00'); return; }
    store.setSetting('usdRate', rate).then(() => toast('Tasa actualizada ✓'));
  });
  view.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act], [data-row], [data-all], [data-rate-trm]');
    if (!b) return;
    if (b.dataset.rateTrm !== undefined) { store.setSetting('usdRate', 0); return; }
    if (b.dataset.all !== undefined) { showAll = !showAll; ctx.refresh(); return; }
    const balanceCents = acc.balanceCents;
    if (b.dataset.act === 'receive') { openReceipt({ data: ctx }); return; }
    if (b.dataset.act === 'convert') { ctx.quickAdd({ prefill: { type: TX.TRANSFER, accountId: ONTOP.id, toAccountId: 'bank' } }); return; }
    if (b.dataset.act) { moveSheet({ kind: b.dataset.act, balanceCents }); return; }
    const row = acc.rows.find((r) => r.id === b.dataset.row);
    if (!row) return;
    if (row.kind === 'receive') openReceipt({ data: ctx, tx: ctx.transactions.find((t) => t.id === row.id) });
    else if (row.kind === USD.CONVERT) convertSheet({ item: ctx.usd.find((m) => m.id === row.id), balanceCents });
    else moveSheet({ item: ctx.usd.find((m) => m.id === row.id), balanceCents });
  });
}

function tiles(acc, trm, ctx) {
  const tile = (label, value, sub, cls = '') => `<div class="kpi ${cls}"><div class="label">${esc(label)}</div>
    <div class="value">${esc(value)}</div><div class="sub">${sub}</div></div>`;
  const valued = trm && acc.balanceCents > 0
    ? `≈ <strong>${esc(money(acc.balanceCents / 100 * trm.value))}</strong> a la ${trm.manual ? 'tasa que escribiste' : 'TRM vigente'} (${esc(fxRate(trm.value))})`
    : acc.balanceCents < 0 ? '<span class="bad">Saldo negativo: falta registrar alguna entrada</span>'
      : trm ? `TRM vigente: ${esc(fxRate(trm.value))}` : 'TRM no disponible sin conexión';
  const m = acc.month;
  const mes = monthLabel(ctx.thisMonth).split(' ')[0];
  return `<section class="kpis loans-kpis" aria-label="Resumen de la cuenta en dólares">
    ${tile('Saldo en OnTop', usd(acc.balanceCents), valued, 'wide')}
    ${tile(`Recibido en ${mes}`, usd(m.receivedCents), m.receivedCents ? `Contado como ingreso: ${esc(moneyShort(m.receivedCop))}` : 'Sin salario este mes')}
    ${tile('Convertido', usd(m.convertedCents), m.convertedCents
    ? `${esc(moneyShort(m.convertedCop))} a ${esc(fxRate(m.avgConvertRate))}`
    : acc.avgConvertRate ? `Tasa promedio ${esc(fxRate(acc.avgConvertRate))}` : 'Sin conversiones este mes')}
    ${tile('Fees de OnTop', usd(m.feeCents), m.feeCop ? `${esc(moneyShort(m.feeCop))} · cuentan como gasto del mes` : 'Sin fees este mes')}
    ${tile('Pagado desde OnTop', moneyShort(m.paidCop), m.paidCop ? 'Gastos del mes pagados en dólares' : 'Sin gastos pagados desde OnTop este mes')}
  </section>`;
}

/**
 * Costo promedio ponderado de los dólares en cartera y ganancia/pérdida no realizada a la tasa actual
 * (la que escribas aquí o, si no, la TRM). Solo cuentan los dólares con costo conocido: salarios (pesos a la
 * TRM del día) y entradas donde escribiste los pesos pagados.
 */
function positionBlock(ctx) {
  const eff = effectiveRate(ctx.settings);
  const p = usdPosition({ moves: ctx.usd, transactions: ctx.transactions, rate: eff?.value });
  const tone = p.pnl == null ? '' : p.pnl >= 0 ? 'good' : 'bad';
  const sign = (n) => (n >= 0 ? '+' : '−');
  const pnlText = p.pnl == null ? '—' : `${sign(p.pnl)}${money(Math.abs(p.pnl))}`;
  const pnlSub = p.pnl == null ? (p.avgCost == null ? 'Registra el costo de tus dólares para calcularla' : 'Escribe la tasa actual')
    : `${sign(p.pnlPct)}${(Math.abs(p.pnlPct) * 100).toFixed(1).replace('.', ',')} % sobre el costo`;
  return `<section class="kpis loans-kpis" aria-label="Costo promedio y ganancia no realizada">
    <div class="kpi"><div class="label">Costo promedio</div>
      <div class="value">${p.avgCost ? esc(fxRate(p.avgCost)) : '—'}</div>
      <div class="sub">${p.avgCost ? `${esc(money(p.investedCop))} en ${esc(usd(p.boughtCents))} (con costo conocido)` : 'Sin entradas con pesos pagados'}</div></div>
    <div class="kpi"><div class="label">Ganancia / pérdida no realizada</div>
      <div class="value ${tone}">${esc(pnlText)}</div>
      <div class="sub ${tone}">${esc(pnlSub)}</div></div>
    <form class="kpi wide" data-rate-form>
      <label class="label" for="usd-rate">Tasa de cambio actual (COP por USD)</label>
      <div class="rate-row">
        <input id="usd-rate" class="input money-input" name="rate" type="text" inputmode="decimal" autocomplete="off"
          value="${esc(eff ? usdPlain(Math.round(eff.value * 100)) : '')}" placeholder="3.950,00" aria-describedby="usd-rate-hint">
        <button type="submit" class="btn primary small">Guardar</button>
        ${eff?.manual ? '<button type="button" class="btn small" data-rate-trm>Usar TRM</button>' : ''}
      </div>
      <small class="hint" id="usd-rate-hint">${eff ? (eff.manual ? 'Tasa escrita por ti.' : `TRM vigente${eff.date ? ` (${esc(eff.date)})` : ''}.`) : 'Sin TRM disponible: escríbela a mano.'}</small>
    </form>
  </section>`;
}

function actions() {
  return `<div class="btn-row usd-actions">
    <button type="button" class="btn primary" data-act="receive">Recibí salario</button>
    <button type="button" class="btn" data-act="convert">Convertir a pesos</button>
    <button type="button" class="btn" data-act="out">− Salida</button>
    <button type="button" class="btn" data-act="in">+ Entrada</button>
  </div>`;
}

function rowHtml(r, ctx) {
  const k = KIND[r.kind];
  let detail = r.kind === 'receive' ? `${money(r.cop)} a ${fxRate(r.rate)}`
    : r.kind === USD.CONVERT ? `${money(r.cop)} a ${fxRate(r.rate)} · a ${accountName(accountOf(ctx.usd.find((m) => m.id === r.id)))}`
      : r.kind === USD.OUT && r.cop ? `${money(r.cop)} a ${fxRate(r.appliedRate)}${r.categoryId ? ` · ${ctx.catMap.get(r.categoryId)?.name || 'gasto'}` : ''}` : k.title;
  if (r.feeCents) detail += ` · fee ${usd(r.feeCents)} (${money(r.feeCop)})`;
  const meta = [dateLabel(r.date), detail, `saldo ${usd(r.balanceAfter)}`].join(' · ');
  const desc = r.description || (r.kind === 'receive' ? ctx.catMap.get(r.categoryId)?.name || k.title : k.title);
  return `<li><button type="button" class="tx-item" data-row="${esc(r.id)}">
    ${catIcon({ icon: k.icon, color: k.color })}
    <span class="tx-desc">${esc(desc)}</span>
    <span class="tx-amt ${r.kind === 'receive' || r.kind === USD.IN ? 'income' : ''}">${k.sign}${esc(usd(r.cents))}</span>
    <span class="tx-meta">${esc(meta)}</span>
  </button></li>`;
}

function usdInputHtml(name, cents, label) {
  return `<input class="input money-input" name="${esc(name)}" type="text" inputmode="decimal" autocomplete="off"
    aria-label="${esc(label)}" value="${esc(usdPlain(cents))}" placeholder="0,00">`;
}

/** Campos del fee de OnTop: dólares + su equivalente en pesos (se calcula con la tasa dada hasta que se edita a mano). */
export function feeFieldsHtml(m) {
  return `<div class="form-grid cols-2" style="align-items:start">
    <label class="field"><span>Fee de OnTop (US$)</span>${usdInputHtml('feeCents', m.feeCents, 'Fee de OnTop en dólares')}
      <small class="hint">Opcional. OnTop lo descuenta del monto que envías.</small></label>
    <label class="field"><span>Fee en pesos</span>${moneyInputHtml({ name: 'feeCop', value: m.feeCop, label: 'Fee en pesos' })}
      <small class="hint" data-fee-hint>Cuenta como gasto del mes.</small></label>
  </div>`;
}

/** Enlaza fee USD → fee COP. rateFn() da la tasa vigente (COP por USD) o null. Devuelve el repintado. */
export function bindFee(form, root, rateFn) {
  bindMoneyInput(form.elements.feeCop);
  let auto = !parseMoney(form.elements.feeCop.value);
  const paint = () => {
    const cents = parseUsdCents(form.elements.feeCents.value);
    const r = rateFn();
    if (auto) form.elements.feeCop.value = cents && r ? number(Math.round(cents / 100 * r)) : '';
    root.querySelector('[data-fee-hint]').textContent = r ? `A ${fxRate(r)} · cuenta como gasto del mes.` : 'Escribe el valor en pesos. Cuenta como gasto del mes.';
  };
  form.elements.feeCents.addEventListener('input', paint);
  form.elements.feeCop.addEventListener('input', () => { auto = !parseMoney(form.elements.feeCop.value); });
  return paint;
}

/** TRM de la fecha del formulario (se consulta al abrir y al cambiar la fecha). `.value` = COP por USD o null. */
export function trackTrm(form, onChange) {
  const t = { value: form.elements.date.value === todayStr() ? cachedTrm()?.value || null : null };
  let seq = 0;
  const go = async () => {
    const mine = ++seq;
    const date = form.elements.date.value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    const r = await getTrmOn(date);
    if (mine !== seq) return;
    t.value = r?.value || null;
    onChange();
  };
  form.elements.date.addEventListener('change', go);
  go();
  return t;
}

/** Líneas de tasas: TRM del día del movimiento y tasa de cambio aplicada (pesos / dólares netos de fee). */
export function rateLines({ trm, cents, fee, cop }) {
  const net = Math.max(cents - fee, 0);
  const applied = net && cop ? cop / (net / 100) : null;
  const gap = applied && trm ? ` <span class="small muted">(${applied >= trm ? '+' : ''}${((applied - trm) / trm * 100).toFixed(1).replace('.', ',')} % vs. TRM)</span>` : '';
  return {
    est: trm && net ? `${fee ? 'Neto de fee ' : ''}US$ ${usdPlain(net)}: a la TRM del día serían ${money(net / 100 * trm)}` : '',
    html: [
      trm ? `TRM del día: <strong>${esc(fxRate(trm))}</strong>` : 'TRM de esa fecha no disponible (sin conexión).',
      applied ? `Tasa de cambio aplicada: <strong>${esc(fxRate(applied))}</strong>${gap}` : '',
    ].filter(Boolean).join('<br>'),
  };
}

/** Aviso si tras guardar el saldo en dólares queda negativo (falta registrar alguna entrada). */
export function balanceNote(after) {
  return after < 0 ? ` Ojo: el saldo en dólares queda en ${usd(after)}.` : '';
}

/* ---------- Salario recibido (ingreso en pesos a la TRM del día) ---------- */

/**
 * Hoja de salario recibido en dólares (crear o editar). También se abre al tocar ese ingreso en Movimientos.
 * @param {object} opts
 * @param {object} opts.data  datos cargados por app.js (categories, usd, transactions…)
 * @param {object} [opts.tx]  ingreso con usdCents a editar
 */
export function openReceipt({ data, tx = null }) {
  const editing = !!tx;
  const t = tx || createTransaction({ type: TX.INCOME, categoryId: USD_INCOME_CATEGORY, description: 'Salario OnTop' });
  const incomeCats = data.categories.filter((c) => c.type === TX.INCOME);
  let copAuto = !editing;          // el valor en pesos se calcula solo hasta que se escribe a mano
  let rate = null;                  // TRM de la fecha elegida
  let seq = 0;

  const root = openSheet(`
    ${sheetHeader(editing ? 'Editar salario recibido' : 'Salario recibido en dólares')}
    <form class="form-grid" novalidate>
      <div class="form-grid cols-2" style="align-items:start">
        <label class="field"><span>Dólares recibidos (US$)</span>${usdInputHtml('usd', t.usdCents, 'Dólares recibidos')}</label>
        <label class="field"><span>Fecha</span><input class="input" type="date" name="date" value="${esc(t.date || todayStr())}"></label>
      </div>
      <label class="field"><span>Valor en pesos (ingreso del mes)</span>${moneyInputHtml({ name: 'cop', value: t.amount, label: 'Valor en pesos' })}
        <small class="hint" data-rate>Se calcula con la TRM de esa fecha; puedes corregirlo.</small></label>
      <div class="form-grid cols-2">
        <label class="field"><span>Registrar el ingreso en</span>
          <select class="input" name="categoryId">${incomeCats.map((c) => `<option value="${esc(c.id)}" ${c.id === t.categoryId ? 'selected' : ''}>${esc(c.icon)} ${esc(c.name)}</option>`).join('')}</select></label>
        <label class="field"><span>Descripción</span><input class="input" name="description" autocomplete="off" value="${esc(t.description)}"></label>
      </div>
      ${monthFieldsHtml()}
      <p class="hint">Cuenta como ingreso de ese mes, en pesos. Después, al convertir los dólares a pesos, no se suma otra vez.</p>
      <p class="errors" role="alert"></p>
      <div class="btn-row end sheet-actions">
        ${editing ? '<button type="button" class="btn ghost danger" data-delete>Eliminar</button>' : ''}
        <button type="submit" class="btn primary grow">Guardar</button>
      </div>
    </form>`);

  const form = root.querySelector('form');
  const copEl = form.elements.cop;
  const rateEl = root.querySelector('[data-rate]');
  bindMoneyInput(copEl);

  const monthFields = bindMonthFields(root, {
    data, countMonth: t.countMonth || null, recurringId: t.recurringId || null, selfId: tx?.id || null,
    current: () => ({ type: TX.INCOME, date: form.elements.date.value, categoryId: form.elements.categoryId.value, description: form.elements.description.value, amount: parseMoney(copEl.value) }),
  });
  monthFields.paint();
  for (const name of ['date', 'categoryId', 'description']) form.elements[name].addEventListener('change', () => monthFields.paint());

  async function refreshRate() {
    const mine = ++seq;
    const date = form.elements.date.value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    const trm = await getTrmOn(date);
    if (mine !== seq) return;
    rate = trm?.value || null;
    paint();
  }
  function paint() {
    const cents = parseUsdCents(form.elements.usd.value);
    if (copAuto && rate && cents) copEl.value = number(Math.round(cents / 100 * rate));
    else if (copAuto && !cents) copEl.value = '';
    const cop = parseMoney(copEl.value);
    const eff = cents && cop ? cop / (cents / 100) : null;
    rateEl.textContent = rate
      ? `TRM de esa fecha: ${fxRate(rate)}${eff ? ` · tasa usada: ${fxRate(eff)}` : ''}`
      : 'No se pudo consultar la TRM (sin conexión): escribe el valor en pesos.';
  }
  form.elements.usd.addEventListener('input', paint);
  copEl.addEventListener('input', () => { copAuto = false; paint(); });
  form.elements.date.addEventListener('change', refreshRate);
  refreshRate();

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    const rec = createTransaction({
      ...t,
      type: TX.INCOME,
      usdCents: parseUsdCents(f.get('usd')),
      amount: parseMoney(f.get('cop')),
      categoryId: f.get('categoryId') || USD_INCOME_CATEGORY,
      date: f.get('date') || todayStr(),
      description: String(f.get('description') || ''),
      loanId: null,
      ...monthFields.values(),
    });
    const errors = validateTransaction(rec);
    if (!rec.usdCents) errors.unshift('Escribe cuántos dólares recibiste.');
    if (errors.length) { root.querySelector('.errors').textContent = errors.join(' '); return; }
    await store.put('transactions', rec);
    closeSheet();
    const where = rec.countMonth ? countNote(rec.countMonth) : monthKey(rec.date) === monthKey(todayStr()) ? '' : ` en ${monthLabel(monthKey(rec.date))}`;
    toast(`Salario guardado${where} ✓`, { actionLabel: 'Deshacer', onAction: () => (editing ? store.put('transactions', tx) : store.remove('transactions', rec.id)) });
  });
  root.querySelector('[data-delete]')?.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: '¿Eliminar este salario?',
      message: 'Se borra el ingreso en pesos y los dólares salen del saldo de OnTop.',
      ok: 'Eliminar', danger: true,
    });
    if (!ok) return;
    await store.remove('transactions', t.id);
    closeSheet();
    toast('Salario eliminado', { actionLabel: 'Deshacer', onAction: () => store.put('transactions', { ...t, deleted: false }) });
  });
  form.elements.usd.focus();
}

/** Cuenta en pesos del otro lado del movimiento (a la que llegaron los pesos o de la que salieron). */
function accountSelectHtml(m, label) {
  return `<label class="field" data-account><span data-account-label>${esc(label)}</span>
    <select class="input" name="accountId">${ACCOUNTS.map((a) => `<option value="${a.id}" ${a.id === accountOf(m) ? 'selected' : ''}>${a.icon} ${esc(a.name)}</option>`).join('')}</select></label>`;
}

/* ---------- Traslado de OnTop a pesos (no es ingreso): solo editar; se crea en "Nuevo movimiento" ---------- */

function convertSheet({ item: m, balanceCents = 0 }) {
  const before = linkedInfo(m.id);
  const root = openSheet(`
    ${sheetHeader('Editar traslado desde OnTop')}
    <form class="form-grid" novalidate>
      <div class="form-grid cols-2" style="align-items:start">
        <label class="field"><span>Dólares enviados (US$, con fee)</span>${usdInputHtml('cents', m.cents, 'Dólares convertidos')}
          <small class="hint">Disponible: ${esc(usd(balanceCents + m.cents))}</small></label>
        <label class="field"><span>Pesos que llegaron</span>${moneyInputHtml({ name: 'cop', value: m.cop, label: 'Pesos que llegaron' })}
          <small class="hint" data-est></small></label>
      </div>
      <p class="plan-line" data-rate></p>
      ${accountSelectHtml(m, 'Cuenta donde llegaron')}
      ${feeFieldsHtml(m)}
      <div class="form-grid cols-2">
        <label class="field"><span>Descripción</span><input class="input" name="description" autocomplete="off" value="${esc(m.description)}"></label>
        <label class="field"><span>Fecha</span><input class="input" type="date" name="date" value="${esc(m.date || todayStr())}"></label>
      </div>
      ${monthFieldsHtml('La comisión cuenta para')}
      <p class="hint">No se suma como ingreso: el salario ya se contó cuando llegó. El monto es lo que enviaste; OnTop descuenta el fee de ahí y cambia el resto, así que los pesos que llegaron ya vienen con el fee descontado. El fee cuenta como gasto del mes.</p>
      <p class="errors" role="alert"></p>
      <div class="btn-row end sheet-actions">
        <button type="button" class="btn ghost danger" data-delete>Eliminar</button>
        <button type="submit" class="btn primary grow">Guardar</button>
      </div>
    </form>`);

  const form = root.querySelector('form');
  bindMoneyInput(form.elements.cop);
  const monthFields = bindMonthFields(root, {
    data: dataRef, countMonth: before.countMonth, selfId: m.id,
    current: () => ({ type: TX.EXPENSE, date: form.elements.date.value, visible: parseUsdCents(form.elements.feeCents.value) > 0 }),
  });
  form.elements.date.addEventListener('change', () => monthFields.paint());
  const trm = trackTrm(form, () => paint());
  const feePaint = bindFee(form, root, () => {
    const cents = parseUsdCents(form.elements.cents.value);
    const fee = parseUsdCents(form.elements.feeCents.value);
    const cop = parseMoney(form.elements.cop.value);
    return cents > fee && cop ? cop / ((cents - fee) / 100) : trm.value;   // tasa de cambio aplicada sobre lo neto
  });
  const paint = () => {
    feePaint();
    monthFields.paint();
    const lines = rateLines({ trm: trm.value, cents: parseUsdCents(form.elements.cents.value), fee: parseUsdCents(form.elements.feeCents.value), cop: parseMoney(form.elements.cop.value) });
    root.querySelector('[data-est]').textContent = lines.est;
    root.querySelector('[data-rate]').innerHTML = lines.html;
  };
  form.elements.cents.addEventListener('input', paint);
  form.elements.cop.addEventListener('input', paint);
  form.elements.feeCents.addEventListener('input', paint);
  paint();

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    const rec = createUsdMove({ ...m, kind: USD.CONVERT, accountId: f.get('accountId'), cents: parseUsdCents(f.get('cents')), cop: parseMoney(f.get('cop')), feeCents: parseUsdCents(f.get('feeCents')), feeCop: parseMoney(f.get('feeCop')), description: f.get('description'), date: f.get('date') });
    const errors = validateUsdMove(rec);
    if (errors.length) { root.querySelector('.errors').textContent = errors.join(' '); return; }
    await saveMove(rec, monthFields.values());
    closeSheet();
    toast(`Traslado actualizado ✓${balanceNote(balanceCents + m.cents - rec.cents)}`, { actionLabel: 'Deshacer', onAction: () => saveMove(m, before) });
  });
  root.querySelector('[data-delete]')?.addEventListener('click', async () => {
    const ok = await confirmDialog({ title: '¿Eliminar este traslado?', message: 'Los dólares vuelven al saldo de OnTop.', ok: 'Eliminar', danger: true });
    if (!ok) return;
    await removeMove(m);
    closeSheet();
    toast('Traslado eliminado', { actionLabel: 'Deshacer', onAction: () => saveMove({ ...m, deleted: false }) });
  });
  form.elements.cents.focus();
}

/* ---------- Entradas y salidas que no son ingreso ---------- */

function moveSheet({ item = null, kind = USD.IN, balanceCents = 0 }) {
  const m = item || createUsdMove({ kind });
  const before = linkedInfo(m.id);
  let k = m.kind;
  const expenseCats = (dataRef.categories || []).filter((c) => c.type === TX.EXPENSE && !c.deleted && c.id !== USD_FEE_CATEGORY);
  const hint = (kind) => (kind === USD.IN
    ? 'Una entrada sube el saldo en dólares pero NO cuenta como ingreso (por ejemplo, el saldo que ya tenías). Para el salario usa “Recibí salario”.'
    : 'Una salida baja el saldo en dólares por el monto completo; OnTop descuenta el fee de ahí. Si es un gasto que pagaste directo desde OnTop, márcalo: entra al Balance del mes en pesos. El fee de OnTop también cuenta como gasto.');
  const placeholder = (kind) => (kind === USD.IN ? 'ej. Saldo inicial' : 'ej. Comisión OnTop, retiro, compra con tarjeta');
  const root = openSheet(`
    ${sheetHeader(item ? 'Editar movimiento en dólares' : 'Movimiento en dólares')}
    <form class="form-grid" novalidate>
      <div class="seg" role="group" aria-label="Tipo">
        <button type="button" data-kind="${USD.IN}" aria-pressed="${k === USD.IN}">Entrada</button>
        <button type="button" data-kind="${USD.OUT}" aria-pressed="${k === USD.OUT}">Salida</button>
      </div>
      <label class="field"><span>Monto (US$)</span>${usdInputHtml('cents', m.cents, 'Monto en dólares')}<small class="hint" data-avail></small></label>
      <label class="field" data-in-only><span>Pesos que pagaste (si los compraste)</span>${moneyInputHtml({ name: 'buyCop', value: m.kind === USD.IN ? m.cop : 0, label: 'Pesos pagados por la compra de dólares' })}
        <small class="hint">Opcional. Con esto se calcula tu costo promedio. Se descuenta de tus COP disponibles.</small></label>
      <div class="form-grid" data-out-only>
        <label class="field"><span>Pesos que llegaron o se pagaron (neto de fee)</span>${moneyInputHtml({ name: 'cop', value: m.cop, label: 'Pesos que llegaron o se pagaron' })}
          <small class="hint" data-cop-hint></small></label>
        <p class="plan-line" data-rate></p>
        ${feeFieldsHtml(m)}
        <label class="check"><input type="checkbox" name="isExpense" ${m.expenseCategoryId ? 'checked' : ''}> Es un gasto que pagué desde OnTop (cuenta en el Balance del mes)</label>
        <div data-expense ${m.expenseCategoryId ? '' : 'hidden'}>
          <label class="field"><span>Categoría del gasto</span>
            <select class="input" name="expenseCategoryId">${expenseCats.map((c) => `<option value="${esc(c.id)}" ${c.id === m.expenseCategoryId ? 'selected' : ''}>${esc(c.icon)} ${esc(c.name)}</option>`).join('')}</select></label>
        </div>
      </div>
      ${accountSelectHtml(m, 'Cuenta en pesos')}
      <label class="field"><span>Descripción</span>
        <input class="input" name="description" autocomplete="off" value="${esc(m.description)}" placeholder="${esc(placeholder(k))}"></label>
      <label class="field"><span>Fecha</span><input class="input" type="date" name="date" value="${esc(m.date || todayStr())}"></label>
      ${monthFieldsHtml()}
      <p class="hint" data-hint>${esc(hint(k))}</p>
      <p class="errors" role="alert"></p>
      <div class="btn-row end sheet-actions">
        ${item ? '<button type="button" class="btn ghost danger" data-delete>Eliminar</button>' : ''}
        <button type="submit" class="btn primary grow">Guardar</button>
      </div>
    </form>`);

  const form = root.querySelector('form');
  const outOnly = root.querySelector('[data-out-only]');
  const expBox = root.querySelector('[data-expense]');
  bindMoneyInput(form.elements.cop);
  bindMoneyInput(form.elements.buyCop);
  const inOnly = root.querySelector('[data-in-only]');
  let copAuto = !m.cop;
  const isExp = () => form.elements.isExpense.checked;
  const monthFields = bindMonthFields(root, {
    data: dataRef, countMonth: before.countMonth, recurringId: before.recurringId, selfId: item ? usdLinkedId(m.id, 'expense') : null, auto: !item,
    current: () => ({
      type: TX.EXPENSE, date: form.elements.date.value, categoryId: isExp() ? form.elements.expenseCategoryId.value : null,
      description: form.elements.description.value, amount: parseMoney(form.elements.cop.value),
      visible: k === USD.OUT && (isExp() || parseUsdCents(form.elements.feeCents.value) > 0), label: isExp() ? 'Cuenta para' : 'La comisión cuenta para',
    }),
  });
  for (const name of ['date', 'expenseCategoryId', 'description']) form.elements[name].addEventListener('change', () => monthFields.paint());
  const trm = trackTrm(form, () => paintAll());
  const feePaint = bindFee(form, root, () => {
    const cents = parseUsdCents(form.elements.cents.value);
    const fee = parseUsdCents(form.elements.feeCents.value);
    const cop = parseMoney(form.elements.cop.value);
    return cents > fee && cop ? cop / ((cents - fee) / 100) : trm.value;   // tasa aplicada si ya pusiste los pesos; si no, TRM
  });
  const paintAll = () => {
    const cents = parseUsdCents(form.elements.cents.value);
    const fee = parseUsdCents(form.elements.feeCents.value);
    const net = Math.max(cents - fee, 0);   // lo que llega al comercio: monto − fee
    // Solo un gasto pagado desde OnTop se estima con la TRM. En un retiro o comisión, los pesos son los que
    // llegaron al Banco: se escriben a mano (autollenarlos subía el saldo del Banco).
    if (copAuto) form.elements.cop.value = isExp() && net && trm.value ? number(Math.round(net / 100 * trm.value)) : '';
    feePaint();
    monthFields.paint();
    const lines = rateLines({ trm: trm.value, cents, fee, cop: parseMoney(form.elements.cop.value) });
    root.querySelector('[data-rate]').innerHTML = lines.html;
    root.querySelector('[data-cop-hint]').textContent = lines.est || 'Escribe los pesos que llegaron (opcional si solo es un retiro en dólares).';
    root.querySelector('[data-avail]').textContent = k === USD.OUT ? `Disponible: ${usd(balanceCents + (item && item.kind === USD.OUT ? item.cents : 0))}` : '';
  };
  form.elements.cop.addEventListener('input', () => { copAuto = false; paintAll(); });
  form.elements.cents.addEventListener('input', paintAll);
  form.elements.feeCents.addEventListener('input', paintAll);
  const accountField = root.querySelector('[data-account]');
  const syncKind = () => {
    outOnly.hidden = k !== USD.OUT;
    inOnly.hidden = k !== USD.IN;
    accountField.hidden = k === USD.OUT && isExp();   // un gasto pagado con OnTop no toca las cuentas en pesos
    root.querySelector('[data-account-label]').textContent = k === USD.IN ? 'Cuenta de donde salieron los pesos' : 'Cuenta donde llegaron los pesos';
  };
  syncKind(); paintAll();
  form.elements.isExpense.addEventListener('change', () => { expBox.hidden = !isExp(); syncKind(); paintAll(); });
  root.querySelector('.seg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-kind]');
    if (!b) return;
    k = b.dataset.kind;
    syncKind(); paintAll();
    root.querySelectorAll('[data-kind]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    form.elements.description.placeholder = placeholder(k);
    root.querySelector('[data-hint]').textContent = hint(k);
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    const out = k === USD.OUT;
    const rec = createUsdMove({
      ...m, kind: k, accountId: f.get('accountId'), cents: parseUsdCents(f.get('cents')), description: f.get('description'), date: f.get('date'),
      expenseCategoryId: out && f.get('isExpense') ? f.get('expenseCategoryId') : null,
      cop: out ? parseMoney(f.get('cop')) : parseMoney(f.get('buyCop')),
      feeCents: out ? parseUsdCents(f.get('feeCents')) : 0, feeCop: out ? parseMoney(f.get('feeCop')) : 0,
    });
    const errors = validateUsdMove(rec);
    if (errors.length) { root.querySelector('.errors').textContent = errors.join(' '); return; }
    await saveMove(rec, monthFields.values());
    closeSheet();
    const signed = (x) => (x.kind === USD.IN ? x.cents : -x.cents);
    const after = balanceCents - (item ? signed(item) : 0) + signed(rec);
    toast(`Guardado ✓${balanceNote(after)}`, { actionLabel: 'Deshacer', onAction: () => (item ? saveMove(item, before) : removeMove(rec)) });
  });
  root.querySelector('[data-delete]')?.addEventListener('click', async () => {
    const ok = await confirmDialog({ title: '¿Eliminar este movimiento en dólares?', ok: 'Eliminar', danger: true });
    if (!ok) return;
    await removeMove(m);
    closeSheet();
    toast('Movimiento eliminado', { actionLabel: 'Deshacer', onAction: () => saveMove({ ...m, deleted: false }) });
  });
  form.elements.cents.focus();
}
