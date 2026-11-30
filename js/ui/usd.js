// Vista Dólares: saldo de la cuenta en dólares (OnTop), entradas, salidas y conversiones a pesos.
// Los dólares no son ingreso hasta convertirlos; la conversión es un ingreso en COP (ver model.js).

import * as store from '../store.js';
import {
  TX, USD, USD_CONVERT_CATEGORY, createUsdMove, validateUsdMove, createTransaction, validateTransaction,
  parseUsdCents, todayStr, monthKey,
} from '../model.js';
import { usdAccount } from '../analytics.js';
import { esc, money, moneyShort, usd, usdPlain, fxRate, dateLabel, monthLabel } from '../format.js';
import { cachedTrm, getTrm } from '../trm.js';
import {
  viewHead, emptyState, openSheet, closeSheet, sheetHeader, toast, confirmDialog,
  moneyInputHtml, bindMoneyInput, parseMoney, catIcon,
} from './components.js';

const KIND = {
  [USD.IN]: { icon: '⬇️', color: '#2f9e44', sign: '+', title: 'Entrada', placeholder: 'ej. Salario noviembre, saldo inicial' },
  [USD.OUT]: { icon: '⬆️', color: '#e8590c', sign: '−', title: 'Salida', placeholder: 'ej. Comisión OnTop, retiro, compra con tarjeta' },
  convert: { icon: '🔄', color: '#1971c2', sign: '−', title: 'Conversión a pesos' },
};
const SHOWN = 15;
let showAll = false;
let trmRequested = false;

export function render(el, ctx) {
  const acc = usdAccount({ moves: ctx.usd, transactions: ctx.transactions, month: ctx.thisMonth });
  const trm = cachedTrm();
  // Una consulta por sesión; al llegar una TRM distinta se redibuja (solo si seguimos en esta vista).
  if (!trmRequested) {
    trmRequested = true;
    getTrm(ctx.today).then((t) => {
      if (t && t.value !== trm?.value && document.body.dataset.route === '/dolares') ctx.refresh();
    });
  }

  const rows = showAll ? acc.rows : acc.rows.slice(0, SHOWN);
  el.innerHTML = `<div class="usd-view">
    ${viewHead('Dólares')}
    ${acc.rows.length ? `${tiles(acc, trm, ctx)}
      ${actions()}
      <section class="card" aria-labelledby="usd-moves-title">
        <div class="card-head"><h2 id="usd-moves-title">Movimientos en OnTop</h2></div>
        <ul class="tx-list">${rows.map((r) => rowHtml(r, ctx)).join('')}</ul>
        ${acc.rows.length > SHOWN ? `<button type="button" class="btn ghost small more-btn" data-all>${showAll ? 'Ver menos' : `Ver todos (${acc.rows.length})`}</button>` : ''}
      </section>
      <p class="hint page-hint">Los dólares no cuentan como ingreso hasta que los conviertes: cada conversión se registra como ingreso en pesos con la tasa que te dio OnTop.</p>`
    : `<div class="card">${emptyState('💵', 'Lleva aquí la cuenta de los dólares que tienes en OnTop. Empieza registrando tu saldo actual como una entrada.',
      `<div class="btn-row center">
        <button type="button" class="btn primary" data-act="in">Registrar saldo o salario</button>
      </div>`)}</div>`}
  </div>`;

  const view = el.querySelector('.usd-view');
  view.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act], [data-row], [data-all]');
    if (!b) return;
    if (b.dataset.all !== undefined) { showAll = !showAll; ctx.refresh(); return; }
    if (b.dataset.act === 'convert') { openConversion({ data: ctx, balanceCents: acc.balanceCents }); return; }
    if (b.dataset.act) { moveSheet({ kind: b.dataset.act, balanceCents: acc.balanceCents }); return; }
    const row = acc.rows.find((r) => r.id === b.dataset.row);
    if (!row) return;
    if (row.kind === 'convert') openConversion({ data: ctx, tx: ctx.transactions.find((t) => t.id === row.id), balanceCents: acc.balanceCents });
    else moveSheet({ item: ctx.usd.find((m) => m.id === row.id), balanceCents: acc.balanceCents });
  });
}

function tiles(acc, trm, ctx) {
  const tile = (label, value, sub, cls = '') => `<div class="kpi ${cls}"><div class="label">${esc(label)}</div>
    <div class="value">${esc(value)}</div><div class="sub">${sub}</div></div>`;
  const neg = acc.balanceCents < 0;
  const valued = trm && acc.balanceCents > 0
    ? `≈ <strong>${esc(money(acc.balanceCents / 100 * trm.value))}</strong> a la TRM vigente (${esc(fxRate(trm.value))})`
    : neg ? '<span class="bad">Saldo negativo: falta registrar alguna entrada</span>'
      : trm ? `TRM vigente: ${esc(fxRate(trm.value))}` : 'TRM no disponible sin conexión';
  const m = acc.month;
  return `<section class="kpis loans-kpis" aria-label="Resumen de la cuenta en dólares">
    ${tile('Saldo en OnTop', usd(acc.balanceCents), valued, 'wide')}
    ${tile(`Recibido en ${monthLabel(ctx.thisMonth).split(' ')[0]}`, usd(m.inCents), m.inCents ? 'Entradas del mes' : 'Sin entradas este mes')}
    ${tile('Convertido', usd(m.convertedCents), m.convertedCents
    ? `${esc(moneyShort(m.cop))} a ${esc(fxRate(m.avgRate))}`
    : acc.avgRate ? `Tasa promedio ${esc(fxRate(acc.avgRate))}` : 'Sin conversiones este mes')}
  </section>`;
}

function actions() {
  return `<div class="btn-row usd-actions">
    <button type="button" class="btn primary" data-act="convert">Convertir a pesos</button>
    <button type="button" class="btn" data-act="in">+ Entrada</button>
    <button type="button" class="btn" data-act="out">− Salida</button>
  </div>`;
}

function rowHtml(r, ctx) {
  const k = KIND[r.kind];
  const meta = [dateLabel(r.date), r.kind === 'convert' ? `${money(r.cop)} a ${fxRate(r.rate)}` : k.title, `saldo ${usd(r.balanceAfter)}`].join(' · ');
  const desc = r.description || (r.kind === 'convert' ? ctx.catMap.get(r.categoryId)?.name || 'Conversión' : k.title);
  return `<li><button type="button" class="tx-item" data-row="${esc(r.id)}">
    ${catIcon({ icon: k.icon, color: k.color })}
    <span class="tx-desc">${esc(desc)}</span>
    <span class="tx-amt ${r.kind === USD.IN ? 'income' : ''}">${k.sign}${esc(usd(r.cents))}</span>
    <span class="tx-meta">${esc(meta)}</span>
  </button></li>`;
}

/* ---------- Entradas y salidas ---------- */

function usdInputHtml(name, cents, label) {
  return `<input class="input money-input" name="${esc(name)}" type="text" inputmode="decimal" autocomplete="off"
    aria-label="${esc(label)}" value="${esc(usdPlain(cents))}" placeholder="0,00">`;
}

function moveSheet({ item = null, kind = USD.IN, balanceCents = 0 }) {
  const m = item || createUsdMove({ kind });
  let k = m.kind;
  const root = openSheet(`
    ${sheetHeader(item ? 'Editar movimiento en dólares' : 'Movimiento en dólares')}
    <form class="form-grid" novalidate>
      <div class="seg" role="group" aria-label="Tipo">
        <button type="button" data-kind="${USD.IN}" aria-pressed="${k === USD.IN}">Entrada</button>
        <button type="button" data-kind="${USD.OUT}" aria-pressed="${k === USD.OUT}">Salida</button>
      </div>
      <label class="field"><span>Monto (US$)</span>${usdInputHtml('cents', m.cents, 'Monto en dólares')}</label>
      <label class="field"><span>Descripción</span>
        <input class="input" name="description" autocomplete="off" value="${esc(m.description)}" placeholder="${esc(KIND[k].placeholder)}"></label>
      <label class="field"><span>Fecha</span><input class="input" type="date" name="date" value="${esc(m.date || todayStr())}"></label>
      <p class="hint" data-hint>${esc(moveHint(k))}</p>
      <p class="errors" role="alert"></p>
      <div class="btn-row end sheet-actions">
        ${item ? '<button type="button" class="btn ghost danger" data-delete>Eliminar</button>' : ''}
        <button type="submit" class="btn primary grow">Guardar</button>
      </div>
    </form>`);

  const form = root.querySelector('form');
  root.querySelector('.seg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-kind]');
    if (!b) return;
    k = b.dataset.kind;
    root.querySelectorAll('[data-kind]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    form.elements.description.placeholder = KIND[k].placeholder;
    root.querySelector('[data-hint]').textContent = moveHint(k);
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    const rec = createUsdMove({ ...m, kind: k, cents: parseUsdCents(f.get('cents')), description: f.get('description'), date: f.get('date') });
    const errors = validateUsdMove(rec);
    if (errors.length) { root.querySelector('.errors').textContent = errors.join(' '); return; }
    await store.put('usd', rec);
    closeSheet();
    const before = balanceCents + (item ? (item.kind === USD.IN ? -item.cents : item.cents) : 0);
    const after = before + (rec.kind === USD.IN ? rec.cents : -rec.cents);
    toast(after < 0 ? `Guardado. Ojo: el saldo queda en ${usd(after)}` : 'Guardado ✓',
      { actionLabel: 'Deshacer', onAction: () => (item ? store.put('usd', item) : store.remove('usd', rec.id)) });
  });
  root.querySelector('[data-delete]')?.addEventListener('click', async () => {
    const ok = await confirmDialog({ title: '¿Eliminar este movimiento en dólares?', ok: 'Eliminar', danger: true });
    if (!ok) return;
    await store.remove('usd', m.id);
    closeSheet();
    toast('Movimiento eliminado', { actionLabel: 'Deshacer', onAction: () => store.put('usd', { ...m, deleted: false }) });
  });
  form.elements.cents.focus();
}

function moveHint(kind) {
  return kind === USD.IN
    ? 'Una entrada aumenta el saldo en dólares. No cuenta como ingreso en pesos hasta que conviertas.'
    : 'Una salida baja el saldo en dólares sin pasar a pesos (comisiones, retiros, compras con la tarjeta en dólares).';
}

/* ---------- Conversiones ---------- */

/**
 * Hoja de conversión a pesos (crear o editar). También se abre al tocar una conversión en Movimientos.
 * @param {object} opts
 * @param {object} opts.data  datos cargados por app.js (categories, catMap, transactions…)
 * @param {object} [opts.tx]  ingreso con usdCents a editar
 * @param {number} [opts.balanceCents] saldo actual en dólares (para avisar si queda negativo)
 */
export function openConversion({ data, tx = null, balanceCents }) {
  const editing = !!tx;
  const t = tx || createTransaction({ type: TX.INCOME, categoryId: USD_CONVERT_CATEGORY, description: 'Conversión OnTop' });
  const balance = balanceCents ?? usdAccount({ moves: data.usd, transactions: data.transactions }).balanceCents;
  const incomeCats = data.categories.filter((c) => c.type === TX.INCOME);
  const trm = cachedTrm();

  const root = openSheet(`
    ${sheetHeader(editing ? 'Editar conversión' : 'Convertir dólares a pesos')}
    <form class="form-grid" novalidate>
      <div class="form-grid cols-2" style="align-items:start">
        <label class="field"><span>Dólares convertidos (US$)</span>${usdInputHtml('usd', t.usdCents, 'Dólares convertidos')}
          <small class="hint">Disponible: ${esc(usd(balance + (editing ? t.usdCents : 0)))}</small></label>
        <label class="field"><span>Pesos recibidos</span>${moneyInputHtml({ name: 'cop', value: t.amount, label: 'Pesos recibidos' })}
          <small class="hint" data-est></small></label>
      </div>
      <p class="plan-line" data-rate></p>
      <div class="form-grid cols-2">
        <label class="field"><span>Registrar el ingreso en</span>
          <select class="input" name="categoryId">${incomeCats.map((c) => `<option value="${esc(c.id)}" ${c.id === t.categoryId ? 'selected' : ''}>${esc(c.icon)} ${esc(c.name)}</option>`).join('')}</select></label>
        <label class="field"><span>Fecha</span><input class="input" type="date" name="date" value="${esc(t.date || todayStr())}"></label>
      </div>
      <label class="field"><span>Descripción</span><input class="input" name="description" autocomplete="off" value="${esc(t.description)}"></label>
      <p class="hint">Escribe los pesos que de verdad te llegaron: así la tasa ya incluye la comisión de OnTop. Se registra como ingreso del mes de la fecha.</p>
      <p class="errors" role="alert"></p>
      <div class="btn-row end sheet-actions">
        ${editing ? '<button type="button" class="btn ghost danger" data-delete>Eliminar</button>' : ''}
        <button type="submit" class="btn primary grow">Guardar</button>
      </div>
    </form>`);

  const form = root.querySelector('form');
  const copEl = form.elements.cop;
  bindMoneyInput(copEl);
  const paint = () => {
    const cents = parseUsdCents(form.elements.usd.value);
    const cop = parseMoney(copEl.value);
    root.querySelector('[data-est]').textContent = trm && cents
      ? `A la TRM (${fxRate(trm.value)}) serían ${money(cents / 100 * trm.value)}` : '';
    const r = cents && cop ? cop / (cents / 100) : null;
    const gap = r && trm ? (r - trm.value) / trm.value : null;
    root.querySelector('[data-rate]').innerHTML = r
      ? `Tasa efectiva: <strong>${esc(fxRate(r))}</strong>${gap != null ? ` <span class="small muted">(${gap >= 0 ? '+' : ''}${(gap * 100).toFixed(1).replace('.', ',')} % vs. TRM)</span>` : ''}`
      : '';
  };
  form.elements.usd.addEventListener('input', paint);
  copEl.addEventListener('input', paint);
  paint();

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    const rec = createTransaction({
      ...t,
      type: TX.INCOME,
      usdCents: parseUsdCents(f.get('usd')),
      amount: parseMoney(f.get('cop')),
      categoryId: f.get('categoryId') || USD_CONVERT_CATEGORY,
      date: f.get('date') || todayStr(),
      description: String(f.get('description') || ''),
      loanId: null,
    });
    const errors = validateTransaction(rec);
    if (!rec.usdCents) errors.unshift('Escribe cuántos dólares convertiste.');
    if (errors.length) { root.querySelector('.errors').textContent = errors.join(' '); return; }
    await store.put('transactions', rec);
    closeSheet();
    const left = balance + (editing ? t.usdCents : 0) - rec.usdCents;
    const msg = monthKey(rec.date) === monthKey(todayStr()) ? 'Conversión guardada ✓' : `Conversión guardada en ${monthLabel(monthKey(rec.date))} ✓`;
    toast(left < 0 ? `${msg} Ojo: el saldo en dólares queda en ${usd(left)}` : msg,
      { actionLabel: 'Deshacer', onAction: () => (editing ? store.put('transactions', tx) : store.remove('transactions', rec.id)) });
  });
  root.querySelector('[data-delete]')?.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: '¿Eliminar esta conversión?',
      message: 'Se borra el ingreso en pesos y los dólares vuelven al saldo de OnTop.',
      ok: 'Eliminar', danger: true,
    });
    if (!ok) return;
    await store.remove('transactions', t.id);
    closeSheet();
    toast('Conversión eliminada', { actionLabel: 'Deshacer', onAction: () => store.put('transactions', { ...t, deleted: false }) });
  });
  form.elements.usd.focus();
}
