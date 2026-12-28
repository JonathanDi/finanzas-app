// Vista Análisis: tendencia 6 meses, matriz categoría×mes, patrón semanal, gasto diario,
// mayores gastos y gasto sin presupuesto.

import { monthlyTrend, categoryMonthlyMatrix, weekdayPattern, dailySeries, usdFeesMonthly, healthMetrics, liquidity, openingsFromSettings } from '../analytics.js';
import { esc, money, moneyShort, monthLabel, pct, usd } from '../format.js';
import { viewHead, emptyState, meter, txItem } from './components.js';
import { summarize } from './home.js';
import { openRecategorize, openMonthClose, otherGroups } from './tools.js';
import { trendChart, weekdayChart, dailyBarsChart } from './charts.js';

const MONTHS = 6;

export function render(el, ctx) {
  const s = summarize(ctx);
  const trend = monthlyTrend({ transactions: ctx.transactions, endMonth: ctx.month, months: MONTHS });
  const matrix = categoryMonthlyMatrix({ transactions: ctx.transactions, categories: ctx.categories, endMonth: ctx.month, months: MONTHS });
  const weekdays = weekdayPattern({ transactions: ctx.transactions, month: ctx.month });
  const daily = dailySeries({ transactions: ctx.transactions, budgets: ctx.budgets, planned: ctx.planned, month: ctx.month });
  const fees = usdFeesMonthly({ moves: ctx.usd, transactions: ctx.transactions, endMonth: ctx.month, months: MONTHS });
  const hasTrend = trend.some((m) => m.income || m.expense);
  const liquid = liquidity({ transactions: ctx.transactions, usd: ctx.usd, loans: ctx.loans, openings: openingsFromSettings(ctx.settings), today: ctx.today });
  const health = healthMetrics({ transactions: ctx.transactions, categories: ctx.categories, month: ctx.month, liquid });

  el.innerHTML = `
    ${viewHead('Análisis')}
    <div class="btn-row">
      <button type="button" class="btn small" data-close-month>Cierre de ${esc(monthLabel(ctx.month))}</button>
      <button type="button" class="btn small ghost" data-others>Ordenar «Otros» (${otherGroups(ctx.transactions).length})</button>
    </div>
    ${healthTiles(health, ctx)}
    <div class="dash">
      <section class="card span-7" aria-labelledby="trend-title">
        <div class="card-head"><h2 id="trend-title">Ingresos y gastos</h2><span class="small muted">${MONTHS} meses</span></div>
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
        <div class="card-head"><h2 id="wd-title">Por día de la semana</h2><span class="small muted">${esc(monthLabel(ctx.month))}</span></div>
        ${s.expense ? `<div class="chart-box"><canvas id="chart-weekday" role="img" aria-label="Gasto por día de la semana"></canvas></div>
          <p class="hint" style="margin-top:8px">${esc(weekdayInsight(weekdays))}</p>` : emptyState('🗓️', 'Aún no hay movimientos este mes')}
      </section>
      <section class="card span-12" aria-labelledby="hm-title">
        <div class="card-head"><h2 id="hm-title">Categorías × mes</h2><span class="small muted scroll-hint">Desliza →</span></div>
        ${matrix.rows.length ? heatmap(matrix) : emptyState('🧮', 'Aún no hay gastos en estos meses')}
      </section>
      <section class="card span-12" aria-labelledby="daily-title">
        <div class="card-head"><h2 id="daily-title">Gasto diario</h2>
          ${s.expense ? `<span class="small muted">Promedio ${esc(moneyShort(s.dailyAvgExpense))}/día</span>` : ''}</div>
        ${s.expense ? '<div class="chart-box short"><canvas id="chart-daily" role="img" aria-label="Gasto por día del mes"></canvas></div>' : emptyState('📅', 'Aún no hay movimientos este mes')}
      </section>
      <section class="card span-12" aria-labelledby="fees-title">
        <div class="card-head"><h2 id="fees-title">Fees de OnTop</h2><span class="small muted">${MONTHS} meses</span></div>
        ${feesCard(fees, ctx.month)}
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
  el.querySelector('[data-close-month]').addEventListener('click', () => openMonthClose(ctx));
  el.querySelector('[data-others]').addEventListener('click', () => openRecategorize(ctx));

  // El mapa de calor arranca mostrando los meses más recientes (a la derecha).
  const hm = el.querySelector('.heatmap-wrap');
  if (hm) hm.scrollLeft = hm.scrollWidth;
  if (hasTrend) trendChart(el.querySelector('#chart-trend'), trend);
  if (s.expense) {
    weekdayChart(el.querySelector('#chart-weekday'), weekdays);
    dailyBarsChart(el.querySelector('#chart-daily'), daily);
  }
}

function trendTable(trend) {
  return `<details class="disclosure"><summary>Ver tabla</summary>
    <div class="table-wrap"><table class="table">
      <thead><tr><th>Mes</th><th class="r">Ingresos</th><th class="r">Gastos</th><th class="r">Neto</th><th class="r">Ahorro</th></tr></thead>
      <tbody>${trend.map((m) => `<tr>
        <td>${esc(monthLabel(m.month))}</td><td class="r">${esc(money(m.income))}</td><td class="r">${esc(money(m.expense))}</td>
        <td class="r ${m.net < 0 ? 'bad' : ''}">${esc(money(m.net))}</td><td class="r">${esc(pct(m.savingsRate))}</td></tr>`).join('')}
      </tbody></table></div></details>`;
}

/** Tasa de ahorro, meses de supervivencia y la categoría que más subió. */
function healthTiles(h, ctx) {
  const goal = Number(ctx.settings.savingsGoalPct) || 0;
  const rate = h.savingsRate;
  const rateCls = rate == null ? '' : rate * 100 >= goal ? 'good' : 'bad';
  const runway = h.runwayMonths;
  const runCls = runway == null ? '' : runway >= 6 ? 'good' : runway >= 3 ? 'warn' : 'bad';
  const t = h.topChange;
  return `<section class="kpis health-kpis" aria-label="Indicadores de salud financiera">
    <div class="kpi"><div class="label">Tasa de ahorro</div>
      <div class="value ${rateCls}">${rate == null ? '—' : esc(pct(rate, 1))}</div>
      <div class="sub">${rate == null ? 'Sin ingresos este mes' : `Meta ${goal} % · (ingresos − gastos) / ingresos`}</div></div>
    <div class="kpi"><div class="label">Meses de supervivencia</div>
      <div class="value ${runCls}">${runway == null ? '—' : `${esc(runway.toLocaleString('es-CO', { maximumFractionDigits: 1 }))} <small>meses</small>`}</div>
      <div class="sub">${runway == null ? 'Aún sin gastos para estimarlo' : `${esc(money(Math.max(0, h.avgMonthlyExpense)))}/mes de gasto promedio`}${Object.values(openingsFromSettings(ctx.settings)).some((v) => Number(v) > 0) ? '' : ' · <a href="#/ajustes">define tu saldo inicial</a>'}</div></div>
    <div class="kpi"><div class="label">Categoría que más subió</div>
      <div class="value">${t ? `${esc(t.icon)} ${esc(t.name)}` : '—'}</div>
      <div class="sub ${t ? 'bad' : ''}">${t ? `▲ ${esc(pct(t.pct))} vs. mes anterior (+${esc(moneyShort(t.delta))})` : 'Sin alzas relevantes frente al mes anterior'}</div></div>
  </section>`;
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
  return `<div class="table-wrap heatmap-wrap" tabindex="0" role="region" aria-label="Tabla categorías por mes"><table class="table heatmap">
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

function feesCard(fees, month) {
  const total = fees.reduce((n, f) => n + f.feeCop, 0);
  if (!total) return emptyState('💸', 'Aún no registras fees de OnTop en estos meses. Se anotan al convertir o sacar dólares.');
  const cur = fees.find((f) => f.month === month);
  const avg = total / fees.length;
  const max = Math.max(...fees.map((f) => f.feeCop), 1);
  return `<p class="card-sub">Este mes: <strong>${esc(money(cur?.feeCop || 0))}</strong>${cur?.feeCents ? ` (${esc(usd(cur.feeCents))})` : ''}
    · Promedio mensual: <strong>${esc(money(avg))}</strong> · Total ${MONTHS} meses: <strong>${esc(money(total))}</strong></p>
    <ul class="hbar-list">${fees.map((f) => `
      <li><span>${esc(monthLabel(f.month))}${f.feeCents ? ` <span class="muted small">· ${esc(usd(f.feeCents))}</span>` : ''}</span>
        <strong class="num">${esc(money(f.feeCop))}</strong>
        ${meter(f.feeCop / max, 'ok', `${monthLabel(f.month)}: ${money(f.feeCop)}`)}</li>`).join('')}
    </ul>`;
}
