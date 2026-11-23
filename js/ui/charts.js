// Gráficas con Chart.js (global `Chart`, vendorizado). Colores leídos de las variables CSS
// para respetar el tema; se destruyen y recrean en cada render.

import { money, moneyShort, monthLabel, parseDate } from '../format.js';

const live = new Set();

export function destroyCharts() {
  for (const c of live) c.destroy();
  live.clear();
}

function css(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

export function themeColors() {
  return {
    ink: css('--ink'), ink2: css('--ink-2'), muted: css('--muted'), surface: css('--surface'),
    grid: css('--grid'), axis: css('--axis'), line: css('--line'), ideal: css('--ideal'),
    s1: css('--s1'), s2: css('--s2'), s3: css('--s3'), s4: css('--s4'),
    good: css('--good'), danger: css('--danger'),
  };
}

/** '#rrggbb' + alfa (canvas no entiende color-mix). */
const withAlpha = (hex, a) => `${hex}${Math.round(a * 255).toString(16).padStart(2, '0')}`;

function baseOptions(t) {
  return {
    responsive: true,
    maintainAspectRatio: false,
    animation: { duration: 250 },
    layout: { padding: { top: 4, right: 4 } },
    plugins: {
      legend: { display: false },
      tooltip: {
        backgroundColor: t.surface, titleColor: t.ink, bodyColor: t.ink2, borderColor: t.axis, borderWidth: 1,
        padding: 10, cornerRadius: 8, boxPadding: 4, usePointStyle: true,
        callbacks: { label: (ctx) => ` ${ctx.dataset.label}: ${money(ctx.parsed.y ?? ctx.parsed)}` },
      },
    },
  };
}

function axes(t, { stacked = false } = {}) {
  return {
    x: { stacked, grid: { display: false }, border: { color: t.axis }, ticks: { color: t.muted, maxRotation: 0, autoSkipPadding: 8 } },
    y: {
      stacked, beginAtZero: true, border: { display: false }, grid: { color: t.grid, drawTicks: false },
      ticks: { color: t.muted, padding: 6, maxTicksLimit: 6, callback: (v) => moneyShort(v) },
    },
  };
}

function create(canvas, config) {
  if (!canvas || typeof Chart === 'undefined') return null;
  Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
  Chart.defaults.font.size = window.innerWidth < 480 ? 11 : 12;
  const chart = new Chart(canvas, config);
  live.add(chart);
  return chart;
}

const BAR = { maxBarThickness: 24, borderRadius: 4, borderSkipped: 'start' };

/** Gasto acumulado diario vs. ritmo ideal del presupuesto. La línea real se corta en `today`. */
export function cumulativeChart(canvas, series, today) {
  const t = themeColors();
  const real = series.map((d) => (d.date <= today ? d.cumExpense : null));
  const hasBudget = series.some((d) => d.idealCum > 0);
  const datasets = [{
    label: 'Gasto real', data: real, borderColor: t.s1, backgroundColor: withAlpha(t.s1, 0.1), fill: true,
    borderWidth: 2, pointRadius: 0, pointHoverRadius: 5, pointHoverBorderColor: t.surface, pointHoverBorderWidth: 2, tension: 0.15,
  }];
  if (hasBudget) {
    datasets.push({
      label: 'Ritmo ideal', data: series.map((d) => d.idealCum), borderColor: t.ideal, borderWidth: 2,
      pointRadius: 0, pointHoverRadius: 4, fill: false, tension: 0,
    });
  }
  const opts = baseOptions(t);
  opts.interaction = { mode: 'index', intersect: false };
  opts.plugins.tooltip.callbacks.title = (items) => `Día ${items[0].label}`;
  return create(canvas, {
    type: 'line',
    data: { labels: series.map((d) => Number(d.date.slice(8))), datasets },
    options: { ...opts, scales: axes(t) },
  });
}

/** Donut de gasto por categoría (colores de cada categoría). */
export function donutChart(canvas, items) {
  const t = themeColors();
  const opts = baseOptions(t);
  opts.cutout = '68%';
  opts.plugins.tooltip.callbacks.label = (ctx) => ` ${ctx.label}: ${money(ctx.parsed)}`;
  return create(canvas, {
    type: 'doughnut',
    data: {
      labels: items.map((i) => i.name),
      datasets: [{ label: 'Gasto', data: items.map((i) => i.value), backgroundColor: items.map((i) => i.color), borderColor: t.surface, borderWidth: 2, hoverOffset: 4 }],
    },
    options: opts,
  });
}

/** Ingresos y gastos por mes (barras) + neto (línea), un solo eje en COP. */
export function trendChart(canvas, trend) {
  const t = themeColors();
  const opts = baseOptions(t);
  opts.interaction = { mode: 'index', intersect: false };
  opts.plugins.tooltip.callbacks.title = (items) => monthLabel(trend[items[0].dataIndex].month);
  return create(canvas, {
    type: 'bar',
    data: {
      labels: trend.map((m) => monthLabel(m.month, true)),
      datasets: [
        { label: 'Ingresos', data: trend.map((m) => m.income), backgroundColor: t.s3, ...BAR, order: 2 },
        { label: 'Gastos', data: trend.map((m) => m.expense), backgroundColor: t.s2, ...BAR, order: 2 },
        {
          type: 'line', label: 'Neto', data: trend.map((m) => m.net), borderColor: t.s1, backgroundColor: t.s1,
          borderWidth: 2, pointRadius: 4, pointBorderColor: t.surface, pointBorderWidth: 2, tension: 0, order: 1,
        },
      ],
    },
    options: { ...opts, scales: axes(t) },
  });
}

/** Gasto por día de la semana (una sola serie). */
export function weekdayChart(canvas, pattern) {
  const t = themeColors();
  const opts = baseOptions(t);
  opts.plugins.tooltip.callbacks.label = (ctx) => {
    const p = pattern[ctx.dataIndex];
    return ` ${money(p.total)} · ${p.count} mov.`;
  };
  return create(canvas, {
    type: 'bar',
    data: { labels: pattern.map((p) => p.label), datasets: [{ label: 'Gasto', data: pattern.map((p) => p.total), backgroundColor: t.s1, ...BAR }] },
    options: { ...opts, scales: axes(t) },
  });
}

/** Gasto diario del mes (barras) para la vista de análisis. */
export function dailyBarsChart(canvas, series) {
  const t = themeColors();
  const opts = baseOptions(t);
  opts.plugins.tooltip.callbacks.title = (items) => {
    const d = parseDate(series[items[0].dataIndex].date);
    return d.toLocaleDateString('es-CO', { weekday: 'long', day: 'numeric', month: 'short' });
  };
  return create(canvas, {
    type: 'bar',
    data: { labels: series.map((d) => Number(d.date.slice(8))), datasets: [{ label: 'Gasto', data: series.map((d) => d.expense), backgroundColor: t.s1, ...BAR, maxBarThickness: 14 }] },
    options: { ...opts, scales: axes(t) },
  });
}
