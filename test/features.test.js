import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, sleep } from './helpers.js';
import { bucketOf, scorePrediction } from '../server/domain/scoring.js';

let t;
let admin;
before(async () => { t = await boot(); admin = await t.adminToken(); });
after(async () => { await t.close(); });

const predict = (token, innings, over, bucket) =>
  t.api('POST', '/api/matches/practice/predictions', { token, body: { innings, over, bucket } });

test('predictions: validation, one per fan per over, locked when the over starts, scored after the over', async () => {
  const [a, b] = [await t.signup('Asha'), await t.signup('Bilal')];
  const engine = t.engines.get('practice');

  assert.equal((await t.api('POST', '/api/matches/practice/predictions', { body: { innings: 1, over: 1, bucket: '0-5' } })).status, 401);
  assert.equal((await predict(a.token, 1, 1, '99')).status, 400);
  assert.equal((await predict(a.token, 1, 0, '0-5')).status, 400);

  assert.equal((await predict(a.token, 1, 1, '6-10')).status, 201);
  assert.equal((await predict(a.token, 1, 1, '0-5')).status, 409, 'second prediction for the same over is refused');
  assert.equal((await predict(b.token, 1, 1, '0-5')).status, 201);

  // Two simultaneous requests: the database constraint lets exactly one through
  const race = await Promise.all([predict(a.token, 1, 2, '0-5'), predict(a.token, 1, 2, '11+')]);
  assert.deepEqual(race.map((r) => r.status).sort(), [201, 409]);

  await engine.bowl(1); // over 1 starts
  const late = await predict((await t.signup('Late')).token, 1, 1, '0-5');
  assert.equal(late.status, 409);
  assert.equal(late.json.error, 'prediction_locked');

  while (engine.lock.over < 2 || engine.s.overDeliveries > 0) await engine.bowl(1); // play until over 1 is closed
  const balls = (await t.api('GET', '/api/matches/practice/balls?since=0')).json.balls;
  const over1Runs = balls.filter((x) => x.innings === 1 && x.over === 1).reduce((s, x) => s + x.runs, 0);
  const actual = bucketOf(over1Runs);

  const mine = (await t.api('GET', '/api/matches/practice/predictions/mine', { token: a.token })).json.predictions;
  const p = mine.find((x) => x.over === 1);
  assert.equal(p.settled, true);
  assert.equal(p.points, scorePrediction('6-10', actual));
  assert.equal(p.actualBucket, actual);

  const lb = (await t.api('GET', '/api/matches/practice/leaderboard')).json.leaderboard;
  assert.ok(lb.length >= 2);
  assert.deepEqual(lb.map((r) => r.points), [...lb.map((r) => r.points)].sort((x, y) => y - x));
});

test('chat: rate limit of 5 per 10 seconds, abuse blocked with 422, clean messages broadcast', async () => {
  const u = await t.signup('Chatty');
  const ws = t.openWs('matchId=practice');
  await ws.opened;
  const send = (text, token = u.token) => t.api('POST', '/api/matches/practice/chat', { token, body: { text } });

  assert.equal((await t.api('POST', '/api/matches/practice/chat', { body: { text: 'hi' } })).status, 401);
  const abuser = await t.signup('Rude');
  const blocked = await send('you are an idiot', abuser.token);
  assert.equal(blocked.status, 422);
  assert.equal((await send('f u c k this umpire', abuser.token)).status, 422);

  for (let i = 1; i <= 5; i++) assert.equal((await send(`What a shot ${i}!`)).status, 201);
  const sixth = await send('one too many');
  assert.equal(sixth.status, 429);
  assert.ok(sixth.headers.get('retry-after'));

  await ws.waitFor((m) => m.filter((x) => x.type === 'chat').length >= 5);
  const texts = ws.messages.filter((x) => x.type === 'chat').map((x) => x.message.text);
  assert.ok(!texts.some((x) => /idiot/.test(x)), 'blocked messages are never broadcast');
  ws.ws.close();
});

test('ask the match: answers from stored data, refuses what the data cannot answer', async () => {
  const fresh = await boot();
  const adm = await fresh.adminToken();
  const u = await fresh.signup('Asker');
  const ask = (question) => fresh.api('POST', '/api/matches/practice/ask', { token: u.token, body: { question } });

  assert.match((await ask('who is the top scorer?')).json.answer, /No balls have been bowled/);

  await fresh.api('POST', '/api/matches/practice/simulate', { token: adm, body: { count: 15 } });
  const balls = (await fresh.api('GET', '/api/matches/practice/balls?since=0')).json.balls;

  // top scorer must match an independent recount
  const runs = new Map();
  for (const b of balls) runs.set(b.batter, (runs.get(b.batter) || 0) + b.batRuns);
  const best = Math.max(...runs.values());
  const topNames = [...runs].filter(([, r]) => r === best).map(([n]) => n);
  const top = await ask('Who is the top scorer?');
  assert.equal(top.status, 200);
  assert.ok(topNames.some((n) => top.json.answer.includes(n)), top.json.answer);
  assert.ok(top.json.answer.includes(String(best)));
  assert.equal(top.json.grounded, true);

  const last = balls[balls.length - 1];
  const score = await ask('what is the score?');
  assert.ok(score.json.answer.includes(`${last.score.runs}/${last.score.wickets}`), score.json.answer);

  // refusals: the future, opinions, players that are not in the data
  for (const q of ['who will win the match?', 'is the pitch going to rain tomorrow', 'Did Virat score a century?']) {
    const r = await ask(q);
    assert.equal(r.json.grounded, false, q);
    assert.doesNotMatch(r.json.answer, /\d/, `refusals must not contain invented numbers: ${r.json.answer}`);
  }
  await fresh.close();
});

test('ask the match: an LLM answer that invents a number is discarded for the safe template', async () => {
  const fresh = await boot();
  const adm = await fresh.adminToken();
  const u = await fresh.signup('Asker');
  await fresh.api('POST', '/api/matches/practice/simulate', { token: adm, body: { count: 10 } });

  fresh.ai.ask.llm = { available: true, complete: async () => 'Somebody has smashed 999 runs, what a legend!' };
  const r = await fresh.api('POST', '/api/matches/practice/ask', { token: u.token, body: { question: 'who is the top scorer?' } });
  assert.doesNotMatch(r.json.answer, /999/);
  assert.match(r.json.answer, /top scorer/);

  fresh.ai.ask.llm = { available: true, complete: async () => null }; // model down
  const r2 = await fresh.api('POST', '/api/matches/practice/ask', { token: u.token, body: { question: 'who is the top scorer?' } });
  assert.match(r2.json.answer, /top scorer/);
  await fresh.close();
});

test('every ball gets commentary and the feed never waits for the AI', async () => {
  const fresh = await boot();
  fresh.ai.commentary.llm = { available: true, complete: () => new Promise(() => {}) }; // a model that never answers
  const c = fresh.openWs('matchId=practice');
  await c.opened;
  const started = Date.now();
  await fresh.engines.get('practice').bowl(3);
  assert.ok(Date.now() - started < 500, 'bowling is not blocked by a hung AI');
  await c.waitFor((m) => m.filter((x) => x.type === 'ball').length >= 3);
  await sleep(50);
  const stored = await fresh.store.ballsSince('practice', 0);
  assert.equal(stored.length, 3);
  c.ws.close();
  await fresh.close();
});
