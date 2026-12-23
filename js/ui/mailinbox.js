// Bandeja de pagos detectados en los correos de Bancolombia: lo primero que se ve al entrar cuando hay pendientes.
// Cada pago llega con su fecha y monto del correo; aquí se le pone la descripción (y la categoría) y se registra,
// o se descarta. Nada se registra solo. Ver docs/EMAIL.md.

import * as store from '../store.js';
import { inboxToTransactions } from '../bancolombia.js';
import { TX, accountName, gmfAmount, gmfApplies } from '../model.js';
import { esc, money, dateLabel } from '../format.js';
import { openSheet, closeSheet, sheetHeader, toast, confirmDialog, readLocal, writeLocal } from './components.js';

export const GMF_KEY = 'finanzas.gmf';   // última elección de "Registrar 4x1000"

/** Pagos pendientes de confirmar (borradores de movimiento sin guardar), del más antiguo al más reciente. */
export async function pendingMail(data) {
  const inbox = data.settings?.mailInbox;
  if (!inbox || !Array.isArray(inbox.items) || !inbox.items.length) return [];
  // Los ya confirmados o descartados (incluso borrados) no vuelven: se compara contra todos los ids.
  const existingIds = new Set((await store.getAll('transactions', { includeDeleted: true })).map((t) => t.id));
  return inboxToTransactions(inbox, {
    existingIds,
    categories: data.categories,
    transactions: data.transactions,
    accountMap: data.settings?.mailAccountMap || {},
  }).txs;
}

/** Categorías de gasto, las más usadas primero (igual que en "Nuevo movimiento"). */
function expenseCategories(data) {
  const uses = new Map();
  for (const t of data.transactions) uses.set(t.categoryId, (uses.get(t.categoryId) || 0) + 1);
  return data.categories
    .filter((c) => c.type === TX.EXPENSE)
    .sort((a, b) => (uses.get(b.id) || 0) - (uses.get(a.id) || 0) || (a.order ?? 999) - (b.order ?? 999));
}

function card(tx, cats) {
  const isTransfer = tx.type === TX.TRANSFER;
  const catOptions = cats.map((c) => `<option value="${esc(c.id)}"${c.id === tx.categoryId ? ' selected' : ''}>${esc(c.icon)} ${esc(c.name)}</option>`).join('');
  return `<li class="mail-item" data-id="${esc(tx.id)}">
    <div class="mail-top">
      <span class="mail-date">${esc(dateLabel(tx.date))}</span>
      <strong class="mail-amt">${esc(money(tx.amount))}</strong>
    </div>
    ${isTransfer ? `<p class="hint">Traslado entre tus cuentas: ${esc(accountName(tx.accountId))} → ${esc(accountName(tx.toAccountId))}</p>` : ''}
    <label class="field">
      <span>Descripción</span>
      <input class="input" type="text" data-desc autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="done" value="${esc(tx.description)}">
    </label>
    ${isTransfer ? '' : `<label class="field"><span>Categoría</span><select class="input" data-cat>${catOptions}</select></label>`}
    ${gmfApplies(tx) ? `<label class="check"><input type="checkbox" data-gmf${readLocal(GMF_KEY) === '1' ? ' checked' : ''}> Registrar 4x1000 (${esc(money(gmfAmount(tx.amount)))})</label>` : ''}
    <div class="btn-row end">
      <button type="button" class="btn ghost danger small" data-skip>Descartar</button>
      <button type="button" class="btn primary small" data-ok>Registrar</button>
    </div>
  </li>`;
}

/**
 * Abre la bandeja. `drafts` = pendientes (de pendingMail). Al registrar se guarda el movimiento con el id del correo.
 * @param {{data:object, drafts:object[]}} opts
 */
export function openMailInbox({ data, drafts }) {
  const cats = expenseCategories(data);
  const left = new Map(drafts.map((t) => [t.id, t]));

  const root = openSheet(`
    ${sheetHeader('Pagos detectados en Bancolombia')}
    <p class="hint">Estos pagos llegaron a tu correo. La fecha y el monto son los del correo; ponle a cada uno la descripción que quieras y regístralo.</p>
    <ul class="mail-list">${drafts.map((t) => card(t, cats)).join('')}</ul>
    <div class="btn-row end sheet-actions">
      <button type="button" class="btn" data-close>Después</button>
      <button type="button" class="btn primary grow" data-all>Registrar todos</button>
    </div>`);

  const finish = () => {
    if (left.size) return;
    closeSheet();
    toast('Listo, no quedan pagos por revisar');
  };

  const fromCard = (li) => {
    const tx = left.get(li.dataset.id);
    const desc = li.querySelector('[data-desc]').value.trim();
    const cat = li.querySelector('[data-cat]')?.value;
    return { ...tx, description: desc || tx.description, categoryId: cat || tx.categoryId };
  };

  const register = async (li) => {
    const tx = fromCard(li);
    const saved = await store.put('transactions', tx);
    const gmf = li.querySelector('[data-gmf]');
    if (gmf) { await store.setGmf(saved, gmf.checked); writeLocal(GMF_KEY, gmf.checked ? '1' : '0'); }
    left.delete(li.dataset.id);
    li.remove();
  };

  root.addEventListener('click', async (e) => {
    const li = e.target.closest('.mail-item');
    if (e.target.closest('[data-ok]') && li) {
      try { await register(li); } catch { toast('No se pudo registrar. Intenta de nuevo.'); return; }
      finish();
    } else if (e.target.closest('[data-skip]') && li) {
      const ok = await confirmDialog({ title: '¿Descartar este pago?', message: 'No se registrará en la app y no volverá a aparecer.', ok: 'Descartar', danger: true });
      if (!ok) return;
      const tx = left.get(li.dataset.id);
      await store.put('transactions', { ...tx, deleted: true });   // tumba: así no reaparece, tampoco en otros dispositivos
      left.delete(li.dataset.id);
      li.remove();
      finish();
    } else if (e.target.closest('[data-all]')) {
      const items = [...root.querySelectorAll('.mail-item')];
      try { for (const item of items) await register(item); } catch { toast('No se pudieron registrar todos. Revisa la lista.'); return; }
      finish();
    }
  });
}
