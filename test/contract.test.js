import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';

let t;
before(async () => { t = await boot(); });
after(async () => { await t.close(); });

test('GET /api/health returns { status: "ok" }', async () => {
  const r = await t.api('GET', '/api/health');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { status: 'ok' });
});

test('signup returns token + user, and login returns token + user', async () => {
  const s = await t.api('POST', '/api/auth/signup', { body: { email: 'Asha@Test.io', password: 'secret123', name: 'Asha' } });
  assert.equal(s.status, 201);
  assert.ok(s.json.token);
  assert.equal(s.json.user.email, 'asha@test.io'); // normalised
  assert.equal(s.json.user.role, 'fan');
  assert.equal(s.json.user.passwordHash, undefined); // never leaked

  const l = await t.api('POST', '/api/auth/login', { body: { email: 'asha@test.io', password: 'secret123' } });
  assert.equal(l.status, 200);
  assert.ok(l.json.token);
  assert.equal(l.json.user.name, 'Asha');
});

test('auth validation and failures use the right status codes', async () => {
  assert.equal((await t.api('POST', '/api/auth/signup', { body: { email: 'nope', password: 'secret123' } })).status, 400);
  assert.equal((await t.api('POST', '/api/auth/signup', { body: { email: 'x@y.io', password: '1' } })).status, 400);
  assert.equal((await t.api('POST', '/api/auth/signup', { body: { email: 'asha@test.io', password: 'secret123', name: 'Dup' } })).status, 409);
  assert.equal((await t.api('POST', '/api/auth/login', { body: { email: 'asha@test.io', password: 'wrong-password' } })).status, 401);
  assert.equal((await t.api('POST', '/api/auth/login', { body: { email: 'ghost@test.io', password: 'whatever' } })).status, 401);
});

test('a client cannot make itself admin at signup', async () => {
  const s = await t.api('POST', '/api/auth/signup', { body: { email: 'sneaky@test.io', password: 'secret123', name: 'Sneaky', role: 'admin' } });
  assert.equal(s.status, 201);
  assert.equal(s.json.user.role, 'fan');
});

test('simulate is admin only: 401 without token, 403 for a fan, 200 for an admin', async () => {
  assert.equal((await t.api('POST', '/api/matches/practice/simulate')).status, 401);
  assert.equal((await t.api('POST', '/api/matches/practice/simulate', { token: 'garbage' })).status, 401);
  const fan = await t.signup('Fan');
  assert.equal((await t.api('POST', '/api/matches/practice/simulate', { token: fan.token })).status, 403);
  const admin = await t.adminToken();
  const ok = await t.api('POST', '/api/matches/practice/simulate', { token: admin, body: { count: 3 } });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.generated, 3);
});

test('matches list and unknown match handling', async () => {
  const list = await t.api('GET', '/api/matches');
  assert.equal(list.status, 200);
  assert.deepEqual(list.json.matches.map((m) => m.id).sort(), ['demo', 'practice']);
  assert.equal((await t.api('GET', '/api/matches/nope/balls')).status, 404);
  assert.equal((await t.api('GET', '/api/matches/practice/balls?since=abc')).status, 400);
});

test('balls?since returns every ball after seq, in order, with correct scoreboard numbers', async () => {
  const admin = await t.adminToken();
  await t.api('POST', '/api/matches/practice/simulate', { token: admin, body: { count: 20 } });
  const all = (await t.api('GET', '/api/matches/practice/balls?since=0')).json.balls;
  assert.ok(all.length >= 23);
  const seqs = all.map((b) => b.seq);
  assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b));
  assert.equal(new Set(seqs).size, seqs.length);

  const since = all[9].seq;
  const rest = (await t.api('GET', `/api/matches/practice/balls?since=${since}`)).json.balls;
  assert.equal(rest[0].seq, since + 1);
  assert.equal(rest.length, all.length - 10);

  // The scoreboard on every ball must equal a recount from the balls (runs, wickets, legal overs only)
  const inn1 = all.filter((b) => b.innings === 1);
  const last = inn1[inn1.length - 1];
  assert.equal(last.score.runs, inn1.reduce((s, b) => s + b.runs, 0));
  assert.equal(last.score.wickets, inn1.filter((b) => b.wicket).length);
  assert.equal(last.score.legalBalls, inn1.filter((b) => b.legal).length);
});
