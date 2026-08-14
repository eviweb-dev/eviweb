/**
 * One rule governs this file: when the portal changes shape, this client stops.
 *
 * The failure mode worth engineering against is not a crash, it is a scraper that
 * quietly returns `[]` after a redesign, and a study system downstream that concludes
 * you have no tests coming up. Every parser here would rather throw ShapeChanged with
 * the headings it actually found than hand back an empty array that looks like news.
 */

export class EviWebError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = new.target.name;
    Object.assign(this, details);
  }
}

/** The network, a timeout, or a 5xx that survived the retries. Try again later. */
export class TransportError extends EviWebError {}

/** The portal rejected the credentials. Retrying with the same ones will not help. */
export class AuthError extends EviWebError {}

/** We were logged in and now we are not. Callers may log in again and retry once. */
export class SessionExpired extends EviWebError {}

/**
 * The HTML is not what this client was written against: a table is missing, a heading
 * was renamed, a page moved. Carries what it looked for and what it found, because the
 * fix is nearly always one line in labels.js and the error should say which line.
 */
export class ShapeChanged extends EviWebError {
  constructor(message, details = {}) {
    super(message, details);
    const bits = [];
    if (details.expected) bits.push(`expected: ${format(details.expected)}`);
    if (details.found) bits.push(`found: ${format(details.found)}`);
    if (details.page) bits.push(`page: ${details.page}`);
    this.message = [message, ...bits].join('\n  ');
    this.message += '\n  Fix: PROTOCOL.md describes what this client expects.' +
      ' Run `npm run inspect` to see what your portal actually returned.';
  }
}

const format = (v) => (Array.isArray(v) ? v.map((x) => JSON.stringify(x)).join(', ') : String(v));
