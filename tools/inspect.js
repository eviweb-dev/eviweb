#!/usr/bin/env node
/**
 * What your portal actually returns.
 *
 *   npm run inspect
 *
 * Prints the structure of every reply — the segments, how many fields each holds, and
 * whether the field count divides by the stride this client expects. That last check is
 * the one that matters: a school running a different version would still return a
 * plausible-looking table, just with a different number of fields per record, and
 * everything downstream would be shifted by one without ever looking wrong.
 *
 * Run this first when something fails, and attach its output to an issue. It prints
 * counts and field names, not your grades.
 */
import fs from 'node:fs';
import path from 'node:path';
import { clientFromEnv } from '../src/env.js';
import { SECTIONS } from '../src/client.js';
import { segments } from '../src/protocol.js';

/**
 * What each token should divide by, per payload.
 *
 * Per payload and not per token, because `PRE` is subjects in fours in the grades reply
 * and subject-plus-flag in twos in the assessments reply. Same name, different record.
 */
const STRIDES = {
  grades: { UCI: [9, 'teachers'], PRE: [4, 'subjects'], OCE: [10, 'grades'], KOM: [2, 'comments'] },
  absences: { IZO: [4, 'absences'] },
  assessments: { PRE: [2, 'subjects'], TAB: [3, 'assessments'], SPR: [3, 'oral questioning'] }
};

const OUT = path.resolve('fixtures');
const save = process.argv.includes('--save');

const client = clientFromEnv({ onRequest: ({ url }) => console.log(`  → POST ${new URL(url).pathname}`) });

console.log('Signing in...');
const session = await client.login();
console.log(`  role ${session.role}, programme ${session.programmeId} (${session.programme})`);
console.log(`  school ${session.school}, account valid to ${session.validUntil}\n`);

if (save) fs.mkdirSync(OUT, { recursive: true });
let problems = 0;

for (const [name, section] of Object.entries(SECTIONS)) {
  console.log(`${name}  (${section.action})`);
  let answer;
  try {
    answer = await client.send(section.action, `${session.studentId}:P${session.programmeId}:`);
  } catch (e) {
    console.log(`  ✗ ${e.name}: ${e.message.split('\n')[0]}\n`);
    problems++;
    continue;
  }

  for (const { token, fields } of segments(answer.data)) {
    const [stride, what] = STRIDES[name]?.[token] ?? [];
    if (!stride) {
      console.log(`  ${token.padEnd(5)} ${String(fields.length).padStart(5)} fields`);
      continue;
    }
    const fits = fields.length % stride === 0;
    if (!fits) problems++;
    console.log(`  ${token.padEnd(5)} ${String(fields.length).padStart(5)} fields  ` +
      `${fits ? '✓' : '✗'} ${fields.length / stride} ${what} at ${stride} fields each` +
      (fits ? '' : `  <-- ${fields.length % stride} left over, the stride is wrong here`));
  }

  try {
    const { rows } = section.decode(answer.data);
    console.log(`  → decodes to ${rows.length} rows`);
  } catch (e) {
    console.log(`  ✗ ${e.name}: ${e.message.split('\n')[0]}`);
    problems++;
  }

  if (save) {
    // Payloads are your grades. Only written when asked for, and never into git.
    fs.writeFileSync(path.join(OUT, `${name}.txt`), answer.data);
  }
  console.log('');
}

await client.logout();

if (save) console.log(`Payloads written to ${path.relative(process.cwd(), OUT)}/ (gitignored). Read before sharing.`);
console.log(problems
  ? `${problems} thing(s) did not line up. That output is what an issue needs.`
  : 'Everything lines up with PROTOCOL.md.');
