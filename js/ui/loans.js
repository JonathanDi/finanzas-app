// Vista Préstamos: lo que debo (me prestaron) y lo que me deben (presté), con sus pagos.
// Recibir o prestar el dinero NO es un movimiento; solo los pagos/abonos lo son (ver model.js).

import * as store from '../store.js';
import { LOAN, LOAN_CATEGORY, TX, ACCOUNTS, accountOf, createLoan, validateLoan, todayStr, monthKey, accountName } from '../model.js';
import { loanStatus, loansSummary } from '../analytics.js';
import { esc, money, moneyShort, pct, dateLabel, monthLabel, addMonths } from '../format.js';
import {
  viewHead, emptyState, meter, openSheet, closeSheet, sheetHeader, toast, confirmDialog,
  moneyInputHtml, bindMoneyInput, parseMoney, txItem,
} from './components.js';

const DIRECTION = {
  [LOAN.RECEIVED]: { badge: 'Me prestó', owes: 'Debes', pay: 'Registrar abono', who: '¿Quién te prestó?', amount: 'Monto recibido', account: '¿En qué cuenta lo recibiste?' },
  [LOAN.GIVEN]: { badge: 'Le presté', owes: 'Te debe', pay: 'Registrar abono', who: '¿A quién le prestaste?', amount: 'Monto prestado', account: '¿De qué cuenta salió?' },
};
const PENCIL = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4Z"/></svg>';
const TRASH = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/></svg>';
// Desplegables abiertos (historial de pagos y lista de pagados): se conservan entre renders.
const openHistory = new Set();
let closedOpen = false;

/** Cuándo vence, en palabras. */
function dueText(days) {
  if (days === 0) return 'hoy';
  if (days === 1) return 'mañana';
  if (days > 1) return `en ${days} días`;
  return days === -1 ? 'ayer' : `hace ${-days} días`;
}

/** Monto sugerido para el próximo pago: lo que falta de la cuota del mes, la cuota o el saldo. */
function suggestedPayment(l) {
  return l.nextDueAmount;
}

export function render(el, ctx) {
  const statuses = loanStatus({ loans: ctx.loans, transactions: ctx.transactions, today: ctx.today });
  const sum = loansSummary(statuses);
  const byUrgency = (a, b) => (b.overdue - a.overdue)
    || String(a.nextDueDate || '9999').localeCompare(String(b.nextDueDate || '9999'))
    || b.balance - a.balance;
  const active = statuses.filter((l) => l.status !== 'paid').sort(byUrgency);
  const closed = statuses.filter((l) => l.status === 'paid')
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));

  // Envoltura propia: #view persiste entre renders y no debe acumular listeners.
  el.innerHTML = `<div class="loans-view">
    ${viewHead('Préstamos', statuses.length ? '<button type="button" class="btn primary small" data-new>+ Nuevo</button>' : '')}
    ${statuses.length ? `${summaryTiles(sum)}
      ${active.length
    ? `${loanSection('Deudas (yo debo)', active.filter((l) => l.direction === LOAN.RECEIVED), ctx)}${loanSection('Cuentas por cobrar (me deben)', active.filter((l) => l.direction === LOAN.GIVEN), ctx)}`
    : `<div class="card">${emptyState('✅', 'No tienes préstamos activos.')}</div>`}
      ${closed.length ? `<details class="loan-closed" ${closedOpen ? 'open' : ''}>
        <summary class="section-title">Pagados (${closed.length})</summary>
        <div class="loan-grid">${closed.map((l) => card(l, ctx)).join('')}</div>
      </details>` : ''}
      <p class="hint page-hint">Un préstamo no es ingreso ni gasto: solo sus pagos se registran como movimientos.</p>`
    : `<div class="card">${emptyState('🤝', 'No tienes préstamos registrados. Registra el dinero que te prestaron (o que prestaste) y lleva la cuenta de cada pago.',
      '<button type="button" class="btn primary" data-new>Registrar préstamo</button>')}</div>`}
    </div>`;

  const view = el.querySelector('.loans-view');
  view.querySelectorAll('[data-new]').forEach((b) => b.addEventListener('click', () => editSheet(null)));
  view.querySelector('.loan-closed')?.addEventListener('toggle', (e) => { closedOpen = e.currentTarget.open; });
  view.querySelectorAll('details[data-history]').forEach((d) => d.addEventListener('toggle', () => {
    if (d.open) openHistory.add(d.dataset.history); else openHistory.delete(d.dataset.history);
  }));
  view.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-loan]');
    if (!btn) return;
    const loan = statuses.find((l) => l.id === btn.dataset.loan);
    if (!loan) return;
    const act = btn.dataset.act;
    if (act === 'pay') registerPayment(loan, ctx);
    else if (act === 'edit') editSheet(ctx.loans.find((l) => l.id === loan.id));
    else if (act === 'paid') markPaid(loan, ctx);
    else if (act === 'reopen') await store.put('loans', { ...ctx.loans.find((l) => l.id === loan.id), status: 'active' });
    else if (act === 'delete') deleteLoan(ctx.loans.find((l) => l.id === loan.id));
  });
}

function loanSection(title, list, ctx) {
  if (!list.length) return '';
  const total = list.reduce((n, l) => n + l.balance, 0);
  return `<h2 class="section-title loan-section">${esc(title)} <small class="muted">${list.length} · ${esc(moneyShort(total))}</small></h2>
    <div class="loan-grid">${list.map((l) => card(l, ctx)).join('')}</div>`;
}

/** Mes en que terminaría de pagarse con la cuota actual (null si no hay cuota fija). */
function endMonthText(l, ctx) {
  if (!l.estimatedPaymentsLeft || l.balance <= 0) return '';
  // Con día de pago se cuenta desde la próxima cuota (salta las pagadas por adelantado); sin él, desde este mes.
  const m = l.paymentDay && l.nextDueDate ? addMonths(monthKey(l.nextDueDate), l.estimatedPaymentsLeft - 1)
    : addMonths(ctx.thisMonth, l.installmentPendingThisMonth > 0 ? l.estimatedPaymentsLeft - 1 : l.estimatedPaymentsLeft);
  return ` · terminas de pagarlo en ${monthLabel(m)}`;
}

function summaryTiles(sum) {
  const tile = (label, value, sub, cls = '') => `<div class="kpi ${cls}"><div class="label">${esc(label)}</div>
    <div class="value">${esc(value)}</div><div class="sub">${sub}</div></div>`;
  const next = sum.nextPayment;
  return `<section class="kpis loans-kpis" aria-label="Resumen de préstamos">
    ${tile('Debes', money(sum.owed), next ? `Próxima cuota ${esc(moneyShort(next.amount))} · ${esc(dateLabel(next.date))}` : 'Sin cuotas próximas', 'wide')}
    ${tile('Te deben', moneyShort(sum.owedToMe), 'Lo que prestaste')}
    ${tile('Cuotas del mes', moneyShort(sum.pendingInstallmentsThisMonth), sum.pendingInstallmentsThisMonth > 0 ? 'Por pagar' : '✓ Al día')}
  </section>`;
}

function card(l, ctx) {
  const d = DIRECTION[l.direction] || DIRECTION[LOAN.RECEIVED];
  const done = l.status === 'paid';
  const settled = l.balance <= 0;
  const id = esc(l.id);
  const interest = l.totalToPay - l.principal;

  let nextLine = '';
  if (!done && l.nextDueDate) {
    const amount = suggestedPayment(l);
    const late = l.daysToDue < 0;
    const label = l.paymentDay ? (late ? 'Cuota atrasada' : 'Próxima cuota') : 'Fecha límite';
    nextLine = `<p class="plan-line ${late || l.overdue ? 'bad' : ''}">${label}: <strong>${esc(money(amount))}</strong>
      · ${esc(dateLabel(l.nextDueDate))} (${esc(dueText(l.daysToDue))})</p>`;
  }
  const left = !done && !settled && l.estimatedPaymentsLeft
    ? `<p class="small muted">≈ ${l.estimatedPaymentsLeft} ${l.estimatedPaymentsLeft === 1 ? 'cuota restante' : 'cuotas restantes'} de ${esc(money(l.installmentAmount))}${l.paymentDay ? ` el día ${l.paymentDay}` : ''}${endMonthText(l, ctx)}</p>` : '';

  const history = l.payments.length
    ? `<details class="loan-history" data-history="${id}" ${openHistory.has(l.id) ? 'open' : ''}>
        <summary class="small">Pagos (${l.paymentsCount})${l.lastPaymentDate ? ` · último ${esc(dateLabel(l.lastPaymentDate))}` : ''}</summary>
        <ul class="tx-list">${l.payments.map((t) => txItem(t, ctx.catMap.get(t.categoryId), { showDate: true, loanBadge: false })).join('')}</ul>
      </details>`
    : '<p class="small muted">Aún no hay pagos registrados.</p>';

  return `<article class="card loan-card ${done ? 'done' : ''}">
    <div class="wish-top">
      <div class="wish-title">
        <div class="wish-name">${esc(l.person)}</div>
        <span class="loan-badges">
          <span class="loan-badge ${esc(l.direction)}">${esc(d.badge)}</span>
          ${l.overdue ? '<span class="status-tag over">Vencido</span>' : ''}
          ${!done && settled ? '<span class="status-tag good">Saldado</span>' : ''}
        </span>
      </div>
      <div class="wish-top-end">
        <button type="button" class="icon-btn quiet" data-loan="${id}" data-act="edit" aria-label="Editar préstamo de ${esc(l.person)}" title="Editar">${PENCIL}</button>
        <button type="button" class="icon-btn quiet danger" data-loan="${id}" data-act="delete" aria-label="Eliminar préstamo de ${esc(l.person)}" title="Eliminar">${TRASH}</button>
      </div>
    </div>
    <div class="wish-amounts">
      <span class="loan-balance"><small>${done ? 'Pagado' : esc(d.owes)}</small>${esc(money(done ? l.paid : l.balance))}</span>
      <span class="small muted">${esc(pct(l.progress))} de ${esc(moneyShort(l.totalToPay))}</span>
    </div>
    ${meter(l.progress, l.progress >= 1 ? 'good' : l.overdue ? 'over' : 'ok', `Pagado ${pct(l.progress)}`)}
    <div class="small muted">Prestado ${esc(money(l.principal))} el ${esc(dateLabel(l.date))}${interest > 0 ? ` · ${esc(moneyShort(interest))} de intereses` : ''}</div>
    ${nextLine}
    ${left}
    ${l.dueDate && !done && l.paymentDay ? `<p class="small muted">Fecha límite: ${esc(dateLabel(l.dueDate))} ${esc(l.dueDate.slice(0, 4))}</p>` : ''}
    ${l.notes ? `<p class="small">${esc(l.notes)}</p>` : ''}
    ${history}
    <div class="card-actions">
      ${!done && !settled ? `<button type="button" class="btn small primary" data-loan="${id}" data-act="pay">${esc(d.pay)}</button>` : ''}
      ${done
    ? `<button type="button" class="btn small" data-loan="${id}" data-act="reopen">Reabrir</button>`
    : `<button type="button" class="btn small ${settled ? 'primary' : 'ghost'}" data-loan="${id}" data-act="paid">Marcar pagado</button>`}
    </div>
  </article>`;
}

/** Abre la hoja de movimiento prellenada como pago (gasto) o abono recibido (ingreso). */
function registerPayment(l, ctx) {
  const received = l.direction === LOAN.RECEIVED;
  ctx.quickAdd({
    prefill: {
      type: received ? TX.EXPENSE : TX.INCOME,
      categoryId: LOAN_CATEGORY[l.direction],
      amount: suggestedPayment(l),
      description: `${received ? 'Pago' : 'Abono'} préstamo ${l.person}`,
      loanId: l.id,
      accountId: l.accountId || undefined,   // se paga desde la cuenta donde se recibió / a donde llega el abono
    },
  });
}

async function markPaid(l, ctx) {
  if (l.balance > 0) {
    const ok = await confirmDialog({
      title: '¿Marcar como pagado?',
      message: `Aún ${l.direction === LOAN.RECEIVED ? 'debes' : 'te deben'} ${money(l.balance)} según los pagos registrados. `
        + 'Si se pagó por fuera de la app o se perdonó el resto, márcalo igual.',
      ok: 'Marcar como pagado',
    });
    if (!ok) return;
  }
  const loan = ctx.loans.find((x) => x.id === l.id);
  await store.put('loans', { ...loan, status: 'paid' });
  toast('Préstamo marcado como pagado ✓', { actionLabel: 'Deshacer', onAction: () => store.put('loans', loan) });
}

async function deleteLoan(loan) {
  const ok = await confirmDialog({
    title: `¿Eliminar el préstamo de ${loan.person}?`,
    message: `Los pagos ya registrados se conservan como movimientos.${loan.offBalance ? ''
      : ` El saldo de ${accountName(accountOf(loan))} ${loan.direction === LOAN.GIVEN ? 'subirá' : 'bajará'} ${money(loan.principal)}.`}`,
    ok: 'Eliminar', danger: true,
  });
  if (!ok) return;
  await store.remove('loans', loan.id);
  closeSheet();
  toast('Préstamo eliminado', { actionLabel: 'Deshacer', onAction: () => store.put('loans', { ...loan, deleted: false }) });
}

function editSheet(item) {
  const l = item || createLoan({});
  let direction = l.direction;
  const root = openSheet(`
    ${sheetHeader(item ? 'Editar préstamo' : 'Nuevo préstamo')}
    <form class="form-grid" novalidate>
      <div class="field">
        <span class="field-label" id="loan-dir-label">¿Quién?</span>
        <div class="seg" role="group" aria-labelledby="loan-dir-label">
          <button type="button" data-dir="${LOAN.RECEIVED}" aria-pressed="${direction === LOAN.RECEIVED}">Me prestaron</button>
          <button type="button" data-dir="${LOAN.GIVEN}" aria-pressed="${direction === LOAN.GIVEN}">Yo presté</button>
        </div>
      </div>
      <label class="field"><span data-label="who">${esc(DIRECTION[direction].who)}</span>
        <input class="input" name="person" autocomplete="off" value="${esc(l.person)}" placeholder="ej. Mamá, Banco, Andrés"></label>
      <div class="form-grid cols-2" style="align-items:start">
        <label class="field"><span data-label="amount">${esc(DIRECTION[direction].amount)}</span>${moneyInputHtml({ name: 'principal', value: l.principal })}</label>
        <label class="field"><span>Total a pagar (opcional)</span>
          ${moneyInputHtml({ name: 'totalToPay', value: item && l.totalToPay !== l.principal ? l.totalToPay : 0 })}
          <small class="hint">Incluye intereses. Vacío = igual al monto.</small></label>
      </div>
      <div class="form-grid cols-2">
        <label class="field"><span>Fecha del préstamo</span><input class="input" type="date" name="date" value="${esc(l.date || todayStr())}"></label>
        <label class="field"><span>Fecha límite (opcional)</span><input class="input" type="date" name="dueDate" value="${esc(l.dueDate || '')}"></label>
      </div>
      <div class="form-grid cols-2">
        <label class="field"><span>Cuota mensual (opcional)</span>${moneyInputHtml({ name: 'installmentAmount', value: l.installmentAmount })}</label>
        <label class="field"><span>Día de pago (opcional)</span>
          <input class="input num" type="number" name="paymentDay" min="1" max="31" step="1" inputmode="numeric" pattern="[0-9]*" value="${l.paymentDay ?? ''}" placeholder="ej. 15"></label>
      </div>
      <label class="field"><span data-label="account">${esc(DIRECTION[direction].account)}</span>
        <select class="input" name="accountId">${ACCOUNTS.map((a) => `<option value="${a.id}" ${a.id === accountOf(l) ? 'selected' : ''}>${a.icon} ${esc(a.name)}</option>`).join('')}</select>
        <small class="hint">El dinero del préstamo se suma o resta en esta cuenta. Si fue en efectivo, elige Efectivo.</small></label>
      <label class="check"><input type="checkbox" name="offBalance"${l.offBalance ? ' checked' : ''}> Esta plata ya estaba contada en mi saldo (no mover la cuenta)</label>
      <label class="field"><span>Notas</span><textarea class="input" name="notes" placeholder="ej. sin intereses, le pago por Nequi">${esc(l.notes)}</textarea></label>
      <p class="hint" data-label="rule">${esc(ruleHint(direction))}</p>
      <p class="errors" role="alert"></p>
      <div class="btn-row end sheet-actions">
        ${item ? '<button type="button" class="btn ghost danger" data-delete>Eliminar</button>' : ''}
        <button type="submit" class="btn primary grow">Guardar</button>
      </div>
    </form>`);

  const form = root.querySelector('form');
  form.querySelectorAll('.money-input').forEach(bindMoneyInput);
  root.querySelector('.seg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-dir]');
    if (!b) return;
    direction = b.dataset.dir;
    root.querySelectorAll('[data-dir]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    root.querySelector('[data-label="who"]').textContent = DIRECTION[direction].who;
    root.querySelector('[data-label="amount"]').textContent = DIRECTION[direction].amount;
    root.querySelector('[data-label="account"]').textContent = DIRECTION[direction].account;
    root.querySelector('[data-label="rule"]').textContent = ruleHint(direction);
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    const rec = createLoan({
      ...l,
      offBalance: root.querySelector('[name="offBalance"]').checked,
      direction,
      person: f.get('person'),
      principal: parseMoney(f.get('principal')),
      totalToPay: parseMoney(f.get('totalToPay')),
      date: f.get('date') || todayStr(),
      dueDate: f.get('dueDate') || null,
      installmentAmount: parseMoney(f.get('installmentAmount')),
      paymentDay: f.get('paymentDay') === '' ? null : Number(f.get('paymentDay')),
      notes: String(f.get('notes') || ''),
      accountId: f.get('accountId'),
    });
    const errors = validateLoan(rec);
    const day = f.get('paymentDay');
    if (day !== '' && rec.paymentDay == null) errors.push('El día de pago debe estar entre 1 y 31.');
    if (errors.length) { root.querySelector('.errors').textContent = errors.join(' '); return; }
    await store.put('loans', rec);
    closeSheet();
    toast('Préstamo guardado ✓');
  });
  root.querySelector('[data-delete]')?.addEventListener('click', () => deleteLoan(l));
  root.querySelector('input[name="person"]').focus();
}

function ruleHint(direction) {
  return direction === LOAN.RECEIVED
    ? 'Lo que te prestaron no cuenta como ingreso: cada pago que hagas se registra como gasto en “Pago de préstamos”.'
    : 'Lo que prestaste no cuenta como gasto: cada abono que te hagan se registra como ingreso en “Cobro de préstamos”.';
}
