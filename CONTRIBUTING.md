# Contributing

The most useful thing you can contribute is a run of `npm run inspect` from a school
that is not the one this was built against.

This client speaks a protocol that was read out of the portal's own JavaScript and
confirmed against one live instance. Every other Slemi school runs its own installation,
possibly a different version. Whether the record layouts hold everywhere is genuinely
unknown, and one command answers it.

## Checking it against your school

```bash
cp .env.example .env      # your portal, your own account
npm run inspect
```

It prints the structure of every reply and checks each table against the strides this
client expects:

```
grades  (getPUBGrades)
  UCI     162 fields  ✓ 18 teachers at 9 fields each
  OCE     720 fields  ✓ 72 grades at 10 fields each
  → decodes to 72 rows
```

A `✗` with fields left over means your instance packs that record differently. That is
the interesting case, and the output above is exactly what an issue needs. It prints
counts and token names, never your grades.

## What a good pull request looks like

- The `npm run inspect` output, and which school and portal address it came from.
- A test. `test/portal.js` is a fake portal speaking the real protocol; add a payload
  shape to it. Nothing in `test/` was captured from a real school and nothing in it
  should be.
- `npm test` passing.
- If you worked out something new about the protocol, add it to `PROTOCOL.md` with a
  note on how you confirmed it. That file is the point of this project as much as the
  code is.

**Never attach a real payload.** `fixtures/` holds your grades, your absences and your
name. If you need to show a shape, retype it with invented data, the way `test/portal.js`
does.

## What does not belong here

- **Anything that writes to a portal.** `getPUBExames` can register you for exam terms
  and is intentionally not implemented. If you add it, the payload must be whitelisted
  to `get:` with an assertion before the request, and it needs review.
- A default request rate faster than every three seconds.
- Credentials, session ids or payloads in any file, test or fixture.
- A dependency. This runs on a fresh Node install with nothing fetched, and that is
  worth more than any convenience a library would add.
