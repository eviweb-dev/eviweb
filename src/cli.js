#!/usr/bin/env node
/**
 * The command line.
 *
 *   eviweb whoami        log in and say what the portal thinks you are
 *   eviweb grades        your grades, as a table
 *   eviweb all --json    everything, for a script or a cron job
 */
import { SECTIONS } from './client.js';
import { clientFromEnv } from './env.js';
import { EviWebError } from './errors.js';

const USAGE = `eviweb: read-only client for EviWeb school portals

  eviweb whoami              sign in and show the account, programme and school
  eviweb grades              grades
  eviweb absences            absences, by day
  eviweb assessments         announced assessments: the test dates
  eviweb all                 every section

Options
  --json                     JSON on stdout, nothing else
  --verbose                  log every request as it goes out

Credentials come from EVIWEB_URL, EVIWEB_USERNAME and EVIWEB_PASSWORD, or from
a .env file next to you. See .env.example.`;

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith('--')));
const command = args.find((a) => !a.startsWith('--'));
const asJson = flags.has('--json');
const say = (...m) => { if (!asJson) console.log(...m); };

if (!command || flags.has('--help') || flags.has('-h')) {
  console.log(USAGE);
  process.exit(command ? 0 : 1);
}

const client = clientFromEnv(
  flags.has('--verbose') ? { onRequest: ({ method, url }) => console.error(`  → ${method} ${url}`) } : {}
);

try {
  if (command === 'whoami') {
    const session = await client.login();
    if (asJson) console.log(JSON.stringify(session, null, 2));
    else {
      say(`Signed in as ${session.role === 'D' ? 'a student' : `role ${session.role}`}, id ${session.studentId}`);
      say(`  programme  ${session.programme ?? '?'}`);
      say(`  school     ${session.school ?? '?'}`);
      say(`  valid to   ${session.validUntil ?? '?'}`);
    }
  } else if (command === 'all') {
    const result = await client.all();
    if (asJson) console.log(JSON.stringify(result, null, 2));
    else {
      for (const [name, data] of Object.entries(result.sections)) {
        say(`\n${name} (${data.rows.length} rows)`);
        printTable(data.rows);
        if (data.totals) say(`  totals: ${Object.entries(data.totals).map(([k, v]) => `${k} ${v}`).join(', ')}`);
      }
      for (const [name, error] of Object.entries(result.errors)) {
        say(`\n${name}: ${error.name}\n  ${error.message.replace(/\n/g, '\n  ')}`);
      }
    }
  } else if (command in SECTIONS) {
    const data = await client.read(command);
    if (asJson) console.log(JSON.stringify(data, null, 2));
    else {
      printTable(data.rows);
      say(`\n${data.rows.length} rows`);
      if (data.totals) say(`totals: ${Object.entries(data.totals).map(([k, v]) => `${k} ${v}`).join(', ')}`);
    }
  } else {
    console.error(`Unknown command "${command}"\n\n${USAGE}`);
    process.exit(1);
  }
  await client.logout();
} catch (e) {
  await client.logout().catch(() => {});
  if (e instanceof EviWebError) {
    console.error(`${e.name}: ${e.message}`);
    process.exit(1);
  }
  throw e;
}

/** Enough of a table printer to read a gradebook in a terminal. */
function printTable(rows) {
  if (!rows?.length) return say('  (nothing)');
  const skip = (k) => k.startsWith('_') || k === 'hours';
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r).filter((k) => !skip(k))))];
  const cell = (row, c) => (row[c] === null || row[c] === undefined ? '' : String(row[c]));
  const width = Object.fromEntries(columns.map((c) => [
    c, Math.min(28, Math.max(c.length, ...rows.map((r) => cell(r, c).length)))
  ]));
  const line = (cells) => '  ' + columns.map((c, i) => String(cells[i] ?? '').slice(0, width[c]).padEnd(width[c])).join('  ');
  say(line(columns));
  say('  ' + columns.map((c) => '─'.repeat(width[c])).join('  '));
  for (const row of rows) say(line(columns.map((c) => cell(row, c))));
}
