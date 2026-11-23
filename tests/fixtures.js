// Fixture ilustrativo con forma realista (datos inventados; hoy = 2026-11-22).
// Octubre es historial ilustrativo para medianas y comparaciones mes a mes.

import { DEFAULT_CATEGORIES, budgetId } from '../js/model.js';

const STAMP = '2026-11-22T12:00:00.000Z';

export const TODAY = '2026-11-22';
export const MONTH = '2026-11';

export const categories = DEFAULT_CATEGORIES.map((c) => ({ ...c, updatedAt: STAMP, deleted: false }));

const NOVEMBER_BUDGETS = {
  mercado: 350000,
  almuerzos: 400000,
  'comida-gatos': 140000,
  'arena-gatos': 75000,
  emergencias: 400000,
  claro: 70000,
  gym: 80000,
  ingles: 250000,
  'cuota-apto': 1500000,
  'servicios-apto': 180000,
};

export const budgets = Object.entries(NOVEMBER_BUDGETS).map(([categoryId, amount]) => ({
  id: budgetId(MONTH, categoryId), month: MONTH, categoryId, amount, updatedAt: STAMP, deleted: false,
}));

let seq = 0;
const tx = (date, categoryId, description, amount, type = 'expense') => ({
  id: `fx-${++seq}`, type, amount, date, categoryId, description, tags: [],
  createdAt: STAMP, updatedAt: STAMP, deleted: false,
});

export const octoberTransactions = [
  tx('2026-10-03', 'mercado', 'Mercado D1', 110000),
  tx('2026-10-17', 'mercado', 'Mercado Éxito', 130000),
  tx('2026-10-05', 'almuerzos', 'Almuerzos semana', 85000),
  tx('2026-10-12', 'almuerzos', 'Almuerzos semana', 90000),
  tx('2026-10-19', 'almuerzos', 'Almuerzo', 40000),
  tx('2026-10-26', 'almuerzos', 'Almuerzos semana', 95000),
  tx('2026-10-04', 'ropa', 'Camiseta', 45000),
  tx('2026-10-11', 'ropa', 'Lavandería', 20000),
  tx('2026-10-25', 'ropa', 'Medias', 18000),
  tx('2026-10-02', 'transporte', 'Taxi', 15000),
  tx('2026-10-09', 'transporte', 'Uber', 12000),
  tx('2026-10-16', 'transporte', 'Taxi', 18000),
  tx('2026-10-23', 'transporte', 'Taxi', 20000),
  tx('2026-10-06', 'restaurantes', 'Café', 8000),
  tx('2026-10-14', 'restaurantes', 'Café', 10000),
  tx('2026-10-21', 'restaurantes', 'Pizza', 45000),
];

export const novemberTransactions = [
  tx('2026-11-01', 'mercado', 'Mercado D1', 77000),
  tx('2026-11-02', 'almuerzos', 'Almuerzos semana', 85000),
  tx('2026-11-02', 'restaurantes', 'Café', 8000),
  tx('2026-11-03', 'transporte', 'Taxi', 35000),
  tx('2026-11-04', 'transporte', 'Taxi', 14000),
  tx('2026-11-05', 'comida-gatos', 'Concentrado gatos', 140000),
  tx('2026-11-05', 'arena-gatos', 'Arena gatos', 72000),
  tx('2026-11-06', 'restaurantes', 'Café', 12000),
  tx('2026-11-07', 'viajes', 'Viaje Villa de Leyva', 215000),
  tx('2026-11-08', 'salidas', 'Salida cerro', 35000),
  tx('2026-11-09', 'almuerzos', 'Almuerzos semana', 92000),
  tx('2026-11-10', 'claro', 'Factura Claro', 70000),
  tx('2026-11-10', 'mercado', 'Tienda', 15000),
  tx('2026-11-11', 'transporte', 'Uber', 22000),
  tx('2026-11-12', 'almuerzos', 'Almuerzo con equipo', 45000),
  tx('2026-11-12', 'restaurantes', 'Postre', 10000),
  tx('2026-11-13', 'restaurantes', 'Pizza', 52000),
  tx('2026-11-14', 'ropa', 'Chaqueta', 340000),
  tx('2026-11-15', 'mercado', 'Mercado Éxito', 72000),
  tx('2026-11-15', 'salidas', 'Cerveza amigos', 48000),
  tx('2026-11-16', 'almuerzos', 'Almuerzos semana', 98000),
  tx('2026-11-17', 'transporte', 'Taxi', 18000),
  tx('2026-11-18', 'ropa', 'Medias', 20000),
  tx('2026-11-19', 'almuerzos', 'Almuerzo', 17000),
  tx('2026-11-19', 'transporte', 'Uber', 16000),
  tx('2026-11-20', 'almuerzos', 'Almuerzo', 18000),
  tx('2026-11-20', 'restaurantes', 'Café', 9000),
  tx('2026-11-21', 'almuerzos', 'Almuerzos semana', 134000),
  tx('2026-11-21', 'tecnologia', 'RAM portátil', 315000),
];

export const transactions = [...octoberTransactions, ...novemberTransactions];

let wishSeq = 0;
const wish = (name, priority) => ({
  id: `wish-${++wishSeq}`, name, price: 0, priority, savedAmount: 0, targetDate: null, status: 'pending',
  link: '', notes: '', createdAt: STAMP, updatedAt: STAMP, deleted: false,
});

export const wishlist = [
  wish('Celular', 1),
  wish('Bici', 2),
  wish('Whoop', 2),
  wish('Gafas natación', 3),
  wish('Rng', 3),
];
