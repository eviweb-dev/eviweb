# eviweb

A read-only client for **EviWeb** school portals, the ones by Slemi that a number of
Slovenian schools run at addresses like `eportal.sc-celje.si`. It signs in with your own
account and gives you your grades, absences and announced test dates as plain objects.

Not a scraper. EviWeb has an API — one CGI endpoint its own JavaScript talks to — and
this client speaks it directly. Nobody had written that protocol down, so
[PROTOCOL.md](PROTOCOL.md) does.

No dependencies, no build step, no school hardcoded into it. Node 20 or newer.

```bash
git clone <this repo> && cd eviweb
cp .env.example .env      # your portal address and your own login
npm run whoami
```

```js
import { createClient } from 'eviweb';

const school = createClient({ baseUrl, username, password });
const { rows } = await school.assessments();
// [{ subject: 'ANG', date: '2025-11-13', kind: 'written' }, ...]
await school.logout();
```

## What you get

```js
await school.grades()        // { rows, subjects, teachers }
await school.absences()      // { rows, totals }
await school.assessments()   // { rows }  ← the announced test dates
await school.all()           // every section, plus an errors map
```

A grade arrives with its subject and teacher already resolved, because the portal sends
those tables in the same reply:

```js
{
  subject: 'MAT', subjectName: 'Matematika', teacher: 'Ana Novak',
  grade: 5, mark: null, passFail: false, colour: 'red',
  at: '2025-10-02T13:41:08', class: 'R3B', comment: null
}
```

`grade` is 1 to 5, or `null` when the slot holds a mark instead — `passed`, `failed`,
`not graded`, `exempt`, `recognised` — which then appears in `mark`. Neither is ever
guessed: the original text stays in `_raw`.

An absence is a day, not an hour, because that is how the portal stores it — one
character per school hour:

```js
{
  date: '2025-09-26',
  hours: [{ hour: 7, status: 'excused' }],
  excused: 1, unexcused: 0, school: 0, pending: 0, total: 1,
  reason: null
}
```

Those four states are the portal's own documented categories: opravičeno, neopravičeno,
šolska obveznost, neobdelano.

## The CLI

```bash
eviweb whoami          # who the portal thinks you are, and which programme
eviweb grades
eviweb absences
eviweb assessments     # test dates
eviweb all --json      # everything, for a script or a cron job
```

## When it breaks, it says so

The failure this is built against is not a crash. It is a client that quietly returns
`[]` after a change at the school, and a study planner downstream concluding you have no
tests coming up. So:

- Every table is a flat list read in fixed strides, and a list that does not divide by
  its stride throws `ShapeChanged` instead of producing rows shifted by one field.
- A reply for a different screen than the one asked for throws, rather than decoding to
  nothing.
- A payload the portal refuses comes back with the portal's own words in the error.
- Login failures are told apart: wrong password, expired account, unconfirmed email,
  and "set a new password first" are four different messages, because the HTTP status is
  `200` for all of them.
- A session that timed out mid-run is renewed once and retried, not reported as a year
  with no grades in it.

When something does go wrong, run `npm run inspect`. It prints the structure of every
reply and checks it against what this client expects — counts and field names, not your
grades. That output is what an issue needs.

## Ground rules

This reads a school's server with a student's account, so:

- **Read only.** Nothing here writes to the portal. The one action that can,
  `getPUBExames`, is deliberately not implemented; see the warning in PROTOCOL.md.
- **Your own account.** Not a friend's, not a shared one.
- **One request every three seconds** by default. Reading a whole year takes about six
  requests, so there is nothing to gain by lowering it.
- **Credentials come from the environment**, never a file in the repo, never a command
  line argument.
- **`fixtures/` is gitignored** and holds your grades if you ever run
  `npm run inspect --save`. Read a file before you paste it anywhere.

Your school's rules on its own systems are between you and your school. Reading your own
grades with your own login is what the portal is for, but if yours says not to automate
it, that answer is the one that counts.

## Layout

```
src/
  index.js      what a consumer imports
  client.js     login, the environment handshake, the three sections
  protocol.js   the wire format: encoding, bodies, replies, strides
  records.js    payloads to records, with the field meanings
  http.js       rate limit, retries, cookies, redirects by hand
  errors.js     AuthError, SessionExpired, ShapeChanged, TransportError
  cli.js        the command line
tools/
  inspect.js    what your portal actually returns. Start here when stuck
test/
  portal.js     a fake portal speaking the real protocol, with invented data
```

## Status

Confirmed working against a live instance (`eportal.sc-celje.si`, August 2026): login,
the environment handshake, and all three sections — 72 grades, 34 absence days and 20
announced assessments read correctly, with subjects and teachers resolved.

Unverified anywhere else. Other Slemi schools run their own instances and may run other
versions. If yours differs, `npm run inspect` will say where, and that is the report
worth opening an issue with.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). The most valuable contribution is a run of
`npm run inspect` from a school that is not this one.

MIT.
