import assert from 'node:assert/strict';
import http from 'node:http';
import { after, describe, test } from 'node:test';
import { CookieJar, Http } from '../src/http.js';
import { TransportError } from '../src/errors.js';

describe('CookieJar', () => {
  test('stores and returns a cookie for its host', () => {
    const jar = new CookieJar();
    jar.store(['JSESSIONID=abc; Path=/; HttpOnly'], new URL('https://portal.example.si/'));
    assert.equal(jar.header(new URL('https://portal.example.si/ocene.do')), 'JSESSIONID=abc');
  });

  test('never sends a session to another host', () => {
    const jar = new CookieJar();
    jar.store(['JSESSIONID=abc; Path=/'], new URL('https://portal.example.si/'));
    assert.equal(jar.header(new URL('https://elsewhere.example.com/')), '');
  });

  test('respects the path it was scoped to', () => {
    const jar = new CookieJar();
    jar.store(['s=1; Path=/EWePortal'], new URL('https://p.si/EWePortal/'));
    assert.equal(jar.header(new URL('https://p.si/EWePortal/ocene.do')), 's=1');
    assert.equal(jar.header(new URL('https://p.si/drugo/')), '');
  });

  test('an expiry in the past is the server clearing it, as on logout', () => {
    const jar = new CookieJar();
    jar.store(['s=1; Path=/'], new URL('https://p.si/'));
    jar.store(['s=deleted; Path=/; Max-Age=0'], new URL('https://p.si/'));
    assert.equal(jar.header(new URL('https://p.si/')), '');
  });

  test('Max-Age in the future is kept', () => {
    const jar = new CookieJar();
    jar.store(['s=1; Path=/; Max-Age=3600'], new URL('https://p.si/'));
    assert.equal(jar.header(new URL('https://p.si/')), 's=1');
  });
});

describe('Http', () => {
  const servers = [];
  const serve = (handler) => new Promise((resolve) => {
    const server = http.createServer(handler);
    servers.push(server);
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}/`));
  });
  after(() => servers.forEach((s) => s.close()));

  test('keeps a cookie handed out on a redirect', async () => {
    const base = await serve((req, res) => {
      if (req.url === '/') {
        res.writeHead(302, { location: '/next', 'set-cookie': 'sid=xyz; Path=/' });
        return res.end();
      }
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`cookie:${req.headers.cookie ?? 'none'}`);
    });
    const client = new Http({ baseUrl: base, minGapMs: 1 });
    const res = await client.get('/');
    assert.equal(res.text, 'cookie:sid=xyz');
    assert.equal(res.trail.length, 2);
  });

  test('a POST that redirects continues as a GET', async () => {
    const base = await serve((req, res) => {
      if (req.method === 'POST') {
        res.writeHead(302, { location: '/done' });
        return res.end();
      }
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(req.method);
    });
    const client = new Http({ baseUrl: base, minGapMs: 1 });
    assert.equal((await client.post('/', { a: '1' })).text, 'GET');
  });

  test('retries a 503 and then gives up loudly', async () => {
    let hits = 0;
    const base = await serve((req, res) => {
      hits++;
      if (hits < 3) { res.writeHead(503); return res.end(); }
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('ok');
    });
    const client = new Http({ baseUrl: base, minGapMs: 1, backoffMs: 5, retries: 2 });
    assert.equal((await client.get('/')).text, 'ok');
    assert.equal(hits, 3);

    const always = await serve((req, res) => { res.writeHead(503); res.end(); });
    const stubborn = new Http({ baseUrl: always, minGapMs: 1, backoffMs: 5, retries: 1 });
    await assert.rejects(() => stubborn.get('/'), (e) => {
      assert.ok(e instanceof TransportError);
      assert.equal(e.status, 503);
      return true;
    });
  });

  test('an error page never reaches the parser', async () => {
    const base = await serve((req, res) => {
      res.writeHead(404, { 'content-type': 'text/html' });
      res.end('<html><body><table><tr><td>Ni najdeno</td></tr></table></body></html>');
    });
    const client = new Http({ baseUrl: base, minGapMs: 1, backoffMs: 5 });
    await assert.rejects(() => client.get('/ocene.do'), /returned 404/);
  });

  test('leaves a gap between requests', async () => {
    const at = [];
    const base = await serve((req, res) => {
      at.push(Date.now());
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('.');
    });
    const client = new Http({ baseUrl: base, minGapMs: 120 });
    const started = Date.now();
    await Promise.all([client.get('/'), client.get('/'), client.get('/')]);
    assert.equal(at.length, 3);
    assert.ok(Date.now() - started >= 240, 'three requests should take at least two gaps');
  });

  test('stops instead of looping through endless redirects', async () => {
    const base = await serve((req, res) => {
      res.writeHead(302, { location: '/again' });
      res.end();
    });
    const client = new Http({ baseUrl: base, minGapMs: 1, maxRedirects: 2 });
    await assert.rejects(() => client.get('/'), /More than 2 redirects/);
  });
});
