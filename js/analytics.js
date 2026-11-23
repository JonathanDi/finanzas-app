// Cálculos puros de analítica. Sin DOM ni reloj: la fecha de hoy se inyecta como 'YYYY-MM-DD'.
// Ver contrato en ARCHITECTURE.md.

import { TX, monthKey } from './model.js';
import { WEEKDAYS, daysInMonth, addMonths, monthRange, parseDate } from './format.js';

const DEFAULT_WARN_PCT = 0.8;
const TOP_EXPENSES = 5;
// Orden Lun..Dom (más natural en Colombia); el número de día sigue siendo el de Date#getDay().
const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
const FALLBACK_CATEGORY = { icon: '🏷️', color: '#adb5bd', shared: false, fixed: false };

/** Filtra registros nulos o borrados (tombstones). */
const live = (items) => (Array.isArray(items) ? items.filter((x) => x && !x.deleted) : []);

const isExpense = (tx) => tx.type === TX.EXPENSE;
const isIncome = (tx) => tx.type === TX.INCOME;
const inMonth = (tx, month) => monthKey(tx.date) === month;
const dayOf = (dateStr) => Number(String(dateStr).slice(8, 10));
const sum = (arr, fn = (x) => x) => arr.reduce((acc, x) => acc + (Number(fn(x)) || 0), 0);
const rate = (income, expense) => (income > 0 ? (income - expense) / income : null);

/** Suma de presupuestos por categoría para un mes: Map<categoryId, amount>. */
function budgetsByCategory(budgets, month) {
  const map = new Map();
  for (const b of live(budgets)) {
    if (b.month !== month) continue;
    map.set(b.categoryId, (map.get(b.categoryId) || 0) + (Number(b.amount) || 0));
  }
  return map;
}

/** Mes anterior a 'YYYY-MM'. */
export function previousMonth(month) {
  return addMonths(month, -1);
}

/**
 * Gasto por categoría en un mes (o en todo el historial si `month` se omite).
 * @param {object[]} transactions
 * @param {string} [month] 'YYYY-MM'
 * @returns {Object<string, number>} { categoryId: total }
 */
export function spendingByCategory(transactions, month) {
  const out = {};
  for (const tx of live(transactions)) {
    if (!isExpense(tx) || (month && !inMonth(tx, month))) continue;
    out[tx.categoryId] = (out[tx.categoryId] || 0) + tx.amount;
  }
  return out;
}

/**
 * Posición del mes respecto a hoy: días transcurridos (incluye hoy) y restantes (incluye hoy).
 * Mes pasado → transcurridos = todos, restantes = 0. Mes futuro → 0 transcurridos.
 */
function monthTiming(month, today) {
  const dim = daysInMonth(month);
  const todayMonth = monthKey(today);
  if (todayMonth === month) {
    const day = dayOf(today);
    return { dim, isCurrentMonth: true, daysElapsed: day, daysRemaining: dim - day + 1, isPast: false };
  }
  if (month < todayMonth) return { dim, isCurrentMonth: false, daysElapsed: dim, daysRemaining: 0, isPast: true };
  return { dim, isCurrentMonth: false, daysElapsed: 0, daysRemaining: dim, isPast: false };
}

/**
 * Resumen del mes: totales, presupuesto, proyección y estado por categoría.
 * @param {object} args
 * @param {object[]} args.transactions
 * @param {object[]} args.budgets
 * @param {object[]} args.categories
 * @param {string} args.month 'YYYY-MM'
 * @param {string} args.today 'YYYY-MM-DD'
 * @param {number} [args.warnPct=0.8] fracción consumida a partir de la cual una categoría queda en 'warn'
 * @returns {object} ver contrato en ARCHITECTURE.md; además `daysRemaining` (incluye hoy) y
 *   `pendingFixed` (presupuesto de categorías fijas aún no pagado) y `freeDailyAllowance`
 *   (disponible por día después de reservar `pendingFixed`). Categorías sin presupuesto se
 *   proyectan como lo ya gastado (compras puntuales).
 */
export function monthSummary({ transactions, budgets, categories, month, today, warnPct = DEFAULT_WARN_PCT }) {
  const txs = live(transactions).filter((tx) => inMonth(tx, month));
  const expenses = txs.filter(isExpense);
  const income = sum(txs.filter(isIncome), (tx) => tx.amount);
  const expense = sum(expenses, (tx) => tx.amount);
  const { dim, isCurrentMonth, daysElapsed, daysRemaining, isPast } = monthTiming(month, today);

  const catById = new Map(live(categories).map((c) => [c.id, c]));
  const budgetMap = budgetsByCategory(budgets, month);
  const spentMap = new Map();
  for (const tx of expenses) {
    const entry = spentMap.get(tx.categoryId) || { spent: 0, count: 0 };
    entry.spent += tx.amount;
    entry.count += 1;
    spentMap.set(tx.categoryId, entry);
  }

  const ids = new Set(spentMap.keys());
  for (const [id, amount] of budgetMap) {
    if (amount > 0 && catById.get(id)?.type !== TX.INCOME) ids.add(id);
  }

  const byCategory = [...ids].map((categoryId) => {
    const cat = catById.get(categoryId) || { ...FALLBACK_CATEGORY, name: categoryId };
    const { spent, count } = spentMap.get(categoryId) || { spent: 0, count: 0 };
    const budget = budgetMap.get(categoryId) || 0;
    const fixed = !!cat.fixed;

    let projected;
    if (isPast) projected = spent;
    else if (fixed) projected = Math.max(spent, budget);
    // Sin presupuesto suelen ser compras puntuales (ropa, tecnología, viajes): extrapolarlas
    // linealmente infla la proyección, así que se proyectan tal cual.
    else if (budget === 0) projected = spent;
    else if (daysElapsed > 0) projected = Math.round((spent / daysElapsed) * dim);
    else projected = spent;

    const pct = budget > 0 ? spent / budget : null;
    let status = 'ok';
    if (budget > 0) {
      if (spent > budget) status = 'over';
      // Una categoría fija pagada completa es lo esperado: solo las variables se alertan antes de pasarse.
      else if (!fixed && (pct >= warnPct || projected > budget)) status = 'warn';
    } else if (spent > 0) {
      status = 'unbudgeted';
    }

    return {
      categoryId, name: cat.name, icon: cat.icon, color: cat.color,
      spent, budget, pct, projected, status, count,
      shared: !!cat.shared, fixed,
    };
  }).sort((a, b) => b.spent - a.spent || b.budget - a.budget);

  const budgetTotal = sum([...budgetMap.entries()].filter(([id]) => ids.has(id)), ([, amount]) => amount);
  const remainingBudget = budgetTotal - expense;
  const pendingFixed = sum(byCategory.filter((c) => c.fixed), (c) => Math.max(0, c.budget - c.spent));

  return {
    month,
    income,
    expense,
    net: income - expense,
    savingsRate: rate(income, expense),
    budgetTotal,
    budgetUsedPct: budgetTotal > 0 ? expense / budgetTotal : null,
    daysInMonth: dim,
    daysElapsed,
    daysRemaining,
    monthProgress: daysElapsed / dim,
    isCurrentMonth,
    projectedExpense: sum(byCategory, (c) => c.projected),
    dailyAvgExpense: daysElapsed > 0 ? expense / daysElapsed : 0,
    remainingBudget,
    dailyAllowance: daysRemaining > 0 ? Math.max(0, remainingBudget) / daysRemaining : 0,
    pendingFixed,
    // Lo que de verdad se puede gastar por día tras reservar los fijos aún sin pagar.
    freeDailyAllowance: daysRemaining > 0 ? Math.max(0, remainingBudget - pendingFixed) / daysRemaining : 0,
    byCategory,
    unbudgetedSpent: sum(byCategory.filter((c) => c.status === 'unbudgeted'), (c) => c.spent),
    topExpenses: [...expenses]
      .sort((a, b) => b.amount - a.amount || b.date.localeCompare(a.date))
      .slice(0, TOP_EXPENSES),
  };
}

/**
 * Serie diaria del mes con gasto acumulado y línea ideal (ritmo lineal del presupuesto total).
 * @param {object} args
 * @param {object[]} args.transactions
 * @param {object[]} args.budgets
 * @param {string} args.month 'YYYY-MM'
 * @returns {{date:string, expense:number, income:number, cumExpense:number, idealCum:number}[]}
 */
export function dailySeries({ transactions, budgets, month }) {
  const dim = daysInMonth(month);
  const budgetTotal = sum([...budgetsByCategory(budgets, month).values()]);
  const days = Array.from({ length: dim }, (_, i) => ({
    date: `${month}-${String(i + 1).padStart(2, '0')}`, expense: 0, income: 0, cumExpense: 0, idealCum: 0,
  }));
  for (const tx of live(transactions)) {
    if (!inMonth(tx, month)) continue;
    const d = days[dayOf(tx.date) - 1];
    if (!d) continue;
    if (isExpense(tx)) d.expense += tx.amount;
    else if (isIncome(tx)) d.income += tx.amount;
  }
  let cum = 0;
  days.forEach((d, i) => {
    cum += d.expense;
    d.cumExpense = cum;
    d.idealCum = Math.round((budgetTotal * (i + 1)) / dim);
  });
  return days;
}

/**
 * Ingresos, gastos, neto y tasa de ahorro de los últimos `months` meses (orden cronológico).
 * @param {object} args
 * @param {object[]} args.transactions
 * @param {string} args.endMonth 'YYYY-MM' (inclusive)
 * @param {number} [args.months=6]
 * @returns {{month:string, income:number, expense:number, net:number, savingsRate:number|null}[]}
 */
export function monthlyTrend({ transactions, endMonth, months = 6 }) {
  const range = monthRange(endMonth, months);
  const totals = new Map(range.map((m) => [m, { income: 0, expense: 0 }]));
  for (const tx of live(transactions)) {
    const t = totals.get(monthKey(tx.date));
    if (!t) continue;
    if (isExpense(tx)) t.expense += tx.amount;
    else if (isIncome(tx)) t.income += tx.amount;
  }
  return range.map((month) => {
    const { income, expense } = totals.get(month);
    return { month, income, expense, net: income - expense, savingsRate: rate(income, expense) };
  });
}

/**
 * Matriz categoría × mes de gastos. Solo filas con gasto en el rango, ordenadas por total desc.
 * @param {object} args
 * @param {object[]} args.transactions
 * @param {object[]} args.categories
 * @param {string} args.endMonth 'YYYY-MM' (inclusive)
 * @param {number} [args.months=6]
 * @returns {{months:string[], rows:{categoryId:string, name:string, color:string, values:number[]}[]}}
 */
export function categoryMonthlyMatrix({ transactions, categories, endMonth, months = 6 }) {
  const range = monthRange(endMonth, months);
  const index = new Map(range.map((m, i) => [m, i]));
  const catById = new Map(live(categories).map((c) => [c.id, c]));
  const rowsById = new Map();
  for (const tx of live(transactions)) {
    if (!isExpense(tx)) continue;
    const i = index.get(monthKey(tx.date));
    if (i === undefined) continue;
    if (!rowsById.has(tx.categoryId)) {
      const cat = catById.get(tx.categoryId);
      rowsById.set(tx.categoryId, {
        categoryId: tx.categoryId,
        name: cat?.name || tx.categoryId,
        color: cat?.color || FALLBACK_CATEGORY.color,
        values: range.map(() => 0),
      });
    }
    rowsById.get(tx.categoryId).values[i] += tx.amount;
  }
  const rows = [...rowsById.values()].sort((a, b) => sum(b.values) - sum(a.values));
  return { months: range, rows };
}

/**
 * Gasto por día de la semana, ordenado Lun..Dom (`weekday` conserva la numeración 0=Dom..6=Sáb).
 * @param {object} args
 * @param {object[]} args.transactions
 * @param {string} [args.month] 'YYYY-MM'; si se omite usa todo el historial
 * @returns {{weekday:number, label:string, total:number, count:number}[]}
 */
export function weekdayPattern({ transactions, month }) {
  const acc = WEEKDAYS.map((label, weekday) => ({ weekday, label, total: 0, count: 0 }));
  for (const tx of live(transactions)) {
    if (!isExpense(tx) || (month && !inMonth(tx, month))) continue;
    const slot = acc[parseDate(tx.date).getDay()];
    slot.total += tx.amount;
    slot.count += 1;
  }
  return WEEKDAY_ORDER.map((d) => acc[d]);
}

/**
 * Promedio del neto mensual (ingresos − gastos) de los meses del rango que tienen movimientos.
 * @param {object} args
 * @param {object[]} args.transactions
 * @param {string} args.endMonth 'YYYY-MM' (inclusive)
 * @param {number} [args.months=3]
 * @returns {number} 0 si no hay datos
 */
export function averageMonthlyNet({ transactions, endMonth, months = 3 }) {
  const range = new Set(monthRange(endMonth, months));
  const nets = new Map();
  for (const tx of live(transactions)) {
    const m = monthKey(tx.date);
    if (!range.has(m)) continue;
    const delta = isIncome(tx) ? tx.amount : isExpense(tx) ? -tx.amount : 0;
    nets.set(m, (nets.get(m) || 0) + delta);
  }
  return nets.size ? sum([...nets.values()]) / nets.size : 0;
}

/**
 * Plan de compra de la lista de deseos (solo pendientes), ordenado por prioridad y precio.
 * Cada deseo se evalúa de forma independiente contra la capacidad de ahorro.
 * @param {object} args
 * @param {object[]} args.wishlist
 * @param {number} args.monthlySavingsCapacity ahorro mensual disponible para deseos
 * @param {number} [args.availableNow=0] dinero disponible hoy
 * @param {string} [args.fromMonth] 'YYYY-MM' base para `etaMonth`; sin él `etaMonth` es null
 * @returns {object[]} `{...item, remaining, monthsToAfford|null, affordableNow, etaMonth|null, needsPrice}`
 */
export function wishlistPlan({ wishlist, monthlySavingsCapacity, availableNow = 0, fromMonth }) {
  const capacity = Number(monthlySavingsCapacity) || 0;
  return live(wishlist)
    .filter((w) => w.status === 'pending')
    .map((w) => {
      const price = Number(w.price) || 0;
      const needsPrice = price <= 0;
      const remaining = needsPrice ? 0 : Math.max(0, price - (Number(w.savedAmount) || 0));
      let monthsToAfford = null;
      if (!needsPrice) {
        if (remaining === 0) monthsToAfford = 0;
        else if (capacity > 0) monthsToAfford = Math.ceil(remaining / capacity);
      }
      return {
        ...w,
        remaining,
        needsPrice,
        monthsToAfford,
        affordableNow: !needsPrice && remaining <= availableNow,
        etaMonth: monthsToAfford !== null && fromMonth ? addMonths(fromMonth, monthsToAfford) : null,
      };
    })
    .sort((a, b) => (a.priority - b.priority) || (a.needsPrice - b.needsPrice) || (a.price - b.price));
}
