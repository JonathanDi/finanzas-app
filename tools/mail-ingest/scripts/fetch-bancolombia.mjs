// Lee de Gmail (IMAP, solo lectura) las notificaciones de Bancolombia y OnTop y actualiza bancolombia-pending.json.
// Corre dentro del workflow de GitHub Actions del repo privado finanzas-data. Solo guarda los campos extraídos
// (monto, fecha, comercio/llave, cuenta): el cuerpo de los correos nunca se escribe ni se imprime.
//
// Entorno: GMAIL_USER, GMAIL_APP_PASSWORD (contraseña de aplicación), PARSER_DIR (checkout de finanzas-app),
//          INBOX_OUT (archivo a escribir, por defecto bancolombia-pending.json), LOOKBACK_DAYS (por defecto 7).

import { readFile, writeFile, appendFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';

const { GMAIL_USER, GMAIL_APP_PASSWORD, PARSER_DIR, GITHUB_OUTPUT } = process.env;
const OUT = process.env.INBOX_OUT || 'bancolombia-pending.json';
const DAYS = Math.max(1, Math.min(30, Number(process.env.LOOKBACK_DAYS) || 7));
if (!GMAIL_USER || !GMAIL_APP_PASSWORD || !PARSER_DIR) {
  console.error('Faltan GMAIL_USER, GMAIL_APP_PASSWORD o PARSER_DIR.');
  process.exit(2);
}

const parser = (file) => import(pathToFileURL(join(resolve(PARSER_DIR), 'js', file)).href);
const { classifyMail, mergeInbox, SENDER_DOMAIN } = await parser('bancolombia.js');
const { ONTOP_SENDER, isOntopDomain } = await parser('ontop.js');

/** Authentication-Results que Gmail añadió al recibir el mensaje: el de más arriba cuyo authserv-id es mx.google.com.
 *  Los que trae el remitente van más abajo y se ignoran (se pueden falsificar). */
function gmailAuthResults(source) {
  const head = source.toString('latin1').split(/\r?\n\r?\n/, 1)[0].replace(/\r?\n[ \t]+/g, ' ');
  for (const line of head.split(/\r?\n/)) {
    const m = /^authentication-results:\s*(.*)$/i.exec(line);
    if (m && /^mx\.google\.com\b/i.test(m[1].trim())) return m[1];
  }
  return '';
}

/** Texto de un correo. Muchos llegan solo en HTML y la librería deja `text` vacío: en ese caso se limpia el HTML. */
function htmlToPlain(html) {
  return String(html || '')
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&([aeiou])acute;/gi, (_, v) => ({ a: 'á', e: 'é', i: 'í', o: 'ó', u: 'ú' })[v.toLowerCase()]).replace(/&ntilde;/gi, 'ñ')   // &oacute; → ó
    .replace(/&nbsp;/gi, ' ').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/gi, '&');
}
const bodyText = (mail) => (mail.text && mail.text.trim()) || htmlToPlain(mail.html);

/** Solo para diagnóstico: la frase del correo con dígitos y nombres tapados, para ver el formato sin exponer datos. */
function maskForDiag(text) {
  const KEEP = new Set(['QR', 'PSE', 'ATM', 'COP', 'USD', 'SMS']);
  const flat = String(text || '').replace(/\s+/g, ' ');
  const at = flat.search(/Bancolombia:|Amount sent/i);
  const head = 'Bancolombia: '.length;   // el verbo que sigue ("Compraste", "Transferiste"…) es justo lo que hay que ver
  return (at >= 0 ? flat.slice(at) : flat).slice(0, 260)
    .replace(/\d/g, '#')
    .replace(/\b[A-ZÁÉÍÓÚÑ]{2,}\b/g, (w) => (KEEP.has(w) ? w : 'XXX'))
    .replace(/(?<=\S )[A-ZÁÉÍÓÚÑ][a-záéíóúñ]+/g, (w, off) => (at >= 0 && off === head ? w : 'Xxx'));
}
const DIAGNOSE = process.env.DIAGNOSE === 'true';

let prev = null;
try { prev = JSON.parse(await readFile(OUT, 'utf8')); } catch { /* primera vez */ }

const client = new ImapFlow({ host: 'imap.gmail.com', port: 993, secure: true, auth: { user: GMAIL_USER, pass: GMAIL_APP_PASSWORD }, logger: false });
const items = [];
const unrecognized = [];
let scanned = 0;
await client.connect();
try {
  // "Todos los mensajes" cubre también lo que un filtro archivó; el nombre depende del idioma, por eso se busca por rol.
  const all = (await client.list()).find((b) => b.specialUse === '\\All')?.path || 'INBOX';
  const lock = await client.getMailboxLock(all, { readOnly: true });
  try {
    const uids = await client.search({ gmraw: `(from:${SENDER_DOMAIN} OR from:${ONTOP_SENDER}) newer_than:${DAYS}d` }, { uid: true });
    if (uids?.length) {
      for await (const msg of client.fetch(uids, { uid: true, emailId: true, internalDate: true, source: true }, { uid: true })) {
        scanned++;
        const mail = await simpleParser(msg.source);
        const from = mail.from?.value?.[0]?.address || '';
        const ontop = isOntopDomain(from);
        // En OnTop se leen las dos versiones del cuerpo: el texto plano puede venir sin los datos del envío.
        const text = ontop ? `${mail.text || ''} ${htmlToPlain(mail.html)}` : bodyText(mail);
        const r = classifyMail({
          id: msg.emailId,
          from,
          authResults: gmailAuthResults(msg.source),
          text,
          receivedAt: new Date(msg.internalDate).toISOString(),
        });
        if (ontop && r.entry?.reason === 'ignored') continue;   // publicidad, seguridad…: ni se anota
        (r.kind === 'item' ? items : unrecognized).push(r.kind === 'item' ? r.item : r.entry);
        if (DIAGNOSE && r.kind === 'unrecognized') console.log(`DIAG [${r.entry.reason}] (texto ${String(mail.text || '').length}, html ${String(mail.html || '').length}) ${maskForDiag(text)}`);
      }
    }
  } finally { lock.release(); }
} finally { await client.logout().catch(() => {}); }

const res = mergeInbox(prev, { items, unrecognized }, new Date().toISOString());
if (res.changed) await writeFile(OUT, JSON.stringify(res.inbox, null, 2) + '\n');
console.log(`Correos leídos: ${scanned} · movimientos nuevos: ${res.added} · no reconocidos nuevos: ${res.addedUnrecognized} · archivo ${res.changed ? 'actualizado' : 'sin cambios'}`);
if (res.addedUnrecognized) {
  const reasons = unrecognized.filter((u) => !['ignored', 'credit-card'].includes(u.reason) && !(prev?.unrecognized || []).some((p) => p.id === u.id)).map((u) => `${u.id}:${u.reason}`);
  console.log(`::warning::Correos de Bancolombia u OnTop que no se pudieron leer (id:motivo): ${reasons.join(', ')}`);
}
if (GITHUB_OUTPUT) await appendFile(GITHUB_OUTPUT, `added=${res.added}\nunrecognized=${res.addedUnrecognized}\n`);
