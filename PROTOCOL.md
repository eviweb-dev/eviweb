# The EviWeb protocol

Read out of the portal's own public JavaScript (`/EWePortal/scripts/EWePortal.js`,
`EWDePortal.js`, `EWUSRePortal.js`) and confirmed against a live instance on 14 August
2026. Written down because it is not documented anywhere else, and because it makes the
client much simpler than scraping would.

**EviWeb is not a set of HTML pages.** It is a single CGI endpoint that takes four form
fields and answers with a small text payload. There is no `/ocene.jsp` to fetch and no
table to scrape: the tables you see in a browser are built by JavaScript from these
replies.

## The endpoint

```
POST https://<host>/EWePortal-cgi/EWePortal.exe/postdata
Content-Type: application/x-www-form-urlencoded

CID=<session>&ASY=<school year>&ACT=<action>&PMD=<payload>
```

| Field | Meaning |
|---|---|
| `CID` | Session id. `000:-:0000000000` before login, `NNN:-:NNNNNNNNNN` after |
| `ASY` | School year. Empty at login |
| `ACT` | Which action, see below |
| `PMD` | Payload, semicolon or colon separated depending on the action |

The browser posts this from a hidden iframe (`post_eportal.html`) purely because the code
predates `fetch`. A plain POST does the same job.

## Logging in

```
ACT=PUBlogin
PMD=<username>;<password, EWTextConvert'd>;
CID=000:-:0000000000
```

`EWTextConvert` replaces each character found in `\n"'<>%?#&,:;äöüÄÖÜß` with `~` followed
by its zero-padded index in that string, and drops any literal `~`. So `:` becomes `~10`.
Ordinary passwords pass through unchanged; this only matters for punctuation.

The reply is an HTML page whose only real content is a `TOKEN=value;` string:

```html
<span id='data'>CID=003:-:1234567890;IDD=12345;AVT=2026-08-31;USR=D;</span>
<script>parent.DATA=...;parent.Parse('loginACK-...')</script>
```

| Token | Meaning |
|---|---|
| `CID` | The session id to use from now on |
| `IDD` | Student id, needed in the payload of every later call |
| `USR` | `D` for a student (dijak), other letters for parents and staff |
| `AVT` | Account valid until |
| `TIS` | Session timeout in seconds, 600 by default |
| `ERT` `ERM` `ERR` `ERC` | Error title, message, code |

The outcome is in the `Parse('...')` argument, not in an HTTP status. Every one of these
comes back as `200 OK`:

| Result | Meaning |
|---|---|
| `loginACK` | Signed in |
| `loginNAK` | Rejected |
| `loginEXP` | Account expired, `AVT` says when |
| `loginNAV` | Not permitted to sign in |
| `loginLNK` | Email confirmation link never followed |
| `loginPAS` | Must set a new password before continuing |

## Actions

The menu in `EWDePortal.js` numbers these in the same order as the feature list on the
portal's own front page, which is what identifies them:

| `ACT` | Menu item | What it returns |
|---|---|---|
| `getPUBGrades` | Ocene | Grades |
| `getPUBViewAbsence` | Izostanki | Absences |
| `getPUBCrossTab` | Ocenjevanje znanja | **Announced written and oral assessments.** The test dates |
| `getPUBViewSchTable` | Urnik | Timetable |
| `getPUBViewOffice` | Govorilne ure | Parent-teacher hours |
| `getPUBViewContact` | Stik s profesorji | Teacher contacts |
| `getPUBLunch` | Malica | Lunch registration |
| `getPUBExames` | Izpiti | Exam terms, **and exam registration. See below** |
| `getPUBEnroll`, `getPUBConsens` | Vpis | Enrolment and consents |
| `PUBlogout` | | Ends the session |

## The identity prefix, and the order things must happen in

Everything after login carries the caller's identity at the front of the payload. The
logged-in frame adds it in `EWUSRePortal.js`:

```js
POST_DATA = IDDijaka + ';' + USR + '=US$R;' + podatki;
```

so a real payload is:

```
PMD=12345;D=US$R;12345:P101:
     ^ student  ^ role      ^ the request itself
```

Without it every action answers `functionERR` with *"Napaka pri prenosu parametrov"*,
including actions that are otherwise perfectly formed. The login itself is the exception:
it is sent by a different frame, with no prefix.

The **programme id** (`101` above) is not in the login reply. It arrives with the
environment, which the student page requests the moment it loads:

```
ACT=PUBgetEnv
PMD=<prefix>$JSC$..\EWePortal\scripts\EWDePortal.js|120;
```

The reply is `loginENV`, carrying `PRS=101|Test Programme|4|4` — programmes
in fours, the first being the current one — plus `APP` (the menu the account may see),
`SOLE` (the school) and `TIS` (session timeout, 600 seconds).

So the order is fixed and none of it is optional: **login, environment, then data.**

Payload for the read actions, after the prefix:

```
<IDD>:P<programme id>:
```

`PUBlogout` takes the same payload. A live instance answered it with `functionERR` and
`ERT=Potek seje`, which is the session ending reported as a refusal; treat logout as
best effort.

## The one that writes

`getPUBExames` is the *Izpiti* menu item, the registration for exam terms. It is not
read-only. With a payload of `…:set;IZP=<subject>,<kind>,<term>:` it **registers you for
an exam term**, and `…:set;ODJ=<id>:` cancels a registration, which the portal itself
warns is final. Same action name, same endpoint, different payload.

Note that this is registration, not the announced tests during the year. Those are
`getPUBCrossTab`, and they are read-only.

**So a read-only client should not implement `getPUBExames` at all.** Nothing needed for
grades, absences, test dates or the timetable goes near it. If you do add it, whitelist
the payload rather than the action: `get:` only, with an assertion before the POST, and
no code path that can produce the string `set`. Every request here is a POST to the same
address, so nothing structural separates reading from writing.

## The data replies

A data reply's `DATA=` part is a stream of `TOKEN=value::` segments, read **positionally**
— the portal pulls them one at a time with `EWTokenTable()`, so order matters and the same
token name can mean different things in different replies. Each value is a flat `|`
separated list read in fixed strides. A wrong stride does not fail; it silently shifts
every field by one, which is why this client checks that each list divides evenly.

### `getPUBGrades` → `FUN=PUBocene`

| Segment | Stride | Fields |
|---|---|---|
| `UCI` | 9 | id, surname, first name, title, email, room, phone, office hours, parent meetings |
| `PRE` | 4 | id, `SHORT?Full name`, year, term |
| `RER` | — | the class's gradebook layout |
| `RED` | — | this student's gradebook layout |
| `OCE` | 10 | id, student, teacher, subject, class, mark, kind code, colour, timestamp, comment id |
| `KOM` | 2 | comment id, text |

`mark` is two characters: the grade or letter, then a modifier. Letters are `p` opravil,
`l` ni opravil, `c` ni ocenjen, `o` oproščen, `i` priznan. An **odd** kind code below 12
is the portal's tick or cross rather than a 1 to 5 grade. Colour is 0 black, 1 red,
2 blue. The stride is the renderer's own: `for(var i=0; i<l; i+=10)`.

### `getPUBViewAbsence` → `FUN=PUBpregledizostankov`

| Segment | Stride | Fields |
|---|---|---|
| `IZO` | 4 | student, date (ISO), hour pattern, reason |

The hour pattern is one character per school hour, indexed from zero: `o` opravičeno,
`n` neopravičeno, `s` šolska obveznost, `1` neobdelano, `0` present. So
`0000000o0000000` is one excused absence in the eighth hour.

### `getPUBCrossTab` → `FUN=PUBpreverjanja`

| Segment | Stride | Fields |
|---|---|---|
| `ACC` | — | access flag |
| `PRE` | **2** | subject short code, flag |
| `TAB` | 3 | subject short code, date (ISO), flag — **the announced written assessments** |
| `SPR` | 3 | the same, for oral questioning |

`PRE` is in twos here and in fours in the grades reply: same name, different record.

Dates arrive as ISO already, and the subject codes match the ones in the grades reply, so
the two join without any name matching.

## What is confirmed and what is not

**Confirmed against a live instance** (`eportal.sc-celje.si`, 14 August 2026, one student
account): the endpoint, the four fields, `EWTextConvert`, the reply format, `loginACK`,
the identity prefix, `PUBgetEnv` and the programme id, and all three read actions with
their strides — 18 teachers, 14 subjects, 72 grades, 34 absence days and 20 announced
assessments, every table dividing evenly.

**Not confirmed:** any other school, any other version, and any role other than a student
(`USR=D`). Parents and staff get a different `APP` menu and may get different payloads.
`npm run inspect` is the fastest way to find out.
