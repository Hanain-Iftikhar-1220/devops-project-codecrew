const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { once } = require('events');
const { start, shutdown, startService } = require('../tools/server');

let server, base;

before(async () => {
  const siteDir = fs.mkdtempSync(path.join(os.tmpdir(), 'site-'));
  fs.writeFileSync(path.join(siteDir, 'hello.html'), '<h1>Hello</h1>');
  server = start({ port: 0, siteDir, appEnv: 'test' });
  await once(server, 'listening');
  base = `http://localhost:${server.address().port}`;
});

after(async () => {
  shutdown(server, 'test');
  await once(server, 'close');
});

test('/health reports ok and the environment', async () => {
  const res = await fetch(`${base}/health`);
  assert.strictEqual(res.status, 200);
  const body = await res.json();
  assert.strictEqual(body.status, 'ok');
  assert.strictEqual(body.env, 'test');
});

test('a built page is served as HTML', async () => {
  const res = await fetch(`${base}/hello.html`);
  assert.strictEqual(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.match(await res.text(), /<h1>Hello<\/h1>/);
});

test('the home page links to every page', async () => {
  const res = await fetch(`${base}/`);
  assert.match(await res.text(), /<a href="\/hello.html">/);
});

test('a missing page is a 404', async () => {
  const res = await fetch(`${base}/nope.html`);
  assert.strictEqual(res.status, 404);
});

test('only .html files are served', async () => {
  const res = await fetch(`${base}/package.json`);
  assert.strictEqual(res.status, 404);
});

test('/visits without a database is a 503', async () => {
  const res = await fetch(`${base}/visits`);
  assert.strictEqual(res.status, 503);
});

test('/visits returns the count from the counter', async () => {
  let closed = false;
  const counter = { hit: async () => 5, end: () => { closed = true; } };
  const s = start({ port: 0, siteDir: os.tmpdir(), appEnv: 'test' }, counter);
  await once(s, 'listening');
  const res = await fetch(`http://localhost:${s.address().port}/visits`);
  const body = await res.json();
  assert.strictEqual(body.visits, 5);
  assert.strictEqual(body.served_by, os.hostname());
  shutdown(s, 'test', counter);
  await once(s, 'close');
  assert.strictEqual(closed, true);
});

test('a database error is a 500, not a crash', async () => {
  const counter = { hit: async () => { throw new Error('gone'); } };
  const s = start({ port: 0, siteDir: os.tmpdir(), appEnv: 'test' }, counter);
  await once(s, 'listening');
  const res = await fetch(`http://localhost:${s.address().port}/visits`);
  assert.strictEqual(res.status, 500);
  shutdown(s, 'test');
  await once(s, 'close');
});

test('startService initializes counter and wires signal handlers', async (t) => {
  const handlers = {};
  const realOn = process.on.bind(process);
  t.mock.method(process, 'on', (sig, fn) => {
    if (sig === 'SIGTERM' || sig === 'SIGINT') {
      handlers[sig] = fn;
      return process;
    }
    return realOn(sig, fn);
  });

  let inited = false;
  let closed = false;
  const counter = {
    init: async () => { inited = true; },
    end: () => { closed = true; },
  };

  const s1 = await startService({ port: 0, siteDir: os.tmpdir(), appEnv: 'test' }, counter);
  assert.strictEqual(inited, true);
  handlers.SIGTERM();
  await once(s1, 'close');
  assert.strictEqual(closed, true);

  const s2 = await startService({ port: 0, siteDir: os.tmpdir(), appEnv: 'test' }, null);
  handlers.SIGINT();
  await once(s2, 'close');
});

test('startService exits with code 1 when the database is unreachable', async (t) => {
  const errors = [];
  const exits = [];
  t.mock.method(console, 'error', (msg) => errors.push(msg));
  t.mock.method(process, 'exit', (code) => exits.push(code));

  const badCounter = { init: async () => { throw new Error('ECONNREFUSED'); } };
  await startService({ port: 0, siteDir: os.tmpdir(), appEnv: 'test' }, badCounter);

  const aggCounter = {
    init: async () => {
      throw new AggregateError([new Error('::1:5432'), new Error('127.0.0.1:5432')], 'refused');
    },
  };
  await startService({ port: 0, siteDir: os.tmpdir(), appEnv: 'test' }, aggCounter);

  assert.deepStrictEqual(exits, [1, 1]);
  assert.match(errors[0], /cannot reach the database: ECONNREFUSED/);
  assert.match(errors[1], /cannot reach the database: ::1:5432, 127\.0\.0\.1:5432/);
});
