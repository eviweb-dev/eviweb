/**
 * End to end against the fake portal in portal.js: the real protocol, invented data.
 *
 * What this proves is the whole path — text encoding, the renumbered session id, the
 * identity prefix, the environment handshake, the strides. What it cannot prove is that
 * a given school's instance behaves identically; only running it there can.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { EviWeb } from '../src/client.js';
import { AuthError, ShapeChanged } from '../src/errors.js';
import { startPortal } from './portal.js';

describe('EviWeb', () => {
  let portal;
  const client = () => new EviWeb({ baseUrl: portal.baseUrl, ...portal.credentials, minGapMs: 1 });

  before(async () => { portal = await startPortal(); });
  after(() => portal.close());

  test('logs in and loads the programme, without which nothing else works', async () => {
    const session = await client().login();
    assert.equal(session.studentId, '12345');
    assert.equal(session.role, 'D');
    assert.equal(session.programmeId, '101');
    assert.equal(session.programme, 'Test Programme');
    assert.equal(session.school, 'Srednja šola za računalništvo');
    assert.equal(session.validUntil, '2026-08-31');
  });

  test('a wrong password is an AuthError naming the reason', async () => {
    const wrong = new EviWeb({ baseUrl: portal.baseUrl, username: 'dijak@sola.si', password: 'nope', minGapMs: 1 });
    await assert.rejects(() => wrong.login(), (e) => {
      assert.ok(e instanceof AuthError);
      assert.equal(e.code, 'loginNAK');
      assert.match(e.message, /rejected your username or password/);
      return true;
    });
  });

  test('reads grades with subjects and teachers resolved', async () => {
    const { rows } = await client().grades();
    assert.equal(rows.length, 3);
    assert.deepEqual(rows.map((r) => [r.subject, r.grade ?? r.mark]), [
      ['MAT', 5], ['ANG', 4], ['SLO', 'passed']
    ]);
    assert.equal(rows[0].teacher, 'Ana Novak');
    assert.equal(rows[1].comment, 'Lepo napisano.');
    assert.equal(rows[2].passFail, true, 'an odd kind code below 12 is a tick, not a grade');
  });

  test('reads absences by day and hour', async () => {
    const { rows, totals } = await client().absences();
    assert.equal(rows.length, 3, 'the day with an empty pattern is not a row');
    assert.deepEqual(rows[0].hours, [{ hour: 7, status: 'excused' }]);
    assert.equal(rows[1].unexcused, 1);
    assert.equal(rows[1].reason, 'zamuda avtobusa');
    assert.equal(totals.school, 4);
  });

  test('reads the announced assessments, sorted by date', async () => {
    const { rows } = await client().assessments();
    assert.deepEqual(rows.map((r) => r.date), ['2025-11-13', '2025-12-01', '2025-12-05', '2026-01-22']);
    assert.equal(rows.find((r) => r.kind === 'oral').subject, 'SLO');
  });

  test('all() gathers every section in one session', async () => {
    const result = await client().all();
    assert.deepEqual(Object.keys(result.sections), ['grades', 'absences', 'assessments']);
    assert.deepEqual(result.errors, {});
  });

  test('a session that timed out is renewed, not reported as an empty year', async () => {
    const school = client();
    await school.login();
    portal.expireSessions();                 // as the portal does after 600 seconds
    const { rows } = await school.grades();
    assert.equal(rows.length, 3);
  });

  test('a refused payload says what the portal said, not just that it failed', async () => {
    const school = client();
    await school.login();
    await assert.rejects(() => school.send('getPUBGrades', 'nonsense:'), (e) => {
      assert.ok(e instanceof ShapeChanged);
      assert.match(e.message, /refused "getPUBGrades"/);
      assert.match(e.message, /Napaka pri prenosu parametrov/);
      return true;
    });
  });

  test('a stale programme id heals itself on the retry rather than failing', async () => {
    const school = client();
    await school.login();
    school.session.programmeId = '999';       // as it would be after a year rolls over
    const { rows } = await school.grades();
    assert.equal(rows.length, 3);
  });

  test('logout ends the session', async () => {
    const school = client();
    await school.login();
    await school.logout();
    assert.equal(school.session, null);
  });
});
