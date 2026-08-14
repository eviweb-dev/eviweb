/**
 * The transport: a cookie jar, one request at a time, and a deliberate pause between
 * them.
 *
 * The pause is not politeness theatre. This talks to a school server that was sized for
 * a few hundred people clicking, and the fastest way to get a student client banned for
 * everyone is to make it look like a load test. One request every three seconds reads a
 * whole year in under a minute, which is fast enough for something you run nightly.
 */
import { TransportError } from './errors.js';

const VERSION = '0.1.0';

const DEFAULTS = {
  minGapMs: 3000,
  timeoutMs: 20000,
  retries: 2,
  backoffMs: 1000,
  maxRedirects: 5,
  userAgent: `eviweb/${VERSION} (read-only school portal client)`
};

/** Statuses worth trying again. Anything else is an answer, even if it is a bad one. */
const RETRYABLE = new Set([429, 500, 502, 503, 504]);

/**
 * Cookies, scoped by host and path the way a browser scopes them.
 *
 * Host scoping is a security property, not tidiness: if the portal ever redirects to a
 * third party, the session cookie must not follow it there.
 */
export class CookieJar {
  #jar = new Map();   // host -> Map(name -> { value, path, expires })

  store(setCookies, url) {
    for (const line of setCookies) {
      const [pair, ...rest] = line.split(';');
      const eq = pair.indexOf('=');
      if (eq < 1) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();

      const attrs = {};
      for (const part of rest) {
        const i = part.indexOf('=');
        const k = (i === -1 ? part : part.slice(0, i)).trim().toLowerCase();
        attrs[k] = i === -1 ? true : part.slice(i + 1).trim();
      }

      const host = url.hostname;
      if (!this.#jar.has(host)) this.#jar.set(host, new Map());
      const forHost = this.#jar.get(host);

      const expires = attrs['max-age'] !== undefined
        ? Date.now() + Number(attrs['max-age']) * 1000
        : attrs.expires ? Date.parse(attrs.expires) : null;

      if (expires !== null && Number.isFinite(expires) && expires <= Date.now()) {
        forHost.delete(name);          // the server is clearing it, usually on logout
        continue;
      }
      forHost.set(name, { value, path: attrs.path || '/', expires });
    }
  }

  header(url) {
    const forHost = this.#jar.get(url.hostname);
    if (!forHost) return '';
    const now = Date.now();
    const out = [];
    for (const [name, c] of forHost) {
      if (c.expires && c.expires <= now) { forHost.delete(name); continue; }
      if (!url.pathname.startsWith(c.path.replace(/\/$/, '') || '/')) continue;
      out.push(`${name}=${c.value}`);
    }
    return out.join('; ');
  }

  names(host) {
    return [...(this.#jar.get(host)?.keys() ?? [])];
  }

  clear() {
    this.#jar.clear();
  }
}

export class Http {
  #lastAt;
  #queue;

  constructor(options = {}) {
    this.options = { ...DEFAULTS, ...options };
    this.jar = options.jar ?? new CookieJar();
    this.baseUrl = options.baseUrl ? new URL(options.baseUrl) : null;
    this.onRequest = options.onRequest ?? null;
    this.lastUrl = this.baseUrl;
    this.#lastAt = 0;
    this.#queue = Promise.resolve();
  }

  /** Resolve against the last page fetched, which is what a relative href means. */
  url(target) {
    return new URL(target, this.lastUrl ?? this.baseUrl ?? undefined);
  }

  get(target, opts) {
    return this.request(target, { ...opts, method: 'GET' });
  }

  post(target, form, opts) {
    return this.request(target, { ...opts, method: 'POST', form });
  }

  /**
   * One request, redirects followed by hand.
   *
   * By hand because `redirect: 'follow'` drops the Set-Cookie of every intermediate
   * hop, and login flows here are a POST that 302s to the page that actually issues
   * the session cookie. Following them manually is the only way to keep it.
   */
  async request(target, { method = 'GET', form, body: rawBody, headers = {} } = {}) {
    let url = this.url(target);
    // `body` sends a pre-built string untouched. Needed for CGIs that decode their
    // own form data loosely and choke on a percent-escaped \ or | in a value.
    let body = rawBody ?? (form ? new URLSearchParams(form).toString() : undefined);
    let verb = method;
    const trail = [];

    for (let hop = 0; hop <= this.options.maxRedirects; hop++) {
      const res = await this.#send(url, verb, body, headers);
      trail.push({ status: res.status, url: url.toString() });

      const location = res.headers.get('location');
      if (!location || res.status < 300 || res.status >= 400) {
        this.lastUrl = url;
        return { status: res.status, url: url.toString(), headers: res.headers, text: await res.text(), trail };
      }

      url = new URL(location, url);
      // 303, and in practice 302 after a POST, continue as a GET with no body.
      if (res.status !== 307 && res.status !== 308) { verb = 'GET'; body = undefined; }
      await res.arrayBuffer();     // release the socket before the next hop
    }
    throw new TransportError(`More than ${this.options.maxRedirects} redirects`, { trail });
  }

  /** Rate limit, send, retry. Every request in a client goes through here in order. */
  #send(url, method, body, headers) {
    const run = async () => {
      const wait = this.#lastAt + this.options.minGapMs - Date.now();
      if (wait > 0) await sleep(wait);

      let lastError;
      for (let attempt = 0; attempt <= this.options.retries; attempt++) {
        if (attempt) await sleep(this.#backoff(attempt, lastError));
        this.#lastAt = Date.now();
        this.onRequest?.({ method, url: url.toString(), attempt });

        const cookie = this.jar.header(url);
        let res;
        try {
          res = await fetch(url, {
            method,
            body,
            redirect: 'manual',
            signal: AbortSignal.timeout(this.options.timeoutMs),
            headers: {
              'user-agent': this.options.userAgent,
              'accept': 'text/html,application/xhtml+xml,*/*;q=0.8',
              'accept-language': 'sl,en;q=0.7',
              ...(body === undefined ? {} : { 'content-type': 'application/x-www-form-urlencoded' }),
              ...(cookie ? { cookie } : {}),
              ...headers
            }
          });
        } catch (cause) {
          lastError = new TransportError(`${method} ${url.pathname} failed: ${cause.message}`, { cause });
          continue;
        }

        const setCookies = res.headers.getSetCookie?.() ?? [];
        if (setCookies.length) this.jar.store(setCookies, url);

        if (res.status >= 400) {
          const failure = new TransportError(`${method} ${url.pathname} returned ${res.status}`, {
            status: res.status,
            retryAfter: Number(res.headers.get('retry-after')) || null
          });
          await res.arrayBuffer();
          if (RETRYABLE.has(res.status) && attempt < this.options.retries) {
            lastError = failure;
            continue;
          }
          // Never hand an error page back to a parser: read as HTML, a 503 looks
          // exactly like a school where nobody has any grades.
          throw failure;
        }
        return res;
      }
      throw lastError;
    };

    // Serialised, so the gap between requests is real rather than per-caller.
    const result = this.#queue.then(run, run);
    this.#queue = result.then(() => undefined, () => undefined);
    return result;
  }

  /** Exponential, but a server that sent Retry-After gets to pick. */
  #backoff(attempt, lastError) {
    if (lastError?.retryAfter) return Math.min(lastError.retryAfter * 1000, 60000);
    return Math.min(this.options.backoffMs * 2 ** attempt, 15000);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
