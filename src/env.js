/**
 * Credentials come from the environment, never from a file in the repo and never from
 * an argument, because arguments end up in shell history and in `ps`.
 *
 * A six-line .env reader rather than a dependency: Node can do this itself with
 * `--env-file`, but a classmate cloning this should not have to know that.
 */
import fs from 'node:fs';
import { EviWeb } from './client.js';

export function loadEnv(file = '.env') {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*([\w.-]+)\s*=\s*(.*)\s*$/);
    if (!m || line.trimStart().startsWith('#')) continue;
    const value = m[2].replace(/^(['"])(.*)\1$/, '$2');
    if (!(m[1] in process.env)) process.env[m[1]] = value;   // a real env var wins
  }
}

export function clientFromEnv(overrides = {}) {
  loadEnv();
  const baseUrl = process.env.EVIWEB_URL;
  if (!baseUrl) {
    throw new Error('EVIWEB_URL is not set. Copy .env.example to .env and fill it in.');
  }
  return new EviWeb({
    baseUrl,
    username: process.env.EVIWEB_USERNAME,
    password: process.env.EVIWEB_PASSWORD,
    minGapMs: Number(process.env.EVIWEB_MIN_GAP_MS) || undefined,
    ...overrides
  });
}
