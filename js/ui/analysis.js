// Vista Análisis: tendencia 6 meses, matriz categoría×mes, patrón semanal, gasto diario,
// mayores gastos y gasto sin presupuesto.

import { monthlyTrend, categoryMonthlyMatrix, weekdayPattern, dailySeries } from '../analytics.js';
import { esc, money, moneyShort, monthLabel, pct } from '../format.js';
import { monthNav, emptyState, meter, txItem } from './components.js';
import { summarize } from './home.js';
import { trendChart, weekdayChart, dailyBarsChart } from './charts.js';

const MONTHS = 6;

export function render(el, ctx) {
  const s = summarize(ctx);
  const trend = monthlyTrend({ transactions: ctx.transactions, endMonth: ctx.month, months: MONTHS });
  const matrix = categoryMonthlyMatrix({ transactions: ctx.transactions, categories: ctx.categories, endMonth: ctx.month, months: MONTHS });
  const weekdays = weekdayPattern({ transactions: ctx.transactions, month: ctx.month });
  const daily = dailySeries({ transactions: ctx.transactions, budgets: ctx.budgets, month: ctx.month });
  const hasTrend = trend.some((m) => m.income || m.expense);

  el.innerHTML = `
    <div class="view-head">
      <h1>Análisis</h1>
      ${monthNav(ctx.month, ctx.maxMonth)}
    </div>
    <div class="dash">
      <section class="card span-7" aria-labelledby="trend-title">
        <div class="card-head"><h2 id="trend-title">Ingresos vs. gastos · ${MONTHS} meses</h2></div>
        ${hasTrend ? `
          <div class="legend">
            <span><i class="sq" style="background:var(--s3)"></i>Ingresos</span>
            <span><i class="sq" style="background:var(--s2)"></i>Gastos</span>
            <span><i style="background:var(--s1)"></i>Neto</span>
          </div>
          <div class="chart-box"><canvas id="chart-trend" role="img" aria-label="Ingresos, gastos y neto por mes"></canvas></div>
          ${trendTable(trend)}` : emptyState('📉', 'Aún no hay movimientos en estos meses')}
      </section>
      <section class="card span-5" aria-labelledby="wd-title">
        <div class="card-head"><h2 id="wd-title">Gasto por día de la semana</h2></div>
        <p class="card-sub">${esc(monthLabel(ctx.month))}</p>
        ${s.expense ? `<div class="chart-box"><canvas id="chart-weekday" role="img" aria-label="Gasto por día de la semana"></canvas></div>
          <p class="hint" style="margin-top:8px">${esc(weekdayInsight(weekdays))}</p>` : emptyState('🗓️', 'Aún no hay movimientos este mes')}
      </section>
      <section class="card span-12" aria-labelledby="hm-title">
        <div class="card-head"><h2 id="hm-title">Categorías × mes</h2></div>
        ${matrix.rows.length ? heatmap(matrix) : emptyState('🧮', 'Aún no hay gastos en estos meses')}
      </section>
      <section class="card span-12" aria-labelledby="daily-title">
        <div class="card-head"><h2 id="daily-title">Gasto diario · ${esc(monthLabel(ctx.month))}</h2>
          ${s.expense ? `<span class="small muted">Promedio ${esc(moneyShort(s.dailyAvgExpense))}/día</span>` : ''}</div>
        ${s.expense ? '<div class="chart-box short"><canvas id="chart-daily" role="img" aria-label="Gasto por día del mes"></canvas></div>' : emptyState('📅', 'Aún no hay movimientos este mes')}
      </section>
      <section class="card span-6" aria-labelledby="top-title">
        <div class="card-head"><h2 id="top-title">Mayores gastos</h2></div>
        ${s.topExpenses.length
    ? `<ul class="tx-list">${s.topExpenses.map((t) => txItem(t, ctx.catMap.get(t.categoryId), { showDate: true })).join('')}</ul>`
    : emptyState('🧾', 'Aún no hay movimientos este mes')}
      </section>
      <section class="card span-6" aria-labelledby="unb-title">
        <div class="card-head"><h2 id="unb-title">Gasto sin presupuesto</h2>
          ${s.unbudgetedSpent ? `<strong class="num">${esc(money(s.unbudgetedSpent))}</strong>` : ''}</div>
        ${unbudgeted(s)}
      </section>
    </div>`;

  if (hasTrend) trendChart(el.querySelector('#chart-trend'), trend);
  if (s.expense) {
    weekdayChart(el.querySelector('#chart-weekday'), weekdays);
    dailyBarsChart(el.querySelector('#chart-daily'), daily);
  }
}

function trendTable(trend) {
  return `<details style="margin-top:10px"><summary class="small muted">Ver tabla</summary>
    <div class="table-wrap"><table class="table">
      <thead><tr><th>Mes</th><th class="r">Ingresos</th><th class="r">Gastos</th><th class="r">Neto</th><th class="r">Ahorro</th></tr></thead>
      <tbody>${trend.map((m) => `<tr>
        <td>${esc(monthLabel(m.month))}</td><td class="r">${esc(money(m.income))}</td><td class="r">${esc(money(m.expense))}</td>
        <td class="r ${m.net < 0 ? 'bad' : ''}">${esc(money(m.net))}</td><td class="r">${esc(pct(m.savingsRate))}</td></tr>`).join('')}
      </tbody></table></div></details>`;
}

function weekdayInsight(weekdays) {
  const top = [...weekdays].sort((a, b) => b.total - a.total)[0];
  const total = weekdays.reduce((n, d) => n + d.total, 0);
  return `El día de más gasto es ${top.label} (${pct(top.total / total)} del mes, ${top.count} movimientos).`;
}

/** Tabla con intensidad secuencial (un solo tono) por celda. */
function heatmap({ months, rows }) {
  const max = Math.max(...rows.flatMap((r) => r.values), 1);
  const colTotals = months.map((_, i) => rows.reduce((n, r) => n + r.values[i], 0));
  const cell = (v) => {
    if (!v) return '<td class="cell muted">·</td>';
    const k = Math.round(12 + (v / max) * 88);
    return `<td class="cell ${k > 55 ? 'dark' : ''}" style="background:color-mix(in srgb, var(--seq-1) ${k}%, var(--seq-0))" title="${esc(money(v))}">${esc(moneyShort(v))}</td>`;
  };
  return `<div class="table-wrap"><table class="table heatmap">
    <thead><tr><th>Categoría</th>${months.map((m) => `<th class="r">${esc(monthLabel(m, true))}</th>`).join('')}<th class="r">Total</th></tr></thead>
    <tbody>${rows.map((r) => `<tr>
      <td class="name"><span class="swatch" style="background:${esc(r.color)}"></span>${esc(r.name)}</td>
      ${r.values.map(cell).join('')}
      <td class="r"><strong>${esc(moneyShort(r.values.reduce((a, b) => a + b, 0)))}</strong></td></tr>`).join('')}
    </tbody>
    <tfoot><tr><td>Total</td>${colTotals.map((v) => `<td class="r">${esc(moneyShort(v))}</td>`).join('')}
      <td class="r">${esc(moneyShort(colTotals.reduce((a, b) => a + b, 0)))}</td></tr></tfoot>
  </table></div>`;
}

function unbudgeted(s) {
  const items = s.byCategory.filter((c) => c.status === 'unbudgeted');
  if (!items.length) return emptyState('✅', 'Todo tu gasto de este mes está presupuestado');
  const max = items[0].spent;
  return `<p class="card-sub">${esc(pct(s.unbudgetedSpent / s.expense))} del gasto del mes no tenía presupuesto.</p>
    <ul class="hbar-list">${items.map((c) => `
      <li><span><span aria-hidden="true">${esc(c.icon)}</span> ${esc(c.name)} <span class="muted small">· ${c.count} mov.</span></span>
        <strong class="num">${esc(money(c.spent))}</strong>
        ${meter(c.spent / max, 'unbudgeted', `${c.name}: ${money(c.spent)}`)}</li>`).join('')}
    </ul>
    <p class="hint" style="margin-top:12px"><a href="#/presupuesto">Asignarles presupuesto →</a></p>`;
}
