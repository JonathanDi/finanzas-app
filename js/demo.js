// Datos de prueba para explorar la app sin tocar tus datos reales. Todos los ids empiezan por `demo-`
// para poder borrarlos de una vez (el borrado también se sincroniza si tienes el repositorio conectado).

import * as store from './store.js';
import { createTransaction, createLoan, createUsdMove, todayStr } from './model.js';
import { addMonths, daysInMonth } from './format.js';

export const DEMO_PREFIX = 'demo-';
export const isDemoId = (id) => String(id || '').startsWith(DEMO_PREFIX);

/** [categoría, descripción, monto base, día, variación por mes de antigüedad] */
const EXPENSES = [
  ['cuota-apto', 'Cuota apto', 1200000, 5, 0],
  ['servicios-apto', 'Servicios apto', 210000, 8, 12000],
  ['claro', 'Plan Claro', 80000, 10, 0],
  ['gym', 'Gimnasio', 95000, 3, 0],
  ['mercado', 'Mercado quincena', 280000, 6, -45000],
  ['almuerzos', 'Almuerzos semana', 120000, 12, 5000],
  ['transporte', 'Taxi y Uber', 65000, 14, 8000],
  ['salidas', 'Salida con amigos', 110000, 22, 15000],
];

/** Genera los registros de prueba relativos a `today` ('YYYY-MM-DD'). Pura. */
export function buildDemo(today = todayStr()) {
  const month = today.slice(0, 7);
  const transactions = [];
  let n = 0;
  const dateIn = (m, day) => {
    const d = `${m}-${String(Math.min(day, daysInMonth(m))).padStart(2, '0')}`;
    return d > today ? today : d;
  };
  const tx = (p) => transactions.push(createTransaction({ ...p, id: `${DEMO_PREFIX}tx-${++n}`, tags: ['demo'] }));

  for (let back = 2; back >= 0; back--) {
    const m = addMonths(month, -back);
    tx({ type: 'income', amount: 4200000, date: dateIn(m, 1), categoryId: 'salario', description: 'Salario' });
    for (const [categoryId, description, base, day, drift] of EXPENSES) {
      tx({ type: 'expense', amount: Math.max(10000, base + drift * (2 - back)), date: dateIn(m, day), categoryId, description });
    }
  }
  // Un pago por cada préstamo (ver más abajo): el saldo se calcula con los movimientos vinculados.
  const loans = [
    createLoan({
      id: `${DEMO_PREFIX}loan-1`, direction: 'received', person: 'Banco (demo)', principal: 3000000, totalToPay: 3300000,
      date: dateIn(addMonths(month, -2), 15), installmentAmount: 275000, paymentDay: 15, notes: 'Préstamo de prueba',
    }),
    createLoan({
      id: `${DEMO_PREFIX}loan-2`, direction: 'given', person: 'Carlos (demo)', principal: 500000,
      date: dateIn(addMonths(month, -1), 3), dueDate: addMonths(month, 1) + '-28', notes: 'Préstamo de prueba',
    }),
  ];
  tx({ type: 'expense', amount: 275000, date: dateIn(addMonths(month, -1), 15), categoryId: 'pago-prestamo', description: 'Pago préstamo Banco (demo)', loanId: loans[0].id });
  tx({ type: 'income', amount: 150000, date: dateIn(month, 2), categoryId: 'cobro-prestamo', description: 'Abono préstamo Carlos (demo)', loanId: loans[1].id });

  // Compras de dólares: US$ 500 a 3.800 y US$ 300 a 3.900 (base para el costo promedio).
  const usd = [
    createUsdMove({ id: `${DEMO_PREFIX}usd-1`, kind: 'in', cents: 50000, cop: 1900000, date: dateIn(addMonths(month, -2), 10), description: 'Compra de dólares (demo)' }),
    createUsdMove({ id: `${DEMO_PREFIX}usd-2`, kind: 'in', cents: 30000, cop: 1170000, date: dateIn(addMonths(month, -1), 12), description: 'Compra de dólares (demo)' }),
  ];
  return { transactions, loans, usd };
}

export async function loadDemo(today = todayStr()) {
  const d = buildDemo(today);
  await store.bulkPut('transactions', d.transactions);
  await store.bulkPut('loans', d.loans);
  await store.bulkPut('usd', d.usd);
  return d.transactions.length;
}

/** ¿Hay datos de prueba cargados? */
export const hasDemo = (data) => ['transactions', 'loans', 'usd'].some((k) => (data[k] || []).some((x) => isDemoId(x.id)));

/** Borra (con tombstone, para que se propague al sincronizar) todo lo que empieza por `demo-`. */
export async function clearDemo() {
  for (const name of ['transactions', 'loans', 'usd']) {
    for (const rec of await store.getAll(name)) if (isDemoId(rec.id)) await store.remove(name, rec.id);
  }
}
