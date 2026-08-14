/**
 * Payloads to records.
 *
 * Each reply is a positional stream of flat arrays, read in fixed strides. The strides
 * and the field meanings here were taken from the portal's own rendering code, not
 * guessed: `for(var i=0; i<l; i+=10)` over the grades, `j+=4` over the absences.
 * PROTOCOL.md records where each one came from.
 */
import { ShapeChanged } from './errors.js';
import { chunk, segments, timestamp } from './protocol.js';

/** Grade slots that are a mark rather than a number, from the renderer's own mapping. */
const MARKS = {
  p: 'passed',        // opravil
  l: 'failed',        // ni opravil
  c: 'not graded',    // ni ocenjen
  o: 'exempt',        // oproščen
  i: 'recognised'     // priznan
};

/** The colour a grade is shown in. Meaning is the school's, so the name stays literal. */
const COLOURS = ['black', 'red', 'blue'];

/** One character per school hour, in the order the portal counts them. */
const HOUR_STATUS = {
  o: 'excused',       // opravičeno
  n: 'unexcused',     // neopravičeno
  s: 'school',        // šolska obveznost
  1: 'pending'        // neobdelano
};

/** Reads the stream in order, and complains by name if a token is not where it should be. */
function reader(data, expected) {
  const list = segments(data);
  const fun = list[0]?.token === 'FUN' ? list[0].fields[0] : null;
  if (fun !== expected) {
    throw new ShapeChanged('The portal answered with a different payload than asked for', {
      expected, found: fun ?? list.map((s) => s.token).join(', ')
    });
  }
  let i = 1;
  return {
    next(token) {
      const segment = list[i++];
      if (!segment) {
        // A payload that stops early is a changed protocol, not an empty gradebook.
        if (!token) return { token, fields: [], value: '' };
        throw new ShapeChanged(`The ${expected} payload ended before ${token}`, {
          expected: token, found: list.map((s) => s.token).join(', ')
        });
      }
      if (token && segment.token !== token) {
        throw new ShapeChanged(`Expected ${token} in the ${expected} payload`, {
          expected: token, found: segment.token
        });
      }
      return segment;
    }
  };
}

/**
 * Grades.
 *
 * Comes with the teacher and subject tables in the same reply, so the returned rows are
 * already resolved: a grade names its subject rather than pointing at an id the caller
 * would have to look up.
 */
export function grades(data) {
  const stream = reader(data, 'PUBocene');

  const teachers = new Map(chunk(stream.next('UCI').fields, 9, 'teacher')
    .map(([id, surname, first, title, email, room, phone, office, meetings]) => [id, {
      id, name: [first, surname].filter(Boolean).join(' '), title: title || null,
      email: email || null, room: room || null, phone: phone || null,
      officeHours: office || null, parentMeetings: meetings || null
    }]));

  // "AIR?Avtomatika in robotika" is short name, then full name.
  const subjects = new Map(chunk(stream.next('PRE').fields, 4, 'subject')
    .map(([id, name, year, term]) => {
      const [short, full] = name.split('?');
      return [id, { id, short, name: full ?? short, year, term }];
    }));

  stream.next('RER');    // the class's gradebook layout, not needed to read grades
  stream.next('RED');    // this student's, likewise

  // Order matters and is the portal's: grades, then the comment table they point into.
  const marks = stream.next('OCE').fields;
  const comments = new Map(chunk(stream.next('KOM').fields, 2, 'comment'));

  const rows = chunk(marks, 10, 'grade').map(([
    id, studentId, teacherId, subjectId, className, mark, kindCode, colour, at, commentId
  ]) => {
    const subject = subjects.get(subjectId);
    const teacher = teachers.get(teacherId);
    const letter = mark?.[0] ?? '';
    const numeric = /^[1-5]$/.test(letter) ? Number(letter) : null;
    return {
      id,
      subject: subject?.short ?? null,
      subjectName: subject?.name ?? null,
      teacher: teacher?.name ?? null,
      grade: numeric,
      mark: numeric === null ? (MARKS[letter] ?? (letter || null)) : null,
      // Odd kind codes below 12 are the portal's tick and cross, not a 1 to 5 grade.
      passFail: Number(kindCode) % 2 !== 0 && Number(kindCode) < 12,
      kindCode: Number(kindCode),
      colour: COLOURS[Number(colour)] ?? null,
      at: timestamp(at),
      class: className,
      comment: comments.get(commentId) ?? null,
      _raw: { mark, kindCode, colour, at, subjectId, teacherId, studentId }
    };
  });

  return { rows, subjects: [...subjects.values()], teachers: [...teachers.values()] };
}

/**
 * Absences, one row per day.
 *
 * The portal sends a string of one character per school hour, so a day is not "3 hours
 * missed" but a specific set of hours each with its own state. Both are returned: the
 * hours for anything that cares which lesson, the counts for anything that does not.
 */
export function absences(data) {
  const stream = reader(data, 'PUBpregledizostankov');
  const rows = chunk(stream.next('IZO').fields, 4, 'absence')
    .map(([studentId, date, pattern, reason]) => {
      const hours = [...pattern]
        .map((c, hour) => ({ hour, status: HOUR_STATUS[c] ?? null }))
        .filter((h) => h.status);
      const count = (status) => hours.filter((h) => h.status === status).length;
      return {
        date,
        hours,
        excused: count('excused'),
        unexcused: count('unexcused'),
        school: count('school'),
        pending: count('pending'),
        total: hours.length,
        reason: reason || null,
        _raw: { pattern, studentId }
      };
    })
    .filter((row) => row.total > 0);      // days with an all-zero pattern are full days

  const sum = (key) => rows.reduce((n, r) => n + r[key], 0);
  return {
    rows,
    totals: {
      excused: sum('excused'), unexcused: sum('unexcused'),
      school: sum('school'), pending: sum('pending'), total: sum('total')
    }
  };
}

/**
 * Announced assessments: the test dates.
 *
 * This is the one Sola exists to stop you typing in by hand. Dates arrive as ISO
 * already, and the subject is the short code that the grades reply also uses, so the
 * two join without any name matching.
 */
export function assessments(data) {
  const stream = reader(data, 'PUBpreverjanja');
  stream.next();                          // ACC, an access flag
  stream.next('PRE');                     // subjects with an announced-assessment flag

  const rows = chunk(stream.next('TAB').fields, 3, 'assessment')
    .map(([subject, date, flag]) => ({ subject, date, kind: 'written', flag }));

  // Oral questioning windows, sent separately and often empty.
  const oral = chunk(stream.next('SPR').fields, 3, 'oral questioning')
    .map(([subject, date, flag]) => ({ subject, date, kind: 'oral', flag }));

  return { rows: [...rows, ...oral].sort((a, b) => a.date.localeCompare(b.date)) };
}
