import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, sleep } from './helpers.js';

let t;
before(async () => { t = await boot(); });
after(async () => { await t.close(); });

test('a ball reaches 50 connected fans within 1 second, in order', async () => {
  const clients = Array.from({ length: 50 }, () => t.openWs('matchId=practice'));
  await Promise.all(clients.map((c) => c.opened));
  await sleep(100);

  const admin = await t.adminToken();
  for (let i = 0; i < 5; i++) {
    await t.api('POST', '/api/matches/practice/simulate', { token: admin, body: { count: 1 } });
    await sleep(50);
  }
  await Promise.all(clients.map((c) => c.waitFor(() => c.balls().length >= 5)));

  for (const c of clients) {
    const balls = c.balls();
    assert.equal(balls.length, 5);
    const seqs = balls.map((b) => b.seq);
    assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b), 'seq must be increasing');
    for (const b of balls) {
      assert.ok(Number.isInteger(b.seq));
      assert.ok(b._at - b.ts < 1000, `ball ${b.seq} took ${b._at - b.ts} ms`);
    }
  }
  clients.forEach((c) => c.ws.close());
});

test('a reconnecting fan gets every missed ball first, in order, then live ones', async () => {
  const admin = await t.adminToken();
  const first = t.openWs('matchId=practice&since=0');
  await first.opened;
  await t.api('POST', '/api/matches/practice/simulate', { token: admin, body: { count: 3 } });
  await sleep(150);
  const lastSeen = Math.max(...first.balls().map((b) => b.seq));
  first.ws.close(); // network drops
  await sleep(50);

  // 6 balls are bowled while the fan is offline
  await t.api('POST', '/api/matches/practice/simulate', { token: admin, body: { count: 6 } });

  const second = t.openWs(`matchId=practice&since=${lastSeen}`);
  await second.opened;
  await second.waitFor(() => second.balls().length >= 6);
  // and a live ball right after reconnecting
  await t.api('POST', '/api/matches/practice/simulate', { token: admin, body: { count: 1 } });
  await second.waitFor(() => second.balls().length >= 7);

  const seqs = second.balls().map((b) => b.seq);
  assert.equal(seqs[0], lastSeen + 1, 'replay starts right after the last seq the client had');
  assert.deepEqual(seqs, Array.from({ length: seqs.length }, (_, i) => lastSeen + 1 + i), 'no gaps, no duplicates, in order');
  second.ws.close();
});

test('balls produced while the replay is still running are not lost or duplicated', async () => {
  const admin = await t.adminToken();
  const before = (await t.api('GET', '/api/matches/practice')).json.lastSeq;
  const c = t.openWs('matchId=practice&since=0'); // large replay
  await c.opened;
  await t.api('POST', '/api/matches/practice/simulate', { token: admin, body: { count: 5 } });
  await sleep(300);
  const seqs = c.balls().map((b) => b.seq);
  assert.equal(new Set(seqs).size, seqs.length, 'no duplicates');
  assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b), 'in order');
  assert.equal(seqs[seqs.length - 1], before + 5);
  assert.equal(seqs[0], 1);
  c.ws.close();
});

test('invalid websocket requests are rejected', async () => {
  const bad = t.openWs('matchId=does-not-exist');
  await assert.rejects(bad.opened);
});

test('the demo match plays by itself at least one ball every 3 seconds', async () => {
  const live = await boot({ AUTOPLAY: 'true', BALL_INTERVAL_MS: '400' });
  const c = live.openWs('matchId=demo');
  await c.opened;
  await sleep(2200);
  const balls = c.balls();
  assert.ok(balls.length >= 4, `expected >= 4 balls in 2.2 s, got ${balls.length}`);
  for (let i = 1; i < balls.length; i++) assert.ok(balls[i]._at - balls[i - 1]._at < 3000);
  c.ws.close();
  await live.close();
});
