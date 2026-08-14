/**
 * A fake EviWeb to test against.
 *
 * It speaks the protocol in PROTOCOL.md — the same four fields, the same renumbered
 * session id, the same identity prefix, the same `TOKEN=value::` replies — but every
 * name, grade and date in it is invented. Nothing here was captured from a real school
 * and nothing here should be.
 *
 * The strides are the real ones, so a change that breaks field alignment breaks a test.
 */
import http from 'node:http';

const USER = 'dijak@sola.si';
// Deliberately contains a colon, which the portal's text encoding turns into ~10.
// That way the encoding is exercised for real rather than passing through untouched.
const PASS = 'Ge:lo123!';
const PASS_ENCODED = 'Ge~10lo123!';
const STUDENT = '12345';

/** Two teachers, nine fields each. */
const UCI = [
  '3', 'Novak', 'Ana', '', 'ana@sola.si', 'B04', '819', 'četrtek 8.50', '3. torek',
  '17', 'Kovač', 'Bojan', 'mag.', 'bojan@sola.si', 'E12', '858', 'sreda 9.40', '3. torek'
].join('|');

/** Three subjects, four fields each, name as "SHORT?Full". */
const PRE = [
  '16', 'MAT?Matematika', '4', '1',
  '66', 'ANG?Angleščina', '4', '1',
  '93', 'SLO?Slovenščina', '4', '1'
].join('|');

/** Grades, ten fields each: id, student, teacher, subject, class, mark, kind, colour, when, comment. */
const OCE = [
  '200', STUDENT, '3', '16', 'R3B', '5 ', '2', '0', '2. 10. 2025 13.41.08', '0',
  '515', STUDENT, '17', '66', 'R3B', '4 ', '2', '1', '14. 11. 2025 09.15.00', '7',
  '516', STUDENT, '3', '93', 'R3B', 'p ', '3', '0', '20. 11. 2025 10.00.00', '0'
].join('|');

const KOM = ['7', 'Lepo napisano.'].join('|');

/** Absences, four fields each. One character per school hour. */
const IZO = [
  STUDENT, '2025-09-26', '0000000o0000000', '',
  STUDENT, '2025-10-17', '0n0000000000000', 'zamuda avtobusa',
  STUDENT, '2025-10-22', '00oo0ssss000000', '',
  STUDENT, '2025-10-30', '000000000000000', ''
].join('|');

/** Announced assessments, three fields each. */
const TAB = ['ANG', '2025-11-13', '0', 'MAT', '2026-01-22', '0', 'MAT', '2025-12-05', '0'].join('|');
const SPR = ['SLO', '2025-12-01', '0'].join('|');

const page = (data, fun) => `<!DOCTYPE html>
<html><head><meta charset="UTF-8"></head><body>
<span id='sd'><b>Data:</b><br />
<span id='data'>${data}</span>
<script>parent.DATA=document.getElementById('data').innerHTML;parent.Parse('${fun}');</script>
</span>
</html>`;

export function startPortal({ failLogin = false } = {}) {
  let sequence = 0;
  const next = () => `${String(++sequence).padStart(3, '0')}:-:2627085038`;
  const sessions = new Set();

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const html = (body) => {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(body);
      };
      if (!req.url.endsWith('/EWePortal.exe/postdata')) {
        res.writeHead(404); return res.end('no');
      }

      const f = new URLSearchParams(raw);
      const [act, pmd, cid] = [f.get('ACT'), f.get('PMD') ?? '', f.get('CID')];
      const cur = next();

      if (act === 'PUBlogin') {
        const [user, pass] = pmd.split(';');
        if (failLogin || user !== USER || pass !== PASS_ENCODED) {
          return html(page(`CID=${cur};ERT=Napaka;`, 'loginNAK'));
        }
        sessions.add(cur);
        return html(page(`CID=${cur};IDD=${STUDENT};AVT=2026-08-31;USR=D;`,
          'loginACK-EviWebPUB_MainWin-<iframe src="eportalD.html"></iframe>'));
      }

      // Everything after login must carry the identity prefix and a live session.
      const prefixed = pmd.startsWith(`${STUDENT};D=US$R;`);
      if (!prefixed || !sessions.size) {
        return html(page(`CID=${cur};ERT=Napaka pri prenosu parametrov;ERR=0;`, 'functionERR'));
      }
      const rest = pmd.slice(`${STUDENT};D=US$R;`.length);

      if (act === 'PUBgetEnv') {
        return html(page(
          `CID=${cur};TIS=600;PRI=111111011111;PRS=101|Test Programme|4|4;` +
          `SOLE=4|Srednja šola za računalništvo|SŠR;DATA=;`, 'loginENV'));
      }
      if (act === 'PUBlogout') {
        sessions.clear();
        return html(page(`CID=${cur};`, 'logoutACK'));
      }

      // Data actions want <student>:P<programme>:
      if (rest !== `${STUDENT}:P101:`) {
        return html(page(`CID=${cur};ERT=Napaka pri prenosu parametrov;`, 'functionERR'));
      }
      const data = {
        getPUBGrades: `FUN=PUBocene::UCI=${UCI}::PRE=${PRE}::RER=0|R3B|101|:1,2,::RED=${STUDENT}|R3B|101|:1,1,::OCE=${OCE}::KOM=${KOM}::`,
        getPUBViewAbsence: `FUN=PUBpregledizostankov::IZO=${IZO}::`,
        getPUBCrossTab: `FUN=PUBpreverjanja::ACC=0::PRE=MAT|0|ANG|0::TAB=${TAB}::SPR=${SPR}::`
      }[act];
      if (!data) return html(page(`CID=${cur};ERT=Neznana akcija;`, 'functionERR'));
      return html(page(`CID=${cur};TIS=600;AVT=2026-08-31;DATA=${data}`, 'showData'));
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${port}/EWePortal/`,
        credentials: { username: USER, password: PASS },
        expireSessions: () => sessions.clear(),
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
}
