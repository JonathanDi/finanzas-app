// Auto-categorización y parser de entrada rápida ("almuerzo 17k"). Funciones puras.
// Ver contrato en ARCHITECTURE.md.

// Sufijos de monto, separados ("17 mil") o pegados ("17k", "1,2m").
const MULTIPLIERS = {
  k: 1e3, mil: 1e3, luca: 1e3, lucas: 1e3,
  m: 1e6, mm: 1e6, millon: 1e6, 'millón': 1e6, millones: 1e6, palo: 1e6, palos: 1e6,
};
const isSuffix = (s) => Object.prototype.hasOwnProperty.call(MULTIPLIERS, s);
const MONEY_TOKEN = /^\$?(\d[\d.,]*)([a-zñó]*)$/i;
const STOPWORDS = new Set(['de', 'del', 'la', 'el', 'los', 'las', 'en', 'con', 'para', 'por', 'y', 'un', 'una', 'al', 'a']);
const MIN_TOKEN_LEN = 3;
const HISTORY_EXACT_WEIGHT = 3;
const HISTORY_TRUST = 0.5;   // confianza mínima para preferir el historial sobre las keywords

/**
 * Normaliza texto para comparar: minúsculas, sin tildes, sin números ni puntuación, espacios simples.
 * @param {string} text
 * @returns {string}
 */
export function normalize(text) {
  return String(text ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z]+/g, ' ')
    .trim();
}

/**
 * Convierte "35.000", "35,000", "1,2", "1.5", "1.234,56" a número.
 * Formato colombiano: '.' miles y ',' decimal; un separador seguido de exactamente 3 dígitos
 * (en todos sus grupos) se toma como separador de miles.
 */
function parseNumber(raw) {
  const s = raw.replace(/[.,]+$/, '');
  const hasDot = s.includes('.');
  const hasComma = s.includes(',');
  let normalized;
  if (hasDot && hasComma) {
    const decimalSep = s.lastIndexOf(',') > s.lastIndexOf('.') ? ',' : '.';
    const thousandsSep = decimalSep === ',' ? '.' : ',';
    normalized = s.split(thousandsSep).join('').replace(decimalSep, '.');
  } else if (hasDot || hasComma) {
    const sep = hasDot ? '.' : ',';
    const groups = s.split(sep);
    const isThousands = groups.slice(1).every((g) => g.length === 3);
    normalized = isThousands ? groups.join('') : groups.join('.');
  } else {
    normalized = s;
  }
  const n = Number(normalized);
  return Number.isFinite(n) ? n : null;
}

/** Interpreta un token (y opcionalmente el siguiente como sufijo) como monto. */
function readMoneyToken(token, next) {
  const m = MONEY_TOKEN.exec(token);
  if (!m) return null;
  const [, digits, attached] = m;
  let suffix = attached.toLowerCase();
  let consumesNext = false;
  if (suffix && !isSuffix(suffix)) return null;
  if (!suffix && next && isSuffix(next.toLowerCase())) {
    suffix = next.toLowerCase();
    consumesNext = true;
  }
  const n = parseNumber(digits);
  if (n === null) return null;
  return {
    value: Math.round(n * (suffix ? MULTIPLIERS[suffix] : 1)),
    hasSuffix: !!suffix,
    leadingZero: /^0\d/.test(digits),
    consumesNext,
  };
}

/**
 * Separa monto y descripción de una entrada rápida.
 * Prefiere tokens con sufijo (k, m, mil) y luego tokens ≥ 1.000; entre ellos, el mayor.
 * Los números pequeños (p. ej. "09") se quedan en la descripción.
 * @param {string} text p. ej. "almuerzo 17000", "17k almuerzo", "mercado 1,2m", "$50.000 café"
 * @returns {{amount:number|null, description:string}}
 */
export function parseQuickEntry(text) {
  const tokens = String(text ?? '').trim().split(/\s+/).filter((t) => t && t !== '$');
  const candidates = [];
  tokens.forEach((token, index) => {
    const parsed = readMoneyToken(token, tokens[index + 1]);
    if (parsed && parsed.value > 0) candidates.push({ ...parsed, index });
  });

  const tier = (c) => (c.hasSuffix ? 2 : c.value >= 1000 ? 1 : 0);
  const best = candidates
    .filter((c) => tier(c) > 0 || !c.leadingZero)
    .sort((a, b) => tier(b) - tier(a) || b.value - a.value || b.index - a.index)[0];
  if (!best) return { amount: null, description: tokens.join(' ') };

  const used = new Set([best.index, ...(best.consumesNext ? [best.index + 1] : [])]);
  return {
    amount: best.value,
    description: tokens.filter((_, i) => !used.has(i)).join(' '),
  };
}

const tokenize = (normalizedText) => normalizedText
  .split(' ')
  .filter((t) => t.length >= MIN_TOKEN_LEN && !STOPWORDS.has(t));

/** Puntaje por categoría según descripciones de transacciones anteriores. */
function historyScores(norm, transactions, allowed) {
  const queryTokens = new Set(tokenize(norm));
  const scores = new Map();
  for (const tx of transactions || []) {
    if (!tx || tx.deleted || !tx.description || !allowed.has(tx.categoryId)) continue;
    const other = normalize(tx.description);
    let weight = 0;
    if (other === norm) {
      weight = HISTORY_EXACT_WEIGHT;
    } else if (queryTokens.size) {
      const shared = tokenize(other).filter((t) => queryTokens.has(t));
      weight = new Set(shared).size / queryTokens.size;
    }
    if (weight > 0) scores.set(tx.categoryId, (scores.get(tx.categoryId) || 0) + weight);
  }
  return scores;
}

/** Mejor coincidencia de keyword (la más larga gana). */
function keywordMatch(norm, categories) {
  const haystack = ` ${norm} `;
  let best = null;
  for (const cat of categories) {
    for (const kw of cat.keywords || []) {
      const nk = normalize(kw);
      if (!nk || !haystack.includes(` ${nk} `)) continue;
      if (!best || nk.length > best.length) best = { categoryId: cat.id, length: nk.length, multiword: nk.includes(' ') };
    }
  }
  return best;
}

/**
 * Sugiere categoría para una descripción: primero el historial del usuario, luego keywords.
 * @param {string} description
 * @param {object} opts
 * @param {object[]} opts.categories
 * @param {object[]} [opts.transactions] historial para aprender de categorizaciones previas
 * @param {'expense'|'income'} [opts.type] restringe a categorías de ese tipo
 * @returns {{categoryId:string|null, confidence:number, source:'history'|'keyword'|null}}
 */
export function suggestCategory(description, { categories = [], transactions = [], type } = {}) {
  const none = { categoryId: null, confidence: 0, source: null };
  const norm = normalize(description);
  if (!norm) return none;

  const cats = categories.filter((c) => c && !c.deleted && (!type || c.type === type));
  const allowed = new Set(cats.map((c) => c.id));

  let history = null;
  const scores = historyScores(norm, transactions, allowed);
  if (scores.size) {
    const [[categoryId, top]] = [...scores.entries()].sort((a, b) => b[1] - a[1]);
    const total = [...scores.values()].reduce((a, b) => a + b, 0);
    const strength = Math.min(1, top / HISTORY_EXACT_WEIGHT);
    history = { categoryId, confidence: Number(((top / total) * strength).toFixed(2)), source: 'history' };
  }
  if (history && history.confidence >= HISTORY_TRUST) return history;

  const kw = keywordMatch(norm, cats);
  if (kw) return { categoryId: kw.categoryId, confidence: kw.multiword ? 0.85 : 0.7, source: 'keyword' };
  return history || none;
}
