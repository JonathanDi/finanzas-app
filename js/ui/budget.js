// Vista Presupuesto: montos editables por categoría (lista que no se desborda en el celular), gasto
// real, copia del mes anterior y plan del mes (ingreso esperado, deseos y ahorro planeado).

import * as store from '../store.js';
import { TX, createBudget } from '../model.js';
import { previousMonth, wishPlansSummary } from '../analytics.js';
import { esc, money, moneyShort, pct, monthLabel, MONTHS } from '../format.js';
import {
  viewHead, meter, statusTag, catIcon, moneyInputHtml, bindMoneyInput, parseMoney, toast, confirmDialog, autoSave,
} from './components.js';
import { summarize } from './home.js';

export function render(el, ctx) {
  const s = summarize(ctx);
  const spent = new Map(s.byCategory.map((c) => [c.categoryId, c]));
  const budgetOf = new Map(ctx.budgets.filter((b) => b.month === ctx.month).map((b) => [b.categoryId, b]));
  const cats = ctx.categories.filter((c) => c.type === TX.EXPENSE);
  const total = cats.reduce((n, c) => n + (budgetOf.get(c.id)?.amount || 0), 0);
  const income = Number(ctx.settings.monthlyIncomeExpected) || 0;
  // Lo apartado cada mes para planes de ahorro de deseos sale del ahorro planeado.
  const wishMonthly = wishPlansSummary(ctx.wishlist, { month: ctx.month, today: ctx.today }).totalMonthly;
  const planned = income - total - wishMonthly;
  const goal = Number(ctx.settings.savingsGoalPct) || 0;
  const prevName = MONTHS[Number(previousMonth(ctx.month).slice(5, 7)) - 1];
  const usedTotal = total ? s.expense / total : null;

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
          <div class="kv"><dt>Ahorro planeado para deseos</dt><dd class="num">${wishMonthly > 0 ? `<a href="#/deseos">${esc(money(wishMonthly))}</a>` : esc(money(0))}</dd></div>
          <div class="kv total"><dt>Ahorro planeado</dt><dd class="num ${income ? (planned >= 0 ? 'good' : 'bad') : ''}">${income ? `${esc(money(planned))} <small>${esc(pct(planned / income))}</small>` : '—'}</dd></div>
        </dl>
        <p class="hint">${income
    ? (planned / income * 100 >= goal ? `✓ Cumple tu meta de ahorro (${goal} %).` : `Para ahorrar el ${goal} %, presupuesto${wishMonthly > 0 ? ' + deseos' : ''} máx. ${esc(money(income * (1 - goal / 100)))}.`)
    : 'Escribe tu ingreso esperado para ver cuánto ahorrarías.'}</p>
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
        <ul class="b-list">${cats.map((c) => row(c, budgetOf.get(c.id)?.amount || 0, spent.get(c.id))).join('')}</ul>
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

  el.querySelector('[data-copy]').addEventListener('click', () => copyPrevious(ctx, budgetOf));
}

function row(c, amount, sc) {
  const used = sc?.spent || 0;
  const ratio = amount ? used / amount : null;
  let usage = '';
  if (amount) {
    usage = `<div class="b-usage">${meter(ratio, sc?.status || 'ok', `${c.name}: ${pct(ratio)} del presupuesto`)}
      <span class="small muted num">${esc(moneyShort(used))} · ${esc(pct(ratio))}</span></div>`;
  } else if (used) {
    usage = `<div class="b-usage"><span class="small muted">Gastado ${esc(money(used))} sin presupuesto</span></div>`;
  }
  return `<li class="b-row">
    ${catIcon(c)}
    <label class="b-name" for="b-${esc(c.id)}">${esc(c.name)}${sc && sc.status !== 'unbudgeted' ? statusTag(sc.status, sc.pct) : ''}</label>
    ${moneyInputHtml({ name: `b-${c.id}`, value: amount, attrs: `id="b-${esc(c.id)}" data-cat="${esc(c.id)}" data-focus-key="budget:${esc(c.id)}"` })}
    ${usage}
  </li>`;
}

async function copyPrevious(ctx, budgetOf) {
  const prev = previousMonth(ctx.month);
  const source = ctx.budgets.filter((b) => b.month === prev && b.amount > 0);
  if (!source.length) { toast(`${monthLabel(prev)} no tiene presupuesto para copiar.`); return; }
  if ([...budgetOf.values()].some((b) => b.amount > 0)) {
    const ok = await confirmDialog({
      title: 'Reemplazar presupuesto',
      message: `Se sobrescribirán los montos de ${monthLabel(ctx.month)} con los de ${monthLabel(prev)}.`,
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
