// Vista Más (celular): acceso a Préstamos, Dólares, Análisis y Ajustes desde la barra inferior.
// En el PC esas secciones están en la barra lateral.

import { loanStatus, loansSummary, usdAccount } from '../analytics.js';
import { esc, money, dateLabel, usd } from '../format.js';
import { viewHead, CHEVRON } from './components.js';

const row = (href, icon, title, detail) => `
  <li><a class="list-row" href="${href}">
    <span class="row-icon" aria-hidden="true">${icon}</span>
    <span class="row-text"><strong>${esc(title)}</strong>${detail ? `<small>${detail}</small>` : ''}</span>
    ${CHEVRON}
  </a></li>`;

export function render(el, ctx) {
  const sum = loansSummary(loanStatus({ loans: ctx.loans, transactions: ctx.transactions, today: ctx.today }));
  const parts = [];
  if (sum.owed > 0) parts.push(`Debes ${esc(money(sum.owed))}`);
  if (sum.nextPayment) parts.push(`cuota ${esc(dateLabel(sum.nextPayment.date))}`);
  if (sum.owedToMe > 0) parts.push(`te deben ${esc(money(sum.owedToMe))}`);
  const loansDetail = parts.join(' · ') || (sum.activeCount ? 'Al día' : 'Lo que debes y te deben');
  const acc = usdAccount({ moves: ctx.usd, transactions: ctx.transactions });
  const usdDetail = acc.rows.length ? `Saldo ${esc(usd(acc.balanceCents))}` : 'Tu saldo en OnTop y lo que conviertes';

  el.innerHTML = `
    ${viewHead('Más')}
    <ul class="list-group">
      ${row('#/prestamos', '🏦', 'Préstamos', loansDetail)}
      ${row('#/dolares', '💵', 'Dólares (OnTop)', usdDetail)}
      ${row('#/analisis', '📈', 'Análisis', 'Tendencias, categorías y patrones')}
    </ul>
    <ul class="list-group">
      ${row('#/ajustes', '⚙️', 'Ajustes', 'Sincronización, metas, categorías, respaldo')}
    </ul>`;
}
