// Mini test runner sin dependencias. Abrir tests/tests.html desde un servidor estático
// (p. ej. `python -m http.server` en la raíz del proyecto) y ver resultados en la página y consola.

import { DEFAULT_CATEGORIES, DEFAULT_SETTINGS } from '../js/model.js';
import {
  monthSummary, dailySeries, monthlyTrend, categoryMonthlyMatrix, weekdayPattern,
  averageMonthlyNet, wishlistPlan, previousMonth, spendingByCategory,
} from '../js/analytics.js';
import { computeAlerts } from '../js/alerts.js';
import { parseQuickEntry, suggestCategory, normalize } from '../js/categorizer.js';
import * as fx from './fixtures.js';

// ---------- runner ----------
const results = [];
const tests = [];
const test = (name, fn) => tests.push({ name, fn });

class AssertionError extends Error {}

function assert(cond, msg = 'assert falló') {
  if (!cond) throw new AssertionError(msg);
}
function assertEqual(actual, expected, msg = '') {
  if (!Object.is(actual, expected)) {
    throw new AssertionError(`${msg} → esperado ${JSON.stringify(expected)}, obtenido ${JSON.stringify(actual)}`);
  }
}
function assertClose(actual, expected, eps = 1e-6, msg = '') {
  if (!(Math.abs(actual - expected) <= eps)) {
    throw new AssertionError(`${msg} → esperado ≈${expected}, obtenido ${actual}`);
  }
}
function assertDeep(actual, expected, msg = '') {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new AssertionError(`${msg} → esperado ${e}, obtenido ${a}`);
}

async function run() {
  for (const t of tests) {
    try {
      await t.fn();
      results.push({ name: t.name, ok: true });
      console.log(`✔ ${t.name}`);
    } catch (err) {
      results.push({ name: t.name, ok: false, error: err.message });
      console.error(`✘ ${t.name}\n   ${err.message}`);
    }
  }
  render();
}

function render() {
  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  const summary = `${passed} pasaron · ${failed} fallaron · ${results.length} en total`;
  console.log(`\n${summary}`);
  document.title = `${failed ? '✘' : '✔'} ${summary}`;
  const root = document.getElementById('results');
  const header = document.createElement('h2');
  header.textContent = summary;
  header.className = failed ? 'fail' : 'pass';
  const list = document.createElement('ul');
  for (const r of results) {
    const li = document.createElement('li');
    li.className = r.ok ? 'pass' : 'fail';
    li.textContent = `${r.ok ? '✔' : '✘'} ${r.name}${r.ok ? '' : ` — ${r.error}`}`;
    list.append(li);
  }
  root.replaceChildren(header, list);
}

// ---------- fixture pequeño (cálculos verificables a mano) ----------
const MONTH = '2026-11';
const TODAY = '2026-11-10'; // 10 días transcurridos, 21 restantes (incluye hoy), noviembre = 30 días
const smallCategories = [
  { id: 'a', name: 'A', type: 'expense', fixed: false },
  { id: 'b', name: 'B', type: 'expense', fixed: true },
  { id: 'c', name: 'C', type: 'expense', fixed: false },
  { id: 'd', name: 'D', type: 'expense', fixed: false },
  { id: 's', name: 'Salario', type: 'income' },
];
const smallBudgets = [
  { id: '2026-11:a', month: MONTH, categoryId: 'a', amount: 100000 },
  { id: '2026-11:b', month: MONTH, categoryId: 'b', amount: 50000 },
  { id: '2026-11:d', month: MONTH, categoryId: 'd', amount: 200000 },
  { id: '2026-11:x', month: MONTH, categoryId: 'd', amount: 999999, deleted: true },
];
const t = (id, date, categoryId, amount, extra = {}) => ({ id, type: 'expense', date, categoryId, amount, description: '', ...extra });
const smallTx = [
  t('t1', '2026-11-02', 'a', 60000),
  t('t2', '2026-11-05', 'a', 50000),
  t('t3', '2026-11-03', 'c', 30000),
  t('t4', '2026-11-08', 'd', 70000),
  t('t5', '2026-11-04', 'a', 999999, { deleted: true }),
  t('t6', '2026-10-03', 'a', 40000),
];
const small = () => monthSummary({ transactions: smallTx, budgets: smallBudgets, categories: smallCategories, month: MONTH, today: TODAY });

// ---------- categorizer ----------
const QUICK_CASES = [
  ['almuerzo 17000', 17000, 'almuerzo'],
  ['17k almuerzo', 17000, 'almuerzo'],
  ['taxi 35.000', 35000, 'taxi'],
  ['taxi 35,000', 35000, 'taxi'],
  ['mercado 1,2m', 1200000, 'mercado'],
  ['1.5M arriendo', 1500000, 'arriendo'],
  ['$50.000 café', 50000, 'café'],
  ['almuerzo 17 mil', 17000, 'almuerzo'],
  ['Almuerzo 09 17000', 17000, 'Almuerzo 09'],
  ['  Almuerzo   2 personas 34000 ', 34000, 'Almuerzo 2 personas'],
  ['cuota 1.234.567', 1234567, 'cuota'],
];
for (const [input, amount, description] of QUICK_CASES) {
  test(`parseQuickEntry("${input}")`, () => {
    assertDeep(parseQuickEntry(input), { amount, description });
  });
}
test('parseQuickEntry sin monto', () => {
  assertDeep(parseQuickEntry('solo texto'), { amount: null, description: 'solo texto' });
  assertDeep(parseQuickEntry(''), { amount: null, description: '' });
});

test('normalize quita tildes, números y puntuación', () => {
  assertEqual(normalize('  Café  Éxito #2! Ñame '), 'cafe exito name');
  assertEqual(normalize(null), '');
});

test('suggestCategory por keyword (la más larga gana)', () => {
  const opts = { categories: DEFAULT_CATEGORIES, transactions: [] };
  assertDeep(suggestCategory('Almuerzo', opts), { categoryId: 'almuerzos', confidence: 0.7, source: 'keyword' });
  assertEqual(suggestCategory('compra comida gatos', opts).categoryId, 'comida-gatos');
  assertEqual(suggestCategory('compra comida gatos', opts).confidence, 0.85);
  assertEqual(suggestCategory('Taxi al aeropuerto', opts).categoryId, 'viajes');
  assertDeep(suggestCategory('xyz', opts), { categoryId: null, confidence: 0, source: null });
});

test('suggestCategory aprende del historial', () => {
  const transactions = [
    { id: 'h1', type: 'expense', description: 'Donas Krispy', categoryId: 'restaurantes', amount: 9000, date: '2026-11-01' },
    { id: 'h2', type: 'expense', description: 'Donas krispy', categoryId: 'restaurantes', amount: 9000, date: '2026-11-08' },
    { id: 'h3', type: 'expense', description: 'Donas krispy', categoryId: 'otros', amount: 9000, date: '2026-11-09', deleted: true },
  ];
  const r = suggestCategory('donas krispy', { categories: DEFAULT_CATEGORIES, transactions });
  assertDeep(r, { categoryId: 'restaurantes', confidence: 1, source: 'history' });
});

test('suggestCategory respeta el tipo', () => {
  const opts = { categories: DEFAULT_CATEGORIES, transactions: [] };
  assertEqual(suggestCategory('reembolso', { ...opts, type: 'expense' }).categoryId, null);
  assertEqual(suggestCategory('Quincena', { ...opts, type: 'income' }).categoryId, 'salario');
});

// ---------- analytics ----------
test('monthSummary: totales y presupuesto', () => {
  const s = small();
  assertEqual(s.expense, 210000, 'expense');
  assertEqual(s.income, 0, 'income');
  assertEqual(s.net, -210000, 'net');
  assertEqual(s.savingsRate, null, 'savingsRate');
  assertEqual(s.budgetTotal, 350000, 'budgetTotal');
  assertClose(s.budgetUsedPct, 0.6, 1e-9, 'budgetUsedPct');
  assertEqual(s.isCurrentMonth, true);
  assertEqual(s.daysInMonth, 30);
  assertEqual(s.daysElapsed, 10);
  assertEqual(s.daysRemaining, 21);
  assertEqual(s.dailyAvgExpense, 21000);
  assertEqual(s.remainingBudget, 140000);
  assertClose(s.dailyAllowance, 140000 / 21, 1e-9, 'dailyAllowance');
  // Sin presupuesto se proyecta como lo ya gastado (compra puntual), no linealmente.
  assertEqual(s.projectedExpense, 620000, 'projectedExpense');
  assertEqual(s.pendingFixed, 50000, 'pendingFixed');
  assertClose(s.freeDailyAllowance, (140000 - 50000) / 21, 1e-9, 'freeDailyAllowance');
  assertEqual(s.unbudgetedSpent, 30000, 'unbudgetedSpent');
  assertDeep(s.topExpenses.map((x) => x.amount), [70000, 60000, 50000, 30000], 'topExpenses');
});

test('monthSummary: categorías, estados y proyección', () => {
  const rows = Object.fromEntries(small().byCategory.map((c) => [c.categoryId, c]));
  assertDeep(small().byCategory.map((c) => c.categoryId), ['a', 'd', 'c', 'b'], 'orden por gasto');
  assertEqual(rows.a.status, 'over');
  assertClose(rows.a.pct, 1.1, 1e-9, 'pct a');
  assertEqual(rows.a.projected, 330000);
  assertEqual(rows.a.count, 2);
  assertEqual(rows.d.status, 'warn', 'd proyecta 210k > 200k');
  assertEqual(rows.d.projected, 210000);
  assertEqual(rows.c.status, 'unbudgeted');
  assertEqual(rows.c.pct, null);
  assertEqual(rows.b.status, 'ok');
  assertEqual(rows.b.projected, 50000, 'fija proyecta a su presupuesto');
  assert(!('s' in rows), 'categoría de ingreso no aparece');
});

test('monthSummary: warnPct configurable', () => {
  const s = monthSummary({ transactions: smallTx, budgets: smallBudgets, categories: smallCategories, month: MONTH, today: '2026-11-30', warnPct: 0.3 });
  assertEqual(s.byCategory.find((c) => c.categoryId === 'd').status, 'warn');
  assertEqual(s.daysRemaining, 1);
});

test('monthSummary: mes pasado y futuro', () => {
  const past = monthSummary({ transactions: smallTx, budgets: smallBudgets, categories: smallCategories, month: '2026-10', today: TODAY });
  assertEqual(past.daysElapsed, 31);
  assertEqual(past.daysRemaining, 0);
  assertEqual(past.dailyAllowance, 0);
  assertEqual(past.byCategory[0].status, 'unbudgeted');
  assertEqual(past.projectedExpense, 40000);
  const future = monthSummary({ transactions: smallTx, budgets: smallBudgets, categories: smallCategories, month: '2026-12', today: TODAY });
  assertEqual(future.daysElapsed, 0);
  assertEqual(future.monthProgress, 0);
  assertEqual(future.byCategory.length, 0);
});

test('monthSummary: datos vacíos', () => {
  const s = monthSummary({ transactions: [], budgets: [], categories: [], month: MONTH, today: TODAY });
  assertEqual(s.expense, 0);
  assertEqual(s.budgetUsedPct, null);
  assertEqual(s.dailyAllowance, 0);
  assertDeep(s.byCategory, []);
});

test('monthSummary: fixture realista de noviembre', () => {
  const s = monthSummary({ ...fx, month: fx.MONTH, today: fx.TODAY });
  assertEqual(s.expense, 2104000);
  assertEqual(s.budgetTotal, 3445000);
  assertEqual(s.projectedExpense, 4354454);
  assertEqual(s.unbudgetedSpent, 1169000);
  assertEqual(s.pendingFixed, 2013000);
  assertClose(s.dailyAllowance, 1341000 / 9, 1e-6);
  const alm = s.byCategory.find((c) => c.categoryId === 'almuerzos');
  assertEqual(alm.spent, 489000);
  assertEqual(alm.status, 'over');
  assertEqual(s.byCategory.find((c) => c.categoryId === 'arena-gatos').status, 'ok', 'fija al 96 % no alerta');
  assertEqual(s.byCategory.find((c) => c.categoryId === 'ropa').status, 'unbudgeted');
});

test('dailySeries: longitud, acumulado y línea ideal', () => {
  const series = dailySeries({ transactions: smallTx, budgets: smallBudgets, month: MONTH });
  assertEqual(series.length, 30);
  assertEqual(series[0].date, '2026-11-01');
  assertEqual(series[4].cumExpense, 140000, 'día 5');
  assertEqual(series[29].cumExpense, 210000, 'día 30');
  assertEqual(series[14].idealCum, 175000, 'ideal día 15');
  assertEqual(series[29].idealCum, 350000, 'ideal día 30');
  assertEqual(dailySeries({ transactions: [], budgets: [], month: '2026-02' }).length, 28);
});

test('monthlyTrend, matriz y averageMonthlyNet', () => {
  const trend = monthlyTrend({ transactions: smallTx, endMonth: MONTH, months: 2 });
  assertDeep(trend.map((m) => [m.month, m.expense]), [['2026-10', 40000], ['2026-11', 210000]]);
  const matrix = categoryMonthlyMatrix({ transactions: smallTx, categories: smallCategories, endMonth: MONTH, months: 2 });
  assertDeep(matrix.months, ['2026-10', '2026-11']);
  assertDeep(matrix.rows[0], { categoryId: 'a', name: 'A', color: '#adb5bd', values: [40000, 110000] });
  assertEqual(averageMonthlyNet({ transactions: smallTx, endMonth: MONTH, months: 3 }), -125000);
  assertEqual(averageMonthlyNet({ transactions: [], endMonth: MONTH }), 0);
});

test('weekdayPattern: Lun..Dom', () => {
  const p = weekdayPattern({ transactions: smallTx, month: MONTH });
  assertDeep(p.map((d) => d.label), ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom']);
  assertDeep(p[0], { weekday: 1, label: 'Lun', total: 60000, count: 1 });
  assertEqual(p[6].weekday, 0);
  assertEqual(p[6].total, 70000);
});

test('previousMonth y spendingByCategory', () => {
  assertEqual(previousMonth('2026-01'), '2025-12');
  assertDeep(spendingByCategory(smallTx, MONTH), { a: 110000, c: 30000, d: 70000 });
});

test('wishlistPlan', () => {
  const wl = [
    { id: 'A', name: 'A', price: 1000000, savedAmount: 200000, priority: 2, status: 'pending' },
    { id: 'B', name: 'B', price: 300000, savedAmount: 0, priority: 1, status: 'pending' },
    { id: 'C', name: 'C', price: 0, savedAmount: 0, priority: 1, status: 'pending' },
    { id: 'D', name: 'D', price: 10, savedAmount: 0, priority: 1, status: 'bought' },
    { id: 'E', name: 'E', price: 10, savedAmount: 0, priority: 1, status: 'pending', deleted: true },
  ];
  const plan = wishlistPlan({ wishlist: wl, monthlySavingsCapacity: 250000, availableNow: 300000, fromMonth: '2026-11' });
  assertDeep(plan.map((w) => w.id), ['B', 'C', 'A']);
  const [b, c, a] = plan;
  assertDeep([b.remaining, b.monthsToAfford, b.affordableNow, b.etaMonth], [300000, 2, true, '2027-01']);
  assertDeep([c.needsPrice, c.monthsToAfford, c.affordableNow, c.etaMonth], [true, null, false, null]);
  assertDeep([a.remaining, a.monthsToAfford, a.affordableNow, a.etaMonth], [800000, 4, false, '2027-03']);
  const noCapacity = wishlistPlan({ wishlist: wl, monthlySavingsCapacity: 0 });
  assertEqual(noCapacity.find((w) => w.id === 'A').monthsToAfford, null);
});

// ---------- alerts ----------
test('computeAlerts: fixture pequeño', () => {
  const alerts = computeAlerts({ summary: small(), transactions: smallTx, wishlist: [], settings: DEFAULT_SETTINGS, today: TODAY });
  assertDeep(alerts.map((a) => a.id), [
    'over:a:2026-11', 'total-over:2026-11', 'pace:d:2026-11', 'allowance:2026-11', 'no-income:2026-11',
  ]);
  const pace = alerts.find((a) => a.id === 'pace:d:2026-11');
  assert(pace.message.includes('/día'), 'pace sugiere tope diario');
  assertEqual(alerts[0].action.href, '#/movimientos?cat=a');
});

test('computeAlerts: fixture realista de noviembre', () => {
  const summary = monthSummary({ ...fx, month: fx.MONTH, today: fx.TODAY });
  const prevSummary = monthSummary({ ...fx, month: previousMonth(fx.MONTH), today: fx.TODAY });
  const alerts = computeAlerts({ summary, prevSummary, transactions: fx.transactions, wishlist: fx.wishlist, settings: DEFAULT_SETTINGS, today: fx.TODAY });
  const ids = alerts.map((a) => a.id);
  assertDeep(ids, [
    'over:almuerzos:2026-11', 'total-over:2026-11',
    'unbudgeted:2026-11', 'large:fx-34',
    'allowance:2026-11', 'no-income:2026-11', 'spike:ropa:2026-11', 'spike:almuerzos:2026-11', 'wish-noprice',
  ]);
  const levels = alerts.map((a) => a.level);
  assertDeep(levels, ['danger', 'danger', 'warning', 'warning', 'info', 'info', 'info', 'info', 'info']);
  assert(alerts.every((a) => a.title && a.message && a.icon), 'todas tienen título, mensaje e ícono');
});

test('computeAlerts: entradas vacías no fallan', () => {
  assertDeep(computeAlerts(), []);
  assertDeep(computeAlerts({}), []);
  const empty = monthSummary({ transactions: [], budgets: [], categories: [], month: MONTH, today: TODAY });
  assert(Array.isArray(computeAlerts({ summary: empty })), 'retorna arreglo');
});

test('computeAlerts: ahorro y deseos alcanzables', () => {
  const tx = [
    { id: 'i1', type: 'income', date: '2026-11-01', categoryId: 's', amount: 1000000 },
    { id: 'e1', type: 'expense', date: '2026-11-02', categoryId: 'a', amount: 30000 },
  ];
  const summary = monthSummary({ transactions: tx, budgets: smallBudgets, categories: smallCategories, month: MONTH, today: TODAY });
  const wishlist = [{ id: 'w', name: 'Gafas', price: 80000, savedAmount: 0, priority: 1, status: 'pending' }];
  const alerts = computeAlerts({ summary, transactions: tx, wishlist, settings: DEFAULT_SETTINGS, today: TODAY });
  const ids = alerts.map((a) => a.id);
  assert(ids.includes('savings-ok:2026-11'), `ahorro ok en ${ids}`);
  assert(ids.includes('wish-affordable:2026-11'), `deseo alcanzable en ${ids}`);
  assert(!ids.includes('no-income:2026-11'), 'hay ingresos');
});

run();
