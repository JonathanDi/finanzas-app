// Planificación: pestañas internas Presupuesto y Deseos (cada una es su vista de siempre).

import * as budget from './budget.js';
import * as wishlist from './wishlist.js';
import { subTabs } from './components.js';

export const TABS = [
  { id: 'presupuesto', label: 'Presupuesto', view: budget, usesMonth: true },
  { id: 'deseos', label: 'Deseos', view: wishlist, usesMonth: false },
];

export function render(el, ctx) {
  const tab = TABS.find((t) => t.id === ctx.params.get('t')) || TABS[0];
  el.innerHTML = `${subTabs('Planificación', '#/planificacion', TABS, tab.id)}<div class="subview"></div>`;
  tab.view.render(el.querySelector('.subview'), ctx);
}
