// Vista Deseos: lista de cosas que quiero comprarme, ahorro por ítem, plan de ahorro mensual por
// deseo (calculadora) y abonos. Abonar solo aparta dinero (savedAmount): no crea movimientos.

import * as store from '../store.js';
import { createWishItem, validateWishItem } from '../model.js';
import { wishlistPlan, averageMonthlyNet, wishPlan, wishPlansSummary, budgetsByCategory } from '../analytics.js';
import { esc, money, moneyShort, monthLabel, pct, addMonths, number, MONTHS_SHORT } from '../format.js';
import {
  viewHead, emptyState, meter, openSheet, closeSheet, sheetHeader, toast, confirmDialog,
  moneyInputHtml, bindMoneyInput, parseMoney,
} from './components.js';

const PRIORITY = { 1: 'Alta', 2: 'Media', 3: 'Baja' };
const STATUS = { pending: 'Pendiente', bought: 'Comprado', discarded: 'Descartado' };
const PLAN_ROUND = 10000;        // la cuota calculada desde "Meses" se redondea hacia arriba a 10.000
const PLAN_TABLE_ROWS = 12;      // filas visibles del cronograma; el resto se resume
const PLAN_START_OPTIONS = 24;   // meses ofrecidos como inicio del plan
const MAX_PLAN_MONTHS = 600;

/** 'YYYY-MM' → 'dic 2026' */
const mShort = (m) => `${MONTHS_SHORT[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const TRASH = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/></svg>';
const PENCIL = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4Z"/></svg>';
const LINK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>';

/** Capacidad mensual: ahorro real promedio (3 meses) o, si no hay, el ahorro planeado. */
function savingsCapacity(ctx) {
  const avg = averageMonthlyNet({ transactions: ctx.transactions, endMonth: ctx.thisMonth, months: 3 });
  if (avg > 0) return { value: avg, source: 'tu ahorro promedio de los últimos 3 meses', short: 'Promedio últimos 3 meses' };
  const income = Number(ctx.settings.monthlyIncomeExpected) || 0;
  const budget = [...budgetsByCategory({ budgets: ctx.budgets, planned: ctx.planned, month: ctx.thisMonth }).values()].reduce((n, b) => n + b.total, 0);
  if (income > budget) return { value: income - budget, source: 'tu ahorro planeado (ingreso esperado − presupuesto)', short: 'Ingreso esperado − presupuesto' };
  return { value: 0, source: null, avg };
}

export function render(el, ctx) {
  const cap = savingsCapacity(ctx);
  const plansMonthly = wishPlansSummary(ctx.wishlist, { month: ctx.thisMonth, today: ctx.today }).totalMonthly;
  const plan = wishlistPlan({ wishlist: ctx.wishlist, monthlySavingsCapacity: cap.value, availableNow: 0, fromMonth: ctx.thisMonth });
  const closed = ctx.wishlist.filter((w) => w.status !== 'pending').sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const pendingTotal = plan.reduce((n, w) => n + w.remaining, 0);
  const unpriced = plan.filter((w) => w.needsPrice).length;

  // Envoltura propia: #view persiste entre renders y no debe acumular listeners.
  el.innerHTML = `<div class="wish-view">
    ${viewHead('Deseos', '<button type="button" class="btn primary small" data-new>+ Agregar</button>')}
    ${plan.length ? `<section class="kpis two" aria-label="Resumen de deseos">
      <div class="kpi"><div class="label">Te falta ahorrar</div><div class="value">${esc(moneyShort(pendingTotal))}</div>
        <div class="sub">${unpriced ? `<span class="no-price">${unpriced} sin precio</span>` : `${plan.length} ${plan.length === 1 ? 'deseo' : 'deseos'}`}</div></div>
      <div class="kpi"><div class="label">Puedes ahorrar</div><div class="value">${cap.value > 0 ? `${esc(moneyShort(cap.value))}<small>/mes</small>` : '—'}</div>
        <div class="sub">${plansMonthly > 0 ? `${esc(moneyShort(plansMonthly))} en planes este mes` : (cap.source ? esc(cap.short) : 'Define tu ingreso esperado')}</div></div>
    </section>` : ''}
    ${plan.length
    ? `<div class="wish-grid">${plan.map((w) => card(w, ctx)).join('')}</div>`
    : `<div class="card">${emptyState('🎁', 'Tu lista de deseos está vacía. Agrega lo que quieres comprarte y te diremos cuándo podrías hacerlo.')}</div>`}
    ${closed.length ? `<h2 class="section-title">Comprados y descartados</h2>
      <div class="wish-grid">${closed.map((w) => card(w, ctx)).join('')}</div>` : ''}
    </div>`;

  el.querySelector('[data-new]').addEventListener('click', () => editSheet(null));
  el.querySelector('.wish-view').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-wish]');
    if (!btn) return;
    const item = ctx.wishlist.find((w) => w.id === btn.dataset.wish);
    if (!item) return;
    const act = btn.dataset.act;
    if (act === 'edit') editSheet(item);
    else if (act === 'bought') markBought(item, ctx);
    else if (act === 'plan') planSheet(item, ctx);
    else if (act === 'deposit') depositSheet(item, ctx);
    else if (act === 'delete') deleteWish(item);
    else if (act === 'reopen') {
      await store.put('wishlist', { ...item, status: 'pending' });
    }
  });
}

async function deleteWish(w, { fromSheet = false } = {}) {
  const ok = await confirmDialog({
    title: `¿Eliminar "${w.name}"?`,
    message: 'Se borra de tu lista de deseos (también en tus otros dispositivos al sincronizar).',
    ok: 'Eliminar',
    danger: true,
  });
  if (!ok) return;
  await store.remove('wishlist', w.id);
  if (fromSheet) closeSheet();
  toast('Deseo eliminado', { actionLabel: 'Deshacer', onAction: () => store.put('wishlist', { ...w, deleted: false }) });
}

function planLine(w) {
  if (w.status !== 'pending') return '';
  if (w.needsPrice) return '';
  if (w.monthsToAfford === 0) return '<p class="plan-line good">¡Ya lo tienes ahorrado!</p>';
  if (w.monthsToAfford == null) return '<p class="plan-line">Sin capacidad de ahorro para estimar el plazo.</p>';
  return `<p class="plan-line">≈ ${w.monthsToAfford} ${w.monthsToAfford === 1 ? 'mes' : 'meses'}${w.etaMonth ? ` · podrías comprarlo en <strong>${esc(monthLabel(w.etaMonth))}</strong>` : ''}</p>`;
}

/** Resumen del plan de ahorro en la tarjeta: cuota, fecha de compra y avance real vs. esperado. */
function planBlock(w, p) {
  if (p.done) return '<p class="plan-line good">¡Ya lo tienes ahorrado!</p>';
  const head = `<p class="plan-line">Ahorrando <strong>${esc(money(p.monthly))}/mes</strong> desde ${esc(mShort(p.startMonth))} → lo compras en <strong>${esc(mShort(p.etaMonth))}</strong></p>`;
  if (!p.started) {
    return `${head}<p class="plan-progress small muted">Empieza en ${esc(mShort(p.startMonth))} · llevas ${esc(money(w.savedAmount))}</p>`;
  }
  let cls = 'bad';
  let note = `vas ${moneyShort(-p.diff)} atrasado`;
  if (p.diff > 0) {
    cls = 'good'; note = `vas ${moneyShort(p.diff)} adelantado`;
  } else if (p.diff === 0) {
    cls = 'good'; note = 'vas al día';
  } else if (p.onTrack) {
    cls = 'warn'; note = `te falta el abono de este mes (${moneyShort(-p.diff)})`;
  }
  return `${head}<p class="plan-progress small ${cls}">Llevas ${esc(money(w.savedAmount))} · deberías llevar ${esc(money(p.expectedSavedByNow))} <span class="plan-note">(${esc(note)})</span></p>`;
}

function card(w, ctx) {
  const done = w.status !== 'pending';
  const ratio = w.price ? w.savedAmount / w.price : 0;
  const safeLink = /^https?:\/\//i.test(w.link || '') ? w.link : '';
  const p = wishPlan({ item: w, today: ctx.today });
  const hasPlan = !done && w.price > 0 && p.active;
  const id = esc(w.id);
  const canSave = !done && w.price > 0;
  return `<article class="card wish-card ${done ? 'done' : ''}">
    <div class="wish-top">
      <div class="wish-title">
        <div class="wish-name">${esc(w.name)}</div>
        ${done ? `<span class="muted small">${esc(STATUS[w.status])}</span>` : `<span class="prio p${w.priority}">${esc(PRIORITY[w.priority] || 'Media')}</span>`}
      </div>
      <div class="wish-top-end">
        ${safeLink ? `<a class="icon-btn quiet" href="${esc(safeLink)}" target="_blank" rel="noopener noreferrer" aria-label="Abrir enlace de ${esc(w.name)}" title="Ver enlace">${LINK}</a>` : ''}
        <button type="button" class="icon-btn quiet" data-wish="${id}" data-act="edit" aria-label="Editar ${esc(w.name)}" title="Editar">${PENCIL}</button>
        <button type="button" class="icon-btn quiet danger" data-wish="${id}" data-act="delete" aria-label="Eliminar ${esc(w.name)}" title="Eliminar">${TRASH}</button>
      </div>
    </div>
    ${w.price
    ? `<div class="wish-amounts">
        <span class="wish-price">${esc(money(w.price))}</span>
        ${done ? '' : `<span class="small muted">Ahorrado ${esc(moneyShort(w.savedAmount))} · ${esc(pct(Math.min(1, ratio)))}</span>`}
      </div>
      ${done ? '' : meter(ratio, ratio >= 1 ? 'good' : 'ok', `Ahorrado ${pct(ratio)}`)}`
    : ''}
    ${hasPlan ? planBlock(w, p) : planLine(w)}
    ${w.targetDate ? `<div class="small muted">Meta: ${esc(w.targetDate)}</div>` : ''}
    ${w.notes ? `<p class="small muted">${esc(w.notes)}</p>` : ''}
    <div class="card-actions">
      ${!done && !w.price ? `<button type="button" class="btn small primary" data-wish="${id}" data-act="edit">Ponle precio</button>` : ''}
      ${canSave ? `<button type="button" class="btn small primary" data-wish="${id}" data-act="deposit">Abonar</button>
      <button type="button" class="btn small" data-wish="${id}" data-act="plan">${hasPlan ? 'Plan' : 'Crear plan'}</button>` : ''}
      ${done
    ? `<button type="button" class="btn small" data-wish="${id}" data-act="reopen">Volver a pendiente</button>`
    : `<button type="button" class="btn small ghost" data-wish="${id}" data-act="bought">Lo compré</button>`}
    </div>
  </article>`;
}

async function markBought(item, ctx) {
  await store.put('wishlist', { ...item, status: 'bought' });
  const register = await confirmDialog({
    title: `¡Compraste ${item.name}!`,
    message: '¿Quieres registrarlo como gasto?',
    ok: 'Registrar gasto',
    cancel: 'No, gracias',
  });
  if (register) ctx.quickAdd({ prefill: { type: 'expense', amount: item.price, description: item.name } });
  else toast(`${item.name} marcado como comprado`, { actionLabel: 'Deshacer', onAction: () => store.put('wishlist', item) });
}

function editSheet(item) {
  const w = item || createWishItem({});
  const root = openSheet(`
    ${sheetHeader(item ? 'Editar deseo' : 'Nuevo deseo')}
    <form class="form-grid" novalidate>
      <label class="field"><span>¿Qué quieres comprar?</span>
        <input class="input" name="name" required autocomplete="off" value="${esc(w.name)}" placeholder="ej. Audífonos con cancelación de ruido"></label>
      <div class="form-grid cols-2">
        <label class="field"><span>Precio</span>${moneyInputHtml({ name: 'price', value: w.price })}</label>
        <label class="field"><span>Ya ahorrado</span>${moneyInputHtml({ name: 'savedAmount', value: w.savedAmount })}</label>
      </div>
      <div class="field">
        <span class="field-label" id="prio-label">Prioridad</span>
        <div class="seg" role="group" aria-labelledby="prio-label">
          ${[1, 2, 3].map((p) => `<button type="button" data-prio="${p}" aria-pressed="${w.priority === p}">${PRIORITY[p]}</button>`).join('')}
        </div>
      </div>
      <div class="form-grid cols-2">
        <label class="field"><span>Fecha meta (opcional)</span><input class="input" type="date" name="targetDate" value="${esc(w.targetDate || '')}"></label>
        <label class="field"><span>Estado</span>
          <select class="input" name="status">${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${w.status === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      </div>
      <label class="field"><span>Enlace (opcional)</span><input class="input" type="url" name="link" value="${esc(w.link)}" placeholder="https://"></label>
      <label class="field"><span>Notas</span><textarea class="input" name="notes">${esc(w.notes)}</textarea></label>
      <p class="errors" role="alert"></p>
      <div class="btn-row end sheet-actions">
        ${item ? '<button type="button" class="btn ghost danger" data-delete>Eliminar</button>' : ''}
        <button type="submit" class="btn primary grow">Guardar</button>
      </div>
    </form>`);

  const form = root.querySelector('form');
  let priority = w.priority;
  form.querySelectorAll('.money-input').forEach(bindMoneyInput);
  root.querySelector('.seg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-prio]');
    if (!b) return;
    priority = Number(b.dataset.prio);
    root.querySelectorAll('[data-prio]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    // ...w conserva el plan de ahorro (planMonthly/planStartMonth/planBaseSaved).
    const rec = createWishItem({
      ...w,
      name: f.get('name'),
      price: parseMoney(f.get('price')),
      savedAmount: parseMoney(f.get('savedAmount')),
      priority,
      targetDate: f.get('targetDate') || null,
      status: f.get('status'),
      link: String(f.get('link') || '').trim(),
      notes: String(f.get('notes') || '').trim(),
    });
    const errors = validateWishItem(rec);
    if (errors.length) { root.querySelector('.errors').textContent = errors.join(' '); return; }
    await store.put('wishlist', rec);
    closeSheet();
    toast('Deseo guardado ✓');
  });
  root.querySelector('[data-delete]')?.addEventListener('click', () => deleteWish(w, { fromSheet: true }));
  root.querySelector('input[name="name"]').focus();
}

/* ---------- Abonar (solo aparta dinero: no crea movimientos) ---------- */

function depositSheet(item, ctx) {
  const p = wishPlan({ item, today: ctx.today });
  const remaining = Math.max(0, item.price - item.savedAmount);
  const installment = Math.min(p.monthly, remaining);
  const catchUp = p.active && p.diff < 0 ? Math.min(-p.diff, remaining) : 0;
  const chips = [
    p.active && !p.done && installment > 0 ? { label: `Cuota del plan · ${moneyShort(installment)}`, value: installment } : null,
    catchUp > 0 && catchUp !== installment ? { label: `Ponerme al día · ${moneyShort(catchUp)}`, value: catchUp } : null,
    remaining > 0 ? { label: `Lo que falta · ${moneyShort(remaining)}`, value: remaining } : null,
  ].filter(Boolean);
  const root = openSheet(`
    ${sheetHeader(`Abonar a ${item.name}`)}
    <form class="form-grid" novalidate>
      <p class="muted small">Llevas ${esc(money(item.savedAmount))} de ${esc(money(item.price))}. Solo aparta dinero: no registra un gasto.</p>
      <label class="field"><span>¿Cuánto apartas?</span>${moneyInputHtml({ name: 'amount' })}</label>
      ${chips.length ? `<div class="chips">${chips.map((c) => `<button type="button" class="chip" data-amount="${c.value}">${esc(c.label)}</button>`).join('')}</div>` : ''}
      <p class="errors" role="alert"></p>
      <div class="btn-row end sheet-actions"><button type="submit" class="btn primary grow">Abonar</button></div>
    </form>`);
  const form = root.querySelector('form');
  const input = form.elements.amount;
  bindMoneyInput(input);
  root.querySelectorAll('[data-amount]').forEach((b) => b.addEventListener('click', () => {
    input.value = number(Number(b.dataset.amount));
    input.focus();
  }));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const amount = parseMoney(input.value);
    if (!(amount > 0)) { root.querySelector('.errors').textContent = 'Escribe un monto mayor que 0.'; return; }
    const cur = (await store.get('wishlist', item.id)) || item;
    const saved = cur.savedAmount + amount;
    await store.put('wishlist', createWishItem({ ...cur, savedAmount: saved }));
    closeSheet();
    toast(saved >= cur.price ? `¡Completaste ${cur.name}! Ya tienes ${money(saved)}` : `Abonaste ${money(amount)} a ${cur.name}`, {
      actionLabel: 'Deshacer', onAction: () => store.put('wishlist', cur),
    });
  });
  input.focus();
}

/* ---------- Plan de ahorro (calculadora) ---------- */

function planSheet(item, ctx) {
  const remaining = Math.max(0, item.price - item.savedAmount);
  const current = wishPlan({ item, today: ctx.today });
  // Guardar crea el plan desde ahora: arranca este mes o después, con lo ahorrado hoy como base.
  const starts = Array.from({ length: PLAN_START_OPTIONS }, (_, i) => addMonths(ctx.thisMonth, i));
  let start = current.active && current.startMonth >= ctx.thisMonth ? current.startMonth : ctx.thisMonth;
  if (!starts.includes(start)) starts.push(start);
  let monthly = current.active ? current.monthly : 0;
  const monthsFor = (m) => (m > 0 && remaining > 0 ? Math.ceil(remaining / m) : '');

  const root = openSheet(`
    ${sheetHeader('Plan de ahorro')}
    <form class="form-grid plan-form" novalidate>
      <div class="plan-summary">
        <strong>${esc(item.name)}</strong>
        <dl class="kv-list compact">
          <div class="kv"><dt>Precio</dt><dd class="num">${esc(money(item.price))}</dd></div>
          <div class="kv"><dt>Ahorrado</dt><dd class="num">${esc(money(item.savedAmount))}</dd></div>
          <div class="kv total"><dt>Te falta</dt><dd class="num">${esc(money(remaining))}</dd></div>
        </dl>
      </div>
      <div class="form-grid cols-2">
        <label class="field"><span>Ahorro mensual</span>${moneyInputHtml({ name: 'monthly', value: monthly })}</label>
        <label class="field"><span>Meses</span><input class="input num" type="number" inputmode="numeric" min="1" max="${MAX_PLAN_MONTHS}" step="1" name="months" value="${monthsFor(monthly)}" placeholder="0"></label>
      </div>
      <label class="field"><span>Empieza en</span>
        <select class="input" name="start">${starts.map((m) => `<option value="${m}" ${m === start ? 'selected' : ''}>${esc(monthLabel(m))}</option>`).join('')}</select></label>
      ${current.active ? '<p class="hint">Al guardar, el plan se recalcula desde el mes de inicio con lo que llevas ahorrado hoy.</p>' : ''}
      <div class="plan-result" aria-live="polite"></div>
      <p class="errors" role="alert"></p>
      <div class="btn-row end sheet-actions">
        ${current.active ? '<button type="button" class="btn ghost danger" data-remove-plan>Quitar plan</button>' : ''}
        <button type="submit" class="btn primary grow">Guardar plan</button>
      </div>
    </form>`);

  const form = root.querySelector('form');
  const monthlyEl = form.elements.monthly;
  const monthsEl = form.elements.months;
  const result = root.querySelector('.plan-result');
  const errorsEl = root.querySelector('.errors');
  bindMoneyInput(monthlyEl);

  const tooLong = () => remaining > 0 && monthly > 0 && Math.ceil(remaining / monthly) > MAX_PLAN_MONTHS;
  const paint = () => {
    errorsEl.textContent = '';
    if (remaining === 0) { result.innerHTML = '<p class="plan-eta good">Ya tienes ahorrado el precio completo.</p>'; return; }
    if (!(monthly > 0)) { result.innerHTML = '<p class="hint">Escribe cuánto puedes ahorrar al mes o en cuántos meses quieres comprarlo.</p>'; return; }
    if (tooLong()) { result.innerHTML = '<p class="hint bad">Con ese ahorro tardarías más de 50 años: sube la cuota.</p>'; return; }
    const draft = { ...item, planMonthly: monthly, planStartMonth: start, planBaseSaved: item.savedAmount };
    const p = wishPlan({ item: draft, today: ctx.today });
    const rows = p.schedule.slice(0, PLAN_TABLE_ROWS);
    const rest = p.schedule.length - rows.length;
    result.innerHTML = `
      <p class="plan-eta">Lo compras en <strong>${esc(monthLabel(p.etaMonth))}</strong>
        <span class="muted small">· ${p.monthsNeeded} ${p.monthsNeeded === 1 ? 'mes' : 'meses'}</span></p>
      <div class="table-wrap"><table class="table plan-table">
        <thead><tr><th>Mes</th><th class="r">Abono</th><th class="r">Acumulado</th></tr></thead>
        <tbody>${rows.map((r) => `<tr><td>${esc(mShort(r.month))}</td><td class="r">${esc(money(r.amount))}</td><td class="r">${esc(money(r.cumulative))}</td></tr>`).join('')}</tbody>
        ${rest > 0 ? `<tfoot><tr><td colspan="3" class="muted small">… y ${rest} ${rest === 1 ? 'mes' : 'meses'} más hasta ${esc(mShort(p.etaMonth))} (${esc(money(item.price))} en total).</td></tr></tfoot>` : ''}
      </table></div>`;
  };

  monthlyEl.addEventListener('input', () => {
    monthly = parseMoney(monthlyEl.value);
    monthsEl.value = monthsFor(monthly);
    paint();
  });
  monthsEl.addEventListener('input', () => {
    const n = Math.min(MAX_PLAN_MONTHS, Math.round(Number(monthsEl.value) || 0));
    monthly = n > 0 && remaining > 0 ? Math.ceil(remaining / n / PLAN_ROUND) * PLAN_ROUND : 0;
    monthlyEl.value = monthly ? number(monthly) : '';
    paint();
  });
  form.elements.start.addEventListener('change', () => { start = form.elements.start.value; paint(); });
  paint();

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!(monthly > 0)) { errorsEl.textContent = 'Escribe el ahorro mensual (mayor que 0).'; return; }
    if (tooLong()) { errorsEl.textContent = 'Con ese ahorro tardarías más de 50 años: sube la cuota.'; return; }
    const cur = (await store.get('wishlist', item.id)) || item;
    await store.put('wishlist', createWishItem({ ...cur, planMonthly: monthly, planStartMonth: start, planBaseSaved: cur.savedAmount }));
    closeSheet();
    toast('Plan de ahorro guardado ✓');
  });
  root.querySelector('[data-remove-plan]')?.addEventListener('click', async () => {
    const cur = (await store.get('wishlist', item.id)) || item;
    await store.put('wishlist', createWishItem({ ...cur, planMonthly: 0, planStartMonth: null, planBaseSaved: 0 }));
    closeSheet();
    toast('Plan quitado', { actionLabel: 'Deshacer', onAction: () => store.put('wishlist', cur) });
  });
  monthlyEl.focus();
}
