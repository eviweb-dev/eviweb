/**
 * The client: log in, load the environment, ask for data.
 *
 * Three things have to be threaded through every request and all three are easy to get
 * wrong quietly:
 *
 * - the session id, which the server hands back renumbered on every reply
 * - the identity prefix `<student>;<role>=US$R;`, which the portal's logged-in frame
 *   adds to every payload and without which the CGI answers "Napaka pri prenosu
 *   parametrov" for everything
 * - the programme id, which only arrives with the environment after login
 *
 * So the order is fixed: login, environment, then data. Anything else is a parameter
 * error dressed up as a 200.
 */
import { AuthError, EviWebError, SessionExpired, ShapeChanged } from './errors.js';
import { Http } from './http.js';
import { absences, assessments, grades } from './records.js';
import { NO_SESSION, body, encodeText, reply } from './protocol.js';

/** What the portal calls each thing, and how this client names it. */
export const SECTIONS = {
  grades: { action: 'getPUBGrades', decode: grades },
  absences: { action: 'getPUBViewAbsence', decode: absences },
  assessments: { action: 'getPUBCrossTab', decode: assessments }
};

/** The version handshake the student frame sends. Cosmetic to the CGI, but expected. */
const CLIENT_VERSION = '$JSC$..\\EWePortal\\scripts\\EWDePortal.js|120;';

const LOGIN_FAILURES = {
  loginNAK: 'The portal rejected your username or password',
  loginEXP: 'This account has expired',
  loginNAV: 'This account is not permitted to sign in',
  loginLNK: 'The confirmation link sent to your email was never followed',
  loginPAS: 'The portal wants a new password set before it will let you in'
};

export class EviWeb {
  constructor({ baseUrl, username, password, ...options } = {}) {
    if (!baseUrl) throw new TypeError('baseUrl is required, e.g. https://eportal.example.si/EWePortal/');
    this.origin = new URL(baseUrl).origin;
    this.endpoint = `${this.origin}/EWePortal-cgi/EWePortal.exe/postdata`;
    this.credentials = { username, password };
    this.http = new Http({ baseUrl, ...options });
    this.cid = NO_SESSION;
    this.session = null;
  }

  /**
   * One request. Every reply renumbers the session id, so it is picked up here rather
   * than in each caller; forgetting once breaks every request after it.
   */
  async send(action, payload = '', { prefixed = true } = {}) {
    const res = await this.http.request(this.endpoint, {
      method: 'POST',
      body: body({ cid: this.cid, action, payload: prefixed ? this.#prefix() + payload : payload })
    });
    const answer = reply(res.text);
    if (answer.tokens.CID) this.cid = answer.tokens.CID;

    if (answer.fun === 'functionERR') {
      throw new ShapeChanged(`The portal refused "${action}"`, {
        expected: 'a payload it recognises',
        found: answer.tokens.ERT ?? 'no reason given'
      });
    }
    return answer;
  }

  #prefix() {
    if (!this.session) throw new EviWebError('Not logged in');
    return `${this.session.studentId};${this.session.role}=US$R;`;
  }

  /** Sign in, then load the environment, because neither is useful without the other. */
  async login() {
    const { username, password } = this.credentials;
    if (!username || !password) throw new AuthError('username and password are required');

    this.cid = NO_SESSION;
    this.session = null;
    const answer = await this.send('PUBlogin', `${username};${encodeText(password)};`, { prefixed: false });

    if (answer.fun !== 'loginACK') {
      throw new AuthError(LOGIN_FAILURES[answer.fun] ?? `The portal answered "${answer.fun}"`, {
        code: answer.fun,
        detail: answer.tokens.ERM ?? null,
        expiresOn: answer.tokens.AVT ?? null
      });
    }

    this.session = {
      studentId: answer.tokens.IDD,
      role: answer.tokens.USR,          // D for a student, other letters for parents
      validUntil: answer.tokens.AVT ?? null
    };
    await this.environment();
    return this.session;
  }

  /** The environment carries the programme id that every data request needs. */
  async environment() {
    const answer = await this.send('PUBgetEnv', CLIENT_VERSION);
    if (answer.fun !== 'loginENV') {
      throw new ShapeChanged('The portal did not return an environment after login', {
        expected: 'loginENV', found: answer.fun
      });
    }
    // PRS is programmes in fours: id, name, year, of. The first is the current one.
    const programmes = (answer.tokens.PRS ?? '').split('|');
    if (!programmes[0]) {
      throw new ShapeChanged('No programme in the environment, so nothing can be requested', {
        expected: 'PRS=<id>|<name>|...', found: answer.tokens.PRS ?? 'no PRS token'
      });
    }
    Object.assign(this.session, {
      programmeId: programmes[0],
      programme: programmes[1] ?? null,
      school: (answer.tokens.SOLE ?? '').split('|')[1] ?? null,
      timeoutSeconds: Number(answer.tokens.TIS) || null
    });
    return this.session;
  }

  /**
   * One section.
   *
   * A session that timed out mid-run comes back as a refusal rather than as an empty
   * gradebook, so it is retried once from a fresh login instead of being reported as a
   * year with no grades in it.
   */
  async read(name) {
    const section = SECTIONS[name];
    if (!section) throw new TypeError(`Unknown section "${name}". Try ${Object.keys(SECTIONS).join(', ')}`);
    if (!this.session) await this.login();

    const ask = async () => {
      const { studentId, programmeId } = this.session;
      return this.send(section.action, `${studentId}:P${programmeId}:`);
    };

    let answer;
    try {
      answer = await ask();
    } catch (e) {
      if (!(e instanceof ShapeChanged)) throw e;
      await this.login();                       // most likely the 600 second timeout
      try {
        answer = await ask();
      } catch {
        throw new SessionExpired('The session ended and signing back in did not help', { section: name });
      }
    }

    return {
      section: name,
      fetchedAt: new Date().toISOString(),
      ...section.decode(answer.data)
    };
  }

  grades() { return this.read('grades'); }
  absences() { return this.read('absences'); }
  assessments() { return this.read('assessments'); }

  /** Everything, for a nightly job. One failure does not take the others with it. */
  async all(names = Object.keys(SECTIONS)) {
    const out = { fetchedAt: new Date().toISOString(), sections: {}, errors: {} };
    for (const name of names) {
      try {
        out.sections[name] = await this.read(name);
      } catch (e) {
        out.errors[name] = { name: e.name, message: e.message };
      }
    }
    return out;
  }

  /**
   * Politeness: the server holds the session for 600 seconds otherwise.
   *
   * Best effort on purpose. The portal answers this one inconsistently — a live
   * instance replied "Potek seje", which is the session ending, reported as a refusal.
   * Either way the session is gone, and a failed goodbye must not fail a run that
   * already got its data.
   */
  async logout() {
    if (!this.session) return;
    const { studentId, programmeId } = this.session;
    try {
      await this.send('PUBlogout', `${studentId}:P${programmeId ?? ''}:`);
    } catch {
      // Nothing useful to do, and nothing depends on it.
    } finally {
      this.session = null;
      this.cid = NO_SESSION;
    }
  }
}
