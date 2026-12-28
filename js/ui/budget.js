// Vista Presupuesto: montos editables por categoría (lista que no se desborda en el celular), gasto
// real, copia del mes anterior y plan del mes (ingreso esperado, deseos y ahorro planeado).

import * as store from '../store.js';
import { TX, createBudget, createPlanned, validatePlanned } from '../model.js';
import { previousMonth, wishPlansSummary, budgetsByCategory } from '../analytics.js';
import { esc, money, moneyShort, pct, monthLabel, addMonths, MONTHS } from '../format.js';
import {
  viewHead, meter, statusTag, catIcon, moneyInputHtml, bindMoneyInput, parseMoney, toast, confirmDialog, autoSave,
  openSheet, closeSheet, sheetHeader,
} from './components.js';
import { summarize } from './home.js';

let showUnused = false;   // se conserva entre renders

export function render(el, ctx) {
  const s = summarize(ctx);
  const spent = new Map(s.byCategory.map((c) => [c.categoryId, c]));
  const budgetOf = new Map(ctx.budgets.filter((b) => b.month === ctx.month).map((b) => [b.categoryId, b]));
  const cats = ctx.categories.filter((c) => c.type === TX.EXPENSE);
  const plan = budgetsByCategory({ budgets: ctx.budgets, planned: ctx.planned, month: ctx.month });
  const total = s.budgetTotal;   // mensual + solo este mes: el mismo total de Inicio y las alertas
  const once = ctx.planned.filter((p) => p.month === ctx.month).sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));
  const onceTotal = once.reduce((n, p) => n + p.amount, 0);
  const income = Number(ctx.settings.monthlyIncomeExpected) || 0;
  // Lo apartado cada mes para planes de ahorro de deseos sale del ahorro planeado.
  const wishMonthly = wishPlansSummary(ctx.wishlist, { month: ctx.month, today: ctx.today }).totalMonthly;
  const planned = income - total - wishMonthly;
  const goal = Number(ctx.settings.savingsGoalPct) || 0;
  const prevName = MONTHS[Number(previousMonth(ctx.month).slice(5, 7)) - 1];
  const usedTotal = total ? s.expense / total : null;
  // Sin monto este mes (aunque tengan gasto): recogidas al final. Si no queda ninguna a la vista (mes por armar), van todas.
  const inUse = (c) => (plan.get(c.id)?.total || 0) > 0;
  const shown = cats.some(inUse) ? cats.filter(inUse) : cats;
  const unused = cats.filter((c) => !shown.includes(c));
  const unusedSpent = unused.reduce((n, c) => n + (spent.get(c.id)?.spent || 0), 0);
  const rows = (list) => list.map((c) => row(c, plan.get(c.id), spent.get(c.id))).join('');

  el.innerHTML = `
    ${viewHead('Presupuesto')}
    <div class="dash">
      <section class="card span-4 plan-card" aria-labelledby="plan-title">
        <div class="card-head"><h2 id="plan-title">Plan del mes</h2></div>
        <label class="field">
          <span>Ingreso esperado <small class="muted">(igual para todos los meses)</small></span>
          ${moneyInputHtml({ name: 'income', value: income, attrs: 'data-focus-key="income"' })}
        </label>
        <dl class="kv-list">
          <div class="kv"><dt>Presupuestado</dt><dd class="num">${esc(money(total))}</dd></div>
          ${onceTotal ? `<div class="kv sub"><dt>De eso, solo este mes</dt><dd class="num">${esc(money(onceTotal))}</dd></div>` : ''}
          <div class="kv"><dt>Ahorro planeado para deseos</dt><dd class="num">${wishMonthly > 0 ? `<a href="#/deseos">${esc(money(wishMonthly))}</a>` : esc(money(0))}</dd></div>
          <div class="kv total"><dt>Ahorro planeado</dt><dd class="num ${income ? (planned >= 0 ? 'good' : 'bad') : ''}">${income ? `${esc(money(planned))} <small>${esc(pct(planned / income))}</small>` : '—'}</dd></div>
        </dl>
        <p class="hint">${income
    ? (planned / income * 100 >= goal ? `✓ Cumple tu meta de ahorro (${goal} %).` : `Para ahorrar el ${goal} %, presupuesto${wishMonthly > 0 ? ' + deseos' : ''} máx. ${esc(money(income * (1 - goal / 100)))}.`)
    : 'Escribe tu ingreso esperado para ver cuánto ahorrarías.'}</p>
      </section>
      <section class="card span-8 once-card" aria-labelledby="once-title">
        <div class="card-head"><h2 id="once-title">Solo este mes</h2>
          <button type="button" class="btn small" data-add-once>Agregar</button></div>
        ${once.length ? `<ul class="tx-list">${once.map((p) => onceRow(p, ctx.catMap.get(p.categoryId))).join('')}</ul>` : ''}
        <p class="hint">Gastos que solo harás en ${esc(monthLabel(ctx.month))}. Se suman al presupuesto de su categoría y no pasan a otros meses.${ctx.month < ctx.maxMonth ? ' Para planear otro mes, muévete con las flechas de arriba.' : ''}</p>
      </section>
      <section class="card span-8" aria-labelledby="bt-title">
        <div class="card-head">
          <h2 id="bt-title">Por categoría</h2>
          <button type="button" class="btn small ghost" data-copy>Copiar de ${esc(prevName)}</button>
        </div>
        <div class="b-total">
          <div class="b-total-top"><span>Gastado <strong class="num">${esc(money(s.expense))}</strong></span><span class="muted">de ${esc(money(total))}${total ? ` · ${esc(pct(usedTotal))}` : ''}</span></div>
          ${total ? meter(usedTotal, s.expense > total ? 'over' : 'ok', `Gastado ${pct(usedTotal)} del presupuesto`) : ''}
        </div>
        <ul class="b-list">${rows(shown)}</ul>
        ${unused.length ? `<details class="b-unused"${showUnused ? ' open' : ''}><summary>Ver sin presupuesto (${unused.length})${unusedSpent ? ` · ${esc(money(unusedSpent))} gastado` : ''}</summary><ul class="b-list">${rows(unused)}</ul></details>` : ''}
        <p class="hint">Se guarda solo mientras escribes.</p>
      </section>
    </div>`;

  // Guardado automático mientras se escribe y al minimizar la app (iOS no dispara 'change'): ver autoSave.
  el.querySelectorAll('input[data-cat]').forEach((input) => {
    bindMoneyInput(input);
    autoSave(input, () => store.put('budgets', createBudget({ month: ctx.month, categoryId: input.dataset.cat, amount: parseMoney(input.value) })));
  });

  const incomeInput = el.querySelector('input[name="income"]');
  bindMoneyInput(incomeInput);
  autoSave(incomeInput, () => store.setSetting('monthlyIncomeExpected', parseMoney(incomeInput.value)));

  el.querySelector('.once-card').addEventListener('click', (e) => {
    const b = e.target.closest('[data-once]');
    if (b) openPlanned(ctx, once.find((p) => p.id === b.dataset.once));
    else if (e.target.closest('[data-add-once]')) openPlanned(ctx);
  });

  el.querySelector('.b-unused')?.addEventListener('toggle', (e) => { showUnused = e.currentTarget.open; });
  el.querySelector('[data-copy]').addEventListener('click', () => copyPrevious(ctx, budgetOf));
}

function onceRow(p, cat) {
  return `<li><button type="button" class="tx-item" data-once="${esc(p.id)}">
    ${catIcon(cat)}
    <span class="tx-desc">${esc(p.name)}</span>
    <span class="tx-amt">${esc(money(p.amount))}</span>
    <span class="tx-meta">${esc(cat?.name || 'Sin categoría')}</span>
  </button></li>`;
}

/** Hoja para crear o editar un gasto de un solo mes. */
function openPlanned(ctx, item = null) {
  const p = item || { month: ctx.month, name: '', amount: 0, categoryId: '' };
  const first = p.month < ctx.thisMonth ? p.month : ctx.thisMonth;
  const months = [];
  for (let m = first; m <= ctx.maxMonth; m = addMonths(m, 1)) months.push(m);
  const cats = ctx.categories.filter((c) => c.type === TX.EXPENSE);
  if (p.categoryId && !cats.some((c) => c.id === p.categoryId)) cats.push(ctx.catMap.get(p.categoryId) || { id: p.categoryId, name: p.categoryId, icon: '' });
  const root = openSheet(`
    ${sheetHeader(item ? 'Editar gasto de un solo mes' : 'Gasto de un solo mes')}
    <form class="form-grid" novalidate>
      <label class="field"><span>Nombre</span><input class="input" name="name" autocomplete="off" enterkeyhint="next" placeholder="ej. Regalo de cumpleaños" value="${esc(p.name)}"></label>
      <label class="field"><span>Monto</span>${moneyInputHtml({ name: 'amount', value: p.amount })}</label>
      <label class="field"><span>Categoría</span><select class="input" name="categoryId">
        ${p.categoryId ? '' : '<option value="">Elige…</option>'}
        ${cats.map((c) => `<option value="${esc(c.id)}"${c.id === p.categoryId ? ' selected' : ''}>${esc(c.icon)} ${esc(c.name)}</option>`).join('')}</select></label>
      <label class="field"><span>Mes</span><select class="input" name="month">${months.map((m) => `<option value="${m}"${m === p.month ? ' selected' : ''}>${esc(monthLabel(m))}</option>`).join('')}</select></label>
      <p class="hint">Es un plan, no un gasto: cuando lo pagues, regístralo como siempre en esa categoría.</p>
      <p class="errors" role="alert"></p>
      <div class="btn-row end sheet-actions">
        ${item ? '<button type="button" class="btn ghost danger" data-delete>Eliminar</button>' : ''}
        <button type="submit" class="btn primary grow">Guardar</button>
      </div>
    </form>`);
  const form = root.querySelector('form');
  bindMoneyInput(form.elements.amount);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = form.elements;
    const rec = createPlanned({ ...(item || {}), name: f.name.value, amount: parseMoney(f.amount.value), categoryId: f.categoryId.value, month: f.month.value });
    const errors = validatePlanned(rec);
    if (!f.categoryId.value) errors.push('Elige una categoría.');
    if (errors.length) { root.querySelector('.errors').textContent = errors.join(' '); return; }
    await store.put('planned', rec);
    closeSheet();
    toast(`${rec.name} · ${money(rec.amount)} en ${monthLabel(rec.month)} ✓`, { actionLabel: 'Deshacer', onAction: () => (item ? store.put('planned', item) : store.remove('planned', rec.id)) });
  });
  root.querySelector('[data-delete]')?.addEventListener('click', async () => {
    await store.remove('planned', item.id);
    closeSheet();
    toast('Gasto planeado eliminado', { actionLabel: 'Deshacer', onAction: () => store.put('planned', { ...item, deleted: false }) });
  });
  form.elements.name.focus();
}

/** `b` = {base, once, total}: el campo edita lo mensual; el uso se compara con el total. */
function row(c, b, sc) {
  const { base = 0, once = 0, total: amount = 0 } = b || {};
  const extra = once ? `<span class="small muted b-once">${base ? '+ ' : ''}${esc(money(once))} solo este mes</span>` : '';
  const used = sc?.spent || 0;
  const ratio = amount ? used / amount : null;
  let usage = '';
  if (amount) {
    usage = `<div class="b-usage">${meter(ratio, sc?.status || 'ok', `${c.name}: ${pct(ratio)} del presupuesto`)}
      <span class="small muted num">${esc(moneyShort(used))} · ${esc(pct(ratio))}</span>${extra}</div>`;
  } else if (used) {
    usage = `<div class="b-usage"><span class="small muted">Gastado ${esc(money(used))} sin presupuesto</span></div>`;
  }
  return `<li class="b-row">
    ${catIcon(c)}
    <label class="b-name" for="b-${esc(c.id)}">${esc(c.name)}${sc && sc.status !== 'unbudgeted' ? statusTag(sc.status, sc.pct) : ''}</label>
    ${moneyInputHtml({ name: `b-${c.id}`, value: base, attrs: `id="b-${esc(c.id)}" data-cat="${esc(c.id)}" data-focus-key="budget:${esc(c.id)}"` })}
    ${usage}
  </li>`;
}

async function copyPrevious(ctx, budgetOf) {
  const prev = previousMonth(ctx.month);
  const source = ctx.budgets.filter((b) => b.month === prev && b.amount > 0);   // lo de "Solo este mes" vive aparte y no se copia
  if (!source.length) { toast(`${monthLabel(prev)} no tiene presupuesto para copiar.`); return; }
  if ([...budgetOf.values()].some((b) => b.amount > 0)) {
    const ok = await confirmDialog({
      title: 'Reemplazar presupuesto',
      message: `Se sobrescribirán los montos de ${monthLabel(ctx.month)} con los de ${monthLabel(prev)}. Lo de «Solo este mes» no cambia ni se copia.`,
      ok: 'Copiar',
    });
    if (!ok) return;
  }
  // Montos previos de las categorías que se van a sobrescribir, para poder deshacer.
  // "Reemplazar" es literal: las categorías sin monto en el mes anterior quedan en 0.
  const copied = new Map(source.map((b) => [b.categoryId, b.amount]));
  for (const [catId, b] of budgetOf) if (b.amount > 0 && !copied.has(catId)) copied.set(catId, 0);
  const before = [...copied.keys()].map((categoryId) => createBudget({ month: ctx.month, categoryId, amount: budgetOf.get(categoryId)?.amount || 0 }));
  await store.bulkPut('budgets', [...copied].map(([categoryId, amount]) => createBudget({ month: ctx.month, categoryId, amount })));
  toast(`Presupuesto copiado de ${monthLabel(prev)} ✓`, {
    actionLabel: 'Deshacer',
    onAction: () => store.bulkPut('budgets', before),
  });
}
