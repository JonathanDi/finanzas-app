// Próximos pagos: recurrentes, fijos presupuestados, cuotas de préstamos y suscripciones en dólares (ajuste `usdSubs`:
// {id, name, cents, categoryId, everyDays, nextDate}). Funciones puras: nada se registra solo.

import { TX, budgetMonthOf } from './model.js';
import { addMonths, daysInMonth } from './format.js';
import { recurringId } from './recurring.js';

export function addDays(date, n) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const live = (l) => (Array.isArray(l) ? l.filter((x) => x && !x.deleted) : []);
const inMonthDay = (month, day) => `${month}-${String(Math.min(day, daysInMonth(month))).padStart(2, '0')}`;

/**
 * Fecha del próximo cobro: `nextDate`, saltando los que ya están registrados: por su id (`sub:<id>:<fecha>`) o, si lo
 * anotaste a mano, por monto (±3 días). Un movimiento a mano solo cubre un cobro (`claimed`, compartido entre pagos).
 */
export function nextCharge(sub, moves, claimed = new Set()) {
  const paid = live(moves).filter((m) => m.kind === 'out');
  const step = Math.max(1, Math.round(sub.everyDays) || 28);
  let date = sub.nextDate;
  for (let i = 0; i < 60; i++) {
    if (!paid.some((m) => m.id === `sub:${sub.id}:${date}`)) {
      const manual = paid.find((m) => !String(m.id).startsWith('sub:') && !claimed.has(m.id) && m.cents === sub.cents
        && m.date >= addDays(date, -3) && m.date <= addDays(date, 3));
      if (!manual) break;
      claimed.add(manual.id);
    }
    date = addDays(date, step);
  }
  return date;
}

/** @returns {{key,kind,name,date:string|null,amount:number,cents?:number,sub?:object,paid:boolean,overdue:boolean}[]} por fecha */
export function upcomingPayments({ transactions, budgets, categories, templates = [], subs = [], usd = [], loanStatuses = [], today, days = 15 }) {
  const txs = live(transactions);
  const limit = addDays(today, days);
  const current = today.slice(0, 7);
  const months = [current, addMonths(current, 1)];
  const expenses = txs.filter((t) => t.type === TX.EXPENSE);
  const out = [];
  const add = (p) => out.push({ paid: false, ...p, overdue: !p.paid && Boolean(p.date) && p.date < today });

  const claimed = new Set();
  const subList = Array.isArray(subs) ? subs : [];
  const dueLoans = live(loanStatuses).filter((l) => l.direction === 'received' && l.status !== 'paid' && l.nextDueDate && l.nextDueDate <= limit);
  for (const sub of subList) {
    const date = nextCharge(sub, usd, claimed);
    if (date <= limit) add({ key: `usd:${sub.id}`, kind: 'usd', name: sub.name, date, amount: 0, cents: sub.cents, sub });
  }
  const recurring = (Array.isArray(templates) ? templates : []).filter((t) => t?.recurring && t.type === TX.EXPENSE && t.amount > 0);
  for (const t of recurring) {
    for (const month of months) {
      const date = inMonthDay(month, t.day || 1);
      if (date > limit || (t.startMonth && month < t.startMonth)) continue;
      const id = recurringId(t.id, month);
      const paid = txs.some((x) => x.id === id || x.recurringId === id)
        || expenses.some((x) => budgetMonthOf(x) === month && (x.amount === t.amount
          || (x.categoryId === t.categoryId && t.categoryId !== 'otros' && Math.abs(x.amount - t.amount) <= t.amount * 0.05)));
      if (!paid || month === current) add({ key: `${t.id}:${month}`, kind: 'template', name: t.name, date, amount: t.amount, paid });
    }
  }
  for (const c of live(categories).filter((x) => x.fixed && x.type === TX.EXPENSE)) {
    for (const month of months) {
      const budget = live(budgets).find((b) => b.month === month && b.categoryId === c.id)?.amount || 0;
      if (!budget || recurring.some((t) => t.categoryId === c.id || t.amount === budget) || subList.some((x) => x.categoryId === c.id)) continue;
      const mine = expenses.filter((x) => x.categoryId === c.id);
      const spent = mine.filter((x) => budgetMonthOf(x) === month).reduce((n, x) => n + x.amount, 0);
      const last = mine.map((x) => x.date).sort().pop();
      const date = last ? inMonthDay(month, Number(last.slice(8, 10))) : null;
      // Las cuotas que ya se listan una por una no se repiten en «Pago de préstamos».
      const listed = c.id === 'pago-prestamo' && month === current ? dueLoans.reduce((n, l) => n + l.nextDueAmount, 0) : 0;
      const paid = spent >= budget;
      if (!paid && budget - spent <= listed) continue;
      if (month !== current && (paid || !date)) continue;
      if (date && date > limit) continue;
      add({ key: `${c.id}:${month}`, kind: 'fixed', name: c.name, date, amount: paid ? spent : budget - spent - listed, paid });
    }
  }
  for (const l of dueLoans) {
    add({ key: `loan:${l.id}`, kind: 'loan', name: `Cuota · ${l.person}`, date: l.nextDueDate, amount: l.nextDueAmount });
  }
  return out.sort((a, b) => (a.date || '9').localeCompare(b.date || '9') || a.name.localeCompare(b.name));
}
