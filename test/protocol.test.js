import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { ShapeChanged } from '../src/errors.js';
import { body, chunk, encodeText, reply, segments, timestamp, tokens } from '../src/protocol.js';
import { absences, assessments, grades } from '../src/records.js';

describe('encodeText', () => {
  test('escapes the characters the portal escapes, by index', () => {
    assert.equal(encodeText('Ge:lo'), 'Ge~10lo');       // : is index 10
    assert.equal(encodeText('a;b'), 'a~11b');
    assert.equal(encodeText('a&b,c'), 'a~08b~09c');
  });

  test('leaves an ordinary password alone', () => {
    assert.equal(encodeText('Nekaj123'), 'Nekaj123');
  });

  test('drops a literal tilde, as the portal does', () => {
    assert.equal(encodeText('a~b'), 'ab');
  });
});

describe('body', () => {
  test('sends the payload punctuation literally', () => {
    const out = body({ cid: '003:-:1', action: 'getPUBGrades', payload: '12345;D=US$R;12345:P101:' });
    assert.match(out, /PMD=12345;D%3DUS\$R;12345:P101:/, 'colons, semicolons and $ stay as they are');
    assert.match(out, /^CID=003:-:1&ASY=&ACT=getPUBGrades&PMD=/);
  });

  test('escapes only what would break field splitting', () => {
    assert.match(body({ action: 'X', payload: 'a&b=c d' }), /PMD=a%26b%3Dc\+d$/);
  });
});

describe('reply', () => {
  const ok = `<span id='data'>CID=003:-:9;IDD=12345;USR=D;</span>
    <script>parent.Parse('loginACK-EviWebPUB_MainWin-<iframe />')</script>`;

  test('reads the payload and the status name', () => {
    const r = reply(ok);
    assert.equal(r.fun, 'loginACK', 'the render instructions after the name are dropped');
    assert.equal(r.tokens.IDD, '12345');
    assert.equal(r.tokens.CID, '003:-:9');
  });

  test('a page that is not a reply throws rather than parsing as empty', () => {
    assert.throws(() => reply('<html><body>Service unavailable</body></html>'), ShapeChanged);
  });
});

describe('segments', () => {
  test('splits the stream in order, keeping duplicate token names apart', () => {
    const found = segments('CID=1;DATA=FUN=PUBocene::PRE=a|b::PRE=c::KOM=::');
    assert.deepEqual(found.map((s) => s.token), ['FUN', 'PRE', 'PRE', 'KOM']);
    assert.deepEqual(found[1].fields, ['a', 'b']);
    assert.deepEqual(found[3].fields, [], 'an empty table is empty, not [""]');
  });
});

describe('chunk', () => {
  test('splits a flat list into records', () => {
    assert.deepEqual(chunk(['a', '1', 'b', '2'], 2), [['a', '1'], ['b', '2']]);
  });

  test('a leftover field means the stride is wrong, and that must not pass quietly', () => {
    assert.throws(() => chunk(['a', '1', 'b'], 2, 'grade'), (e) => {
      assert.ok(e instanceof ShapeChanged);
      assert.match(e.message, /grade table does not divide/);
      return true;
    });
  });
});

describe('timestamp', () => {
  test('reads the portal date-time format', () => {
    assert.equal(timestamp('2. 10. 2025 13.41.08'), '2025-10-02T13:41:08');
    assert.equal(timestamp('2. 10. 2025'), '2025-10-02');
    assert.equal(timestamp(''), null);
  });
});

describe('records: grades', () => {
  const payload = 'CID=1;DATA=FUN=PUBocene::UCI=' +
    ['3', 'Novak', 'Ana', '', 'a@s.si', 'B04', '819', 'čet', '3. torek'].join('|') +
    '::PRE=' + ['16', 'MAT?Matematika', '4', '1'].join('|') +
    '::RER=0|R3B|101|:1,::RED=12345|R3B|101|:1,::OCE=' +
    ['200', '12345', '3', '16', 'R3B', '5 ', '2', '1', '2. 10. 2025 13.41.08', '9'].join('|') +
    '::KOM=9|Lepo.::';

  test('resolves subject and teacher rather than returning ids', () => {
    const { rows } = grades(payload);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].subject, 'MAT');
    assert.equal(rows[0].subjectName, 'Matematika');
    assert.equal(rows[0].teacher, 'Ana Novak');
    assert.equal(rows[0].grade, 5);
    assert.equal(rows[0].colour, 'red');
    assert.equal(rows[0].at, '2025-10-02T13:41:08');
    assert.equal(rows[0].comment, 'Lepo.');
  });

  test('a letter mark is a mark, not a grade of null with the letter lost', () => {
    const { rows } = grades(payload.replace("'5 '", "'p '").replace('|5 |', '|p |'));
    assert.equal(rows[0].grade, null);
    assert.equal(rows[0].mark, 'passed');
  });

  test('a payload for a different screen throws', () => {
    assert.throws(() => grades('DATA=FUN=PUBpregledizostankov::IZO=::'), ShapeChanged);
  });
});

describe('records: absences', () => {
  const payload = 'DATA=FUN=PUBpregledizostankov::IZO=' + [
    '12345', '2025-09-26', '0000000o0000000', '',
    '12345', '2025-10-17', '0n0000000000000', 'zamuda',
    '12345', '2025-10-30', '000000000000000', ''
  ].join('|') + '::';

  test('reads one row per day, with the hour each absence falls in', () => {
    const { rows, totals } = absences(payload);
    assert.equal(rows.length, 2, 'a day with nothing missed is not a row');
    assert.deepEqual(rows[0].hours, [{ hour: 7, status: 'excused' }]);
    assert.equal(rows[1].reason, 'zamuda');
    assert.deepEqual(totals, { excused: 1, unexcused: 1, school: 0, pending: 0, total: 2 });
  });

  test('the four documented categories all decode', () => {
    const { totals } = absences('DATA=FUN=PUBpregledizostankov::IZO=' +
      ['1', '2025-11-03', 'ons1', ''].join('|') + '::');
    assert.deepEqual(totals, { excused: 1, unexcused: 1, school: 1, pending: 1, total: 4 });
  });
});

describe('records: assessments', () => {
  test('returns the test dates, sorted, written and oral together', () => {
    const { rows } = assessments('DATA=FUN=PUBpreverjanja::ACC=0::PRE=MAT|0::TAB=' +
      ['MAT', '2026-01-22', '0', 'ANG', '2025-11-13', '0'].join('|') +
      '::SPR=' + ['SLO', '2025-12-01', '0'].join('|') + '::');
    assert.deepEqual(rows.map((r) => [r.date, r.subject, r.kind]), [
      ['2025-11-13', 'ANG', 'written'],
      ['2025-12-01', 'SLO', 'oral'],
      ['2026-01-22', 'MAT', 'written']
    ]);
  });
});
