/**
 * eviweb: a read-only client for EviWeb (Slemi) school portals.
 *
 * ```js
 * import { createClient } from 'eviweb';
 *
 * const school = createClient({ baseUrl, username, password });
 * const { rows } = await school.grades();
 * await school.logout();
 * ```
 *
 * The protocol underneath is documented in PROTOCOL.md. It is exported too, because
 * the useful thing to reuse at another school is usually one layer down.
 */
export { EviWeb, SECTIONS } from './client.js';
export { clientFromEnv, loadEnv } from './env.js';
export { AuthError, EviWebError, SessionExpired, ShapeChanged, TransportError } from './errors.js';
export { CookieJar, Http } from './http.js';
export { NO_SESSION, body, chunk, encodeText, reply, segments, timestamp, tokens } from './protocol.js';
export { absences, assessments, grades } from './records.js';

import { EviWeb } from './client.js';

export function createClient(options) {
  return new EviWeb(options);
}
