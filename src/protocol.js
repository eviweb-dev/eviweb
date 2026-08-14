/**
 * The wire format. Nothing here talks to the network; it only builds and reads bodies.
 *
 * EviWeb is one CGI endpoint that takes four form fields and answers with an HTML page
 * whose only real content is a payload string. See PROTOCOL.md for how this was worked
 * out. Keeping it in one file means the awkward parts of a 2005 protocol are in one
 * place instead of smeared through the client.
 */
import { ShapeChanged } from './errors.js';

/** The session id before you have one. */
export const NO_SESSION = '000:-:0000000000';

/** Characters the portal escapes as ~NN, by their index in this string. */
const ESCAPED = '\n"\'<>%?#&,:;äöüÄÖÜß';

/**
 * The portal's own text encoding, applied to the password at login.
 *
 * Only punctuation is affected, so most passwords pass through untouched. A literal `~`
 * is dropped rather than escaped, which is what the original does: a password with a
 * tilde in it cannot be typed into this portal correctly either.
 */
export function encodeText(text) {
  return [...String(text)]
    .filter((c) => c !== '~')
    .map((c) => {
      const i = ESCAPED.indexOf(c);
      return i < 0 ? c : `~${String(i).padStart(2, '0')}`;
    })
    .join('');
}

/**
 * A request body.
 *
 * Built by hand rather than with URLSearchParams because the CGI wants `:`, `|`, `\`
 * and `$` literally in the payload; percent-escaping them comes back as "Napaka pri
 * prenosu parametrov". Only the three characters that would break field splitting are
 * escaped.
 */
export function body({ cid = NO_SESSION, year = '', action, payload = '' }) {
  const esc = (s) => String(s).replace(/&/g, '%26').replace(/=/g, '%3D').replace(/ /g, '+');
  return `CID=${esc(cid)}&ASY=${esc(year)}&ACT=${esc(action)}&PMD=${esc(payload)}`;
}

/**
 * The reply, which arrives as a tiny HTML page wrapping two things: a payload string,
 * and a JavaScript call naming what happened. The name is the status, not the HTTP
 * code, which is always 200 even when the login was refused.
 */
export function reply(html) {
  const data = html.match(/<span id=['"]data['"]>([\s\S]*?)<\/span>/)?.[1];
  // Lazy up to the closing quote-paren: the argument carries an HTML fragment with
  // double quotes in it, so anything stricter stops at the first attribute.
  const fun = html.match(/parent\.Parse\('([\s\S]*?)'\s*\)/)?.[1];
  if (data === undefined || fun === undefined) {
    throw new ShapeChanged('Reply is not in the expected form', {
      expected: "a <span id='data'> payload and a parent.Parse(...) call",
      found: html.slice(0, 200).replace(/\s+/g, ' ')
    });
  }
  // 'loginACK-EviWebPUB_MainWin-<iframe...>' carries render instructions after the name.
  return { fun: fun.split('-')[0], data, tokens: tokens(data) };
}

/** The leading `TOKEN=value;` pairs: session, ids, errors. */
export function tokens(data) {
  const out = {};
  // Three letters mostly, but SOLE is four: anchoring at exactly three would read it
  // as a token called OLE.
  for (const m of String(data).matchAll(/([A-Z]{3,})=([^;]*);/g)) {
    if (!(m[1] in out)) out[m[1]] = m[2];   // first wins; DATA= may contain more pairs
  }
  return out;
}

/**
 * The `DATA=` part of a payload, as an ordered list of `{ token, fields }`.
 *
 * The order matters and the token names do not repeat meaningfully: the portal reads
 * these positionally, one `EWTokenTable()` call at a time, so this preserves the
 * sequence rather than building a map.
 */
export function segments(data) {
  const at = String(data).indexOf('DATA=');
  if (at === -1) return [];
  return String(data).slice(at + 5).split('::')
    .filter((s) => s.includes('='))
    .map((segment) => {
      const eq = segment.indexOf('=');
      const value = segment.slice(eq + 1);
      return {
        token: segment.slice(0, eq),
        value,
        fields: value === '' ? [] : value.split('|')
      };
    });
}

/**
 * Records out of one flat field list.
 *
 * Every table in this protocol is a flat array read in fixed-size strides, so a wrong
 * stride silently produces plausible nonsense: right number of rows, fields shifted by
 * one. Hence the check, which is the difference between a loud failure and a gradebook
 * that quietly attributes every mark to the wrong subject.
 */
export function chunk(fields, stride, what = 'record') {
  if (fields.length % stride !== 0) {
    throw new ShapeChanged(`The ${what} table does not divide into rows`, {
      expected: `a multiple of ${stride} fields`,
      found: `${fields.length} fields, leaving ${fields.length % stride} over`
    });
  }
  const rows = [];
  for (let i = 0; i < fields.length; i += stride) rows.push(fields.slice(i, i + stride));
  return rows;
}

/** `2. 10. 2025 13.41.08` as an ISO timestamp. Dates elsewhere already arrive as ISO. */
export function timestamp(value) {
  const m = String(value ?? '').match(/(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})(?:\s+(\d{1,2})\.(\d{2})\.(\d{2}))?/);
  if (!m) return null;
  const [, d, mo, y, h, min, s] = m;
  const pad = (n) => String(n).padStart(2, '0');
  const date = `${y}-${pad(mo)}-${pad(d)}`;
  return h === undefined ? date : `${date}T${pad(h)}:${min}:${s}`;
}
