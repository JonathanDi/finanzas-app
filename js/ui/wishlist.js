// Vista Deseos: lista de cosas que quiero comprarme, ahorro por ítem y plan de compra.

import * as store from '../store.js';
import { createWishItem, validateWishItem } from '../model.js';
import { wishlistPlan, averageMonthlyNet } from '../analytics.js';
import { esc, money, moneyShort, monthLabel, pct } from '../format.js';
import {
  emptyState, meter, openSheet, closeSheet, sheetHeader, toast, confirmDialog,
  moneyInputHtml, bindMoneyInput, parseMoney,
} from './components.js';

const PRIORITY = { 1: 'Alta', 2: 'Media', 3: 'Baja' };
const STATUS = { pending: 'Pendiente', bought: 'Comprado', discarded: 'Descartado' };

/** Capacidad mensual: ahorro real promedio (3 meses) o, si no hay, el ahorro planeado. */
function savingsCapacity(ctx) {
  const avg = averageMonthlyNet({ transactions: ctx.transactions, endMonth: ctx.thisMonth, months: 3 });
  if (avg > 0) return { value: avg, source: 'tu ahorro promedio de los últimos 3 meses' };
  const income = Number(ctx.settings.monthlyIncomeExpected) || 0;
  const budget = ctx.budgets.filter((b) => b.month === ctx.thisMonth).reduce((n, b) => n + b.amount, 0);
  if (income > budget) return { value: income - budget, source: 'tu ahorro planeado (ingreso esperado − presupuesto)' };
  return { value: 0, source: null, avg };
}

export function render(el, ctx) {
  const cap = savingsCapacity(ctx);
  const plan = wishlistPlan({ wishlist: ctx.wishlist, monthlySavingsCapacity: cap.value, availableNow: 0, fromMonth: ctx.thisMonth });
  const closed = ctx.wishlist.filter((w) => w.status !== 'pending').sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const pendingTotal = plan.reduce((n, w) => n + w.remaining, 0);
  const unpriced = plan.filter((w) => w.needsPrice).length;

  // Envoltura propia: #view persiste entre renders y no debe acumular listeners.
  el.innerHTML = `<div class="wish-view">
    <div class="view-head">
      <h1>Deseos</h1>
      <button type="button" class="btn primary" data-new>+ Agregar deseo</button>
    </div>
    ${plan.length ? `<section class="card" style="margin-bottom:12px">
      <div class="kv"><span>Te falta ahorrar</span><strong class="num">${esc(money(pendingTotal))}</strong></div>
      ${unpriced ? `<div class="kv"><span>Sin precio</span><span class="no-price">${unpriced} ${unpriced === 1 ? 'deseo' : 'deseos'}</span></div>` : ''}
      <div class="kv"><span>Capacidad de ahorro mensual</span><strong class="num">${cap.value > 0 ? esc(money(cap.value)) : '—'}</strong></div>
      <p class="hint" style="margin-top:6px">${cap.source
    ? `Calculada con ${esc(cap.source)}.`
    : `Tu neto promedio es ${esc(money(cap.avg))}/mes: registra ingresos o define tu ingreso esperado en Presupuesto para estimar plazos.`}</p>
    </section>` : ''}
    ${plan.length
    ? `<div class="wish-grid">${plan.map((w) => card(w)).join('')}</div>`
    : `<div class="card">${emptyState('🎁', 'Tu lista de deseos está vacía. Agrega lo que quieres comprarte y te diremos cuándo podrías hacerlo.')}</div>`}
    ${closed.length ? `<h2 class="section-title">Comprados y descartados</h2>
      <div class="wish-grid">${closed.map((w) => card(w)).join('')}</div>` : ''}
    </div>`;

  el.querySelector('[data-new]').addEventListener('click', () => editSheet(null));
  el.querySelector('.wish-view').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-wish]');
    if (!btn) return;
    const item = ctx.wishlist.find((w) => w.id === btn.dataset.wish);
    if (!item) return;
    if (btn.dataset.act === 'edit') editSheet(item);
    else if (btn.dataset.act === 'bought') markBought(item, ctx);
    else if (btn.dataset.act === 'reopen') {
      await store.put('wishlist', { ...item, status: 'pending' });
    }
  });
}

function planLine(w) {
  if (w.status !== 'pending') return '';
  if (w.needsPrice) return '';
  if (w.monthsToAfford === 0) return '<p class="plan-line good">¡Ya lo tienes ahorrado!</p>';
  if (w.monthsToAfford == null) return '<p class="plan-line">Sin capacidad de ahorro para estimar el plazo.</p>';
  return `<p class="plan-line">≈ ${w.monthsToAfford} ${w.monthsToAfford === 1 ? 'mes' : 'meses'}${w.etaMonth ? ` · podrías comprarlo en <strong>${esc(monthLabel(w.etaMonth))}</strong>` : ''}</p>`;
}

function card(w) {
  const done = w.status !== 'pending';
  const ratio = w.price ? w.savedAmount / w.price : 0;
  const safeLink = /^https?:\/\//i.test(w.link || '') ? w.link : '';
  return `<article class="card wish-card ${done ? 'done' : ''}">
    <div class="wish-top">
      <div>
        <div class="wish-name">${esc(w.name)}</div>
        ${done ? `<span class="muted small">${esc(STATUS[w.status])}</span>` : ''}
      </div>
      <span class="prio p${w.priority}">${esc(PRIORITY[w.priority] || 'Media')}</span>
    </div>
    ${w.price
    ? `<div class="wish-price num">${esc(money(w.price))}</div>
       ${done ? '' : `${meter(ratio, ratio >= 1 ? 'good' : 'ok', `Ahorrado ${pct(ratio)}`)}
       <div class="small muted">Ahorrado ${esc(moneyShort(w.savedAmount))} · ${esc(pct(Math.min(1, ratio)))}</div>`}`
    : `<button type="button" class="btn small no-price" data-wish="${esc(w.id)}" data-act="edit">Ponle precio</button>`}
    ${planLine(w)}
    ${w.targetDate ? `<div class="small muted">Meta: ${esc(w.targetDate)}</div>` : ''}
    ${w.notes ? `<p class="small">${esc(w.notes)}</p>` : ''}
    <div class="btn-row">
      <button type="button" class="btn small" data-wish="${esc(w.id)}" data-act="edit">Editar</button>
      ${done
    ? `<button type="button" class="btn small ghost" data-wish="${esc(w.id)}" data-act="reopen">Volver a pendiente</button>`
    : `<button type="button" class="btn small" data-wish="${esc(w.id)}" data-act="bought">Lo compré</button>`}
      ${safeLink ? `<a class="btn small ghost" href="${esc(safeLink)}" target="_blank" rel="noopener noreferrer">Ver enlace ↗</a>` : ''}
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
      <div class="btn-row end">
        ${item ? '<button type="button" class="btn danger" data-delete>Eliminar</button>' : ''}
        <button type="submit" class="btn primary">Guardar</button>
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
  root.querySelector('[data-delete]')?.addEventListener('click', async () => {
    if (!(await confirmDialog({ title: `¿Eliminar "${w.name}"?`, ok: 'Eliminar', danger: true }))) return;
    await store.remove('wishlist', w.id);
    closeSheet();
    toast('Deseo eliminado', { actionLabel: 'Deshacer', onAction: () => store.put('wishlist', { ...w, deleted: false }) });
  });
  root.querySelector('input[name="name"]').focus();
}
