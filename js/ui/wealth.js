// Patrimonio: pestañas internas Préstamos y Dólares (cada una es su vista de siempre).

import * as loans from './loans.js';
import * as dollars from './usd.js';
import { subTabs } from './components.js';

export const TABS = [
  { id: 'prestamos', label: 'Préstamos', view: loans, usesMonth: false },
  { id: 'dolares', label: 'Dólares', view: dollars, usesMonth: false },
];

export function render(el, ctx) {
  const tab = TABS.find((t) => t.id === ctx.params.get('t')) || TABS[0];
  el.innerHTML = `${subTabs('Patrimonio', '#/patrimonio', TABS, tab.id)}<div class="subview"></div>`;
  tab.view.render(el.querySelector('.subview'), ctx);
}
