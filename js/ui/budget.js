// Vista Presupuesto: montos editables por categoría, gasto real, copia del mes anterior y ahorro planeado.

import * as store from '../store.js';
import { TX, createBudget } from '../model.js';
import { previousMonth, wishPlansSummary } from '../analytics.js';
import { esc, money, pct, monthLabel } from '../format.js';
import {
  monthNav, meter, statusTag, catIcon, moneyInputHtml, bindMoneyInput, parseMoney, toast, confirmDialog, autoSave,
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

  el.innerHTML = `
    <div class="view-head">
      <h1>Presupuesto</h1>
      ${monthNav(ctx.month, ctx.maxMonth)}
    </div>
    <div class="dash">
      <section class="card span-8" aria-labelledby="bt-title">
        <div class="card-head">
          <h2 id="bt-title">Por categoría</h2>
          <button type="button" class="btn small" data-copy>Copiar presupuesto de ${esc(monthLabel(previousMonth(ctx.month)))}</button>
        </div>
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>Categoría</th><th class="r">Presupuesto</th><th class="r">Gastado</th><th style="width:28%">Uso</th></tr></thead>
            <tbody>${cats.map((c) => row(c, budgetOf.get(c.id)?.amount || 0, spent.get(c.id))).join('')}</tbody>
            <tfoot><tr>
              <td>Total</td><td class="r">${esc(money(total))}</td><td class="r">${esc(money(s.expense))}</td>
              <td>${total ? `${meter(s.expense / total, s.expense > total ? 'over' : 'ok')} <span class="small muted">${esc(pct(s.expense / total))}</span>` : ''}</td>
            </tr></tfoot>
          </table>
        </div>
        <p class="hint" style="margin-top:10px">Los cambios se guardan solos mientras escribes.</p>
      </section>
      <section class="card span-4" aria-labelledby="plan-title">
        <h2 id="plan-title">Plan del mes</h2>
        <label class="field" style="margin-top:12px">
          <span>Ingreso mensual esperado</span>
          ${moneyInputHtml({ name: 'income', value: income, attrs: 'data-focus-key="income"' })}
        </label>
        <div style="margin-top:12px">
          <div class="kv"><span>Presupuesto total</span><strong class="num">${esc(money(total))}</strong></div>
          ${wishMonthly > 0 ? `<div class="kv"><span>Ahorro planeado para deseos</span><a class="num" href="#/deseos">${esc(money(wishMonthly))}/mes</a></div>` : ''}
          <div class="kv"><span>Ahorro planeado${wishMonthly > 0 ? ' (después de deseos)' : ''}</span><strong class="num ${income ? (planned >= 0 ? 'good' : 'bad') : ''}">${income ? esc(money(planned)) : '—'}</strong></div>
          <div class="kv"><span>Tasa de ahorro planeada</span><span class="num">${income ? `${esc(pct(planned / income))} <span class="muted small">(meta ${goal} %)</span>` : '—'}</span></div>
        </div>
        <p class="hint" style="margin-top:10px">${income
    ? (planned / income * 100 >= goal ? 'Tu plan cumple la meta de ahorro.' : `Para ahorrar el ${goal} % el presupuesto${wishMonthly > 0 ? ' más los planes de deseos' : ''} debería ser como máximo ${esc(money(income * (1 - goal / 100)))}.`)
    : 'Escribe tu ingreso esperado para ver cuánto ahorrarías con este presupuesto.'}</p>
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
  return `<tr>
    <td><span class="cat-cell">${catIcon(c)}<span>${esc(c.name)}${sc ? statusTag(sc.status, sc.pct) : ''}</span></span></td>
    <td class="r">${moneyInputHtml({ name: `b-${c.id}`, value: amount, label: `Presupuesto ${c.name}`, attrs: `data-cat="${esc(c.id)}" data-focus-key="budget:${esc(c.id)}"` })}</td>
    <td class="r">${used ? esc(money(used)) : '<span class="muted">—</span>'}</td>
    <td>${amount ? `${meter(ratio, sc?.status || 'ok')} <span class="small muted">${esc(pct(ratio))}</span>` : ''}</td>
  </tr>`;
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
  await store.bulkPut('budgets', source.map((b) => createBudget({ month: ctx.month, categoryId: b.categoryId, amount: b.amount })));
  toast(`Presupuesto copiado de ${monthLabel(prev)} ✓`);
}
