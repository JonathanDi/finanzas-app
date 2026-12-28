// Cuadrar saldos: escribes lo que de verdad tienes en una cuenta y la app registra la diferencia como un ajuste.

import * as store from '../store.js';
import { accountBalances, openingsFromSettings, usdAccount } from '../analytics.js';
import { ACCOUNTS, ONTOP, WALLETS, walletOf, usdTransferRows, buildAdjustment, parseUsdCents } from '../model.js';
import { esc, money, usd, usdPlain, number, dateLabel } from '../format.js';
import { openSheet, closeSheet, sheetHeader, toast, parseMoney } from './components.js';
import { saveMove, removeMove } from './usd.js';

const RECENT = 6;

function balances(data, today) {
  const upTo = (x) => x && !x.deleted && x.date <= today;
  const pesos = accountBalances({ transactions: data.transactions, usd: data.usd, loans: data.loans, openings: openingsFromSettings(data.settings), today });
  const ontop = usdAccount({ moves: data.usd.filter(upTo), transactions: data.transactions.filter(upTo) }).balanceCents;
  return (id) => (id === ONTOP.id ? ontop : pesos[id]);
}

async function freshData() {
  const [transactions, usdMoves, loans, settings] = await Promise.all([store.getAll('transactions'), store.getAll('usd'), store.getAll('loans'), store.getSettings()]);
  return { transactions, usd: usdMoves, loans, settings };
}

export function openReconcile({ data, today }) {
  const upTo = (x) => x && !x.deleted && x.date <= today;
  let appValue = balances(data, today);
  const fmt = (id, v) => `${v < 0 ? '−' : ''}${id === ONTOP.id ? usd(Math.abs(v)) : money(Math.abs(v))}`;

  const root = openSheet(`
    ${sheetHeader('Cuadrar saldos')}
    <form novalidate>
      <label class="field"><span>Cuenta</span><select class="input" name="wallet">${WALLETS.map((w) => `<option value="${w.id}">${w.icon} ${esc(w.name)}</option>`).join('')}</select></label>
      <p>Según la app: <strong class="num" data-app></strong></p>
      <label class="field"><span>Lo que de verdad tienes</span><input class="input money-input" name="real" type="text" autocomplete="off"></label>
      <p class="hint" data-diff></p>
      <h3 class="section-title">Últimos movimientos de la cuenta</h3>
      <ul class="rec-list" data-recent></ul>
      <div class="btn-row end sheet-actions"><button type="submit" class="btn primary grow" disabled>Registrar ajuste</button></div>
    </form>`);

  const form = root.querySelector('form');
  const { wallet, real } = form.elements;
  const button = form.querySelector('[type="submit"]');
  const realValue = () => (real.value.trim() === '' ? null : wallet.value === ONTOP.id ? parseUsdCents(real.value) : parseMoney(real.value));

  const paintDiff = () => {
    const v = realValue();
    const id = wallet.value;
    const diff = v === null ? 0 : v - appValue(id);
    button.disabled = !diff;
    form.querySelector('[data-diff]').textContent = v === null ? 'Revisa primero si falta algún movimiento; el ajuste es para lo que no puedas identificar.'
      : !diff ? 'Cuadra ✓'
        : `${diff > 0 ? 'Tienes' : 'Te faltan'} ${fmt(id, Math.abs(diff))}${diff > 0 ? ' de más' : ''}. ${id === ONTOP.id ? 'El ajuste solo cambia el saldo.' : `Se registra como ${diff > 0 ? 'ingreso' : 'gasto'} en el mes de hoy.`}`;
  };
  const paint = () => {
    const id = wallet.value;
    form.querySelector('[data-app]').textContent = fmt(id, appValue(id));
    real.value = '';
    real.inputMode = id === ONTOP.id ? 'decimal' : 'numeric';
    real.placeholder = id === ONTOP.id ? usdPlain(Math.max(appValue(id), 0)) || '0,00' : number(Math.max(appValue(id), 0));
    const rows = [...data.transactions, ...usdTransferRows(data.usd)]
      .filter((t) => upTo(t) && (walletOf(t) === id || t.toAccountId === id))
      .sort((a, b) => b.date.localeCompare(a.date) || String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, RECENT);
    form.querySelector('[data-recent]').innerHTML = rows.map((t) => {
      const out = t.type === 'expense' || (t.type === 'transfer' && t.toAccountId !== id);
      const amount = id === ONTOP.id ? usd(t.usdMove ? t.cents : t.usdCents || data.usd.find((m) => m.id === t.usdMoveId)?.cents || 0) : money(t.amount);
      return `<li><span>${esc(dateLabel(t.date))} · ${esc(t.description || 'Movimiento')}</span><span class="num">${out ? '−' : '+'}${esc(amount)}</span></li>`;
    }).join('') || '<li class="muted">Sin movimientos</li>';
    paintDiff();
  };
  wallet.addEventListener('change', paint);
  real.addEventListener('input', paintDiff);
  paint();

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = realValue();
    if (v === null || button.disabled) return;
    button.disabled = true;   // un doble toque no crea dos ajustes
    // La hoja puede llevar rato abierta: si llegó algo por sincronización, se muestra antes de ajustar.
    data = await freshData();
    const shown = appValue(wallet.value);
    appValue = balances(data, today);
    if (appValue(wallet.value) !== shown) {
      const typed = real.value;
      paint();
      real.value = typed;
      paintDiff();
      return toast('El saldo cambió mientras tanto. Revisa la diferencia.');
    }
    const built = buildAdjustment({ walletId: wallet.value, diff: v - shown, date: today });
    if (!built) return;
    let undo;
    if (built.move) { await saveMove(built.move); undo = () => removeMove(built.move); } else {
      const saved = await store.put('transactions', built.tx);
      undo = () => store.remove('transactions', saved.id);
    }
    closeSheet();
    toast(`${ACCOUNTS.find((a) => a.id === wallet.value)?.name || ONTOP.name} cuadrada ✓`, { actionLabel: 'Deshacer', onAction: undo });
  });
}
