import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bucketOf, scorePrediction, oversString, runRateOf, foldInnings, playerStats } from '../server/domain/scoring.js';
import { rollDelivery, isLegal } from '../server/domain/simulator.js';
import { ruleCheck } from '../server/ai/moderation.js';
import { numbersAreGrounded } from '../server/ai/grounding.js';
import { commentaryIsGrounded, templateCommentary } from '../server/ai/commentary.js';
import { RateLimiter } from '../server/middleware/rateLimit.js';
import { hashPassword, verifyPassword } from '../server/middleware/auth.js';

const ball = (o = {}) => ({
  seq: 1, innings: 1, over: 1, ballInOver: 1, label: '1.1', legal: true, batter: 'A Bat', bowler: 'B Bowl', batRuns: 0,
  extraType: null, extraRuns: 0, runs: 0, wicket: false, wicketType: null, dismissed: null, score: { runs: 0, wickets: 0 }, ...o,
});

test('buckets: 0-5, 6-10, 11+', () => {
  assert.equal(bucketOf(0), '0-5');
  assert.equal(bucketOf(5), '0-5');
  assert.equal(bucketOf(6), '6-10');
  assert.equal(bucketOf(10), '6-10');
  assert.equal(bucketOf(11), '11+');
  assert.equal(bucketOf(36), '11+');
});

test('prediction scoring: 10 exact, 3 neighbouring bucket, 0 otherwise', () => {
  assert.equal(scorePrediction('6-10', '6-10'), 10);
  assert.equal(scorePrediction('0-5', '6-10'), 3);
  assert.equal(scorePrediction('11+', '6-10'), 3);
  assert.equal(scorePrediction('0-5', '11+'), 0);
  assert.equal(scorePrediction('11+', '0-5'), 0);
});

test('overs count legal balls only; run rate is runs per over', () => {
  assert.equal(oversString(0), '0.0');
  assert.equal(oversString(6), '1.0');
  assert.equal(oversString(20), '3.2');
  assert.equal(runRateOf(30, 12), 15);
  assert.equal(runRateOf(10, 0), 0);
});

test('foldInnings: wides and no-balls add runs but are not legal balls', () => {
  const f = foldInnings([
    ball({ runs: 4, batRuns: 4 }),
    ball({ runs: 1, extraType: 'wide', extraRuns: 1, legal: false }),
    ball({ runs: 1, extraType: 'noball', extraRuns: 1, legal: false }),
    ball({ runs: 0, wicket: true, wicketType: 'bowled' }),
  ]);
  assert.deepEqual({ runs: f.runs, wickets: f.wickets, legalBalls: f.legalBalls, extras: f.extras, overs: f.overs }, { runs: 6, wickets: 1, legalBalls: 2, extras: 2, overs: '0.2' });
});

test('playerStats: top scorer numbers, wides are not balls faced, run-outs are not bowler wickets', () => {
  const { batters, bowlers } = playerStats([
    ball({ batRuns: 6, runs: 6 }),
    ball({ batRuns: 4, runs: 4 }),
    ball({ extraType: 'wide', extraRuns: 1, runs: 1, legal: false }),
    ball({ wicket: true, wicketType: 'run out', dismissed: 'A Bat' }),
  ]);
  const a = batters.find((b) => b.name === 'A Bat');
  assert.deepEqual({ runs: a.runs, balls: a.balls, fours: a.fours, sixes: a.sixes }, { runs: 10, balls: 3, fours: 1, sixes: 1 });
  assert.equal(bowlers[0].wickets, 0);
});

test('simulator: only legal-ball outcomes consume the over; distributions are sane', () => {
  assert.equal(isLegal({ extraType: 'wide' }), false);
  assert.equal(isLegal({ extraType: 'noball' }), false);
  assert.equal(isLegal({ extraType: 'bye' }), true);
  const sample = Array.from({ length: 5000 }, () => rollDelivery());
  const wickets = sample.filter((d) => d.wicket).length / 5000;
  assert.ok(wickets > 0.02 && wickets < 0.08, `wicket rate ${wickets}`);
  assert.ok(sample.every((d) => [0, 1, 2, 3, 4, 6].includes(d.batRuns)));
});

test('moderation rules block abuse in several disguises but allow normal cricket talk', () => {
  for (const bad of ['you are an idiot', 'f u c k this', 'FUUUUCK', 'you are trash', 'I will kill you', 'madarchod ump', 'go die']) {
    assert.equal(ruleCheck(bad).blocked, true, bad);
  }
  for (const ok of ['What a six! Great over', 'this hit was huge', 'the umpire made a terrible decision', 'class act, great assist', 'Bowler is bossing this', 'laudable effort']) {
    assert.equal(ruleCheck(ok).blocked, false, ok);
  }
});

test('grounding guard: numbers must come from the facts', () => {
  const facts = { runs: 42, overs: '5.3' };
  assert.equal(numbersAreGrounded('They are on 42 after 5.3 overs', facts), true);
  assert.equal(numbersAreGrounded('They are on 43 after 5.3 overs', facts), false);
  assert.equal(numbersAreGrounded('Great batting', facts), true);
});

test('commentary guard rejects claims the ball data does not support', () => {
  const four = ball({ batRuns: 4, runs: 4, score: { runs: 4, wickets: 0 } });
  assert.equal(commentaryIsGrounded('A cracking drive races away for four.', four), true);
  assert.equal(commentaryIsGrounded('That is a massive six!', four), false);
  assert.equal(commentaryIsGrounded('He is caught in the deep!', four), false);
  assert.equal(commentaryIsGrounded('Brilliant, 77 runs from that ball.', four), false);
  assert.ok(templateCommentary(four).length > 10);
});

test('rate limiter: 5 per window, then blocked, then free again', () => {
  const rl = new RateLimiter({ max: 5, windowMs: 10_000 });
  const t0 = 1_000_000;
  for (let i = 0; i < 5; i++) assert.equal(rl.hit('u', t0 + i).ok, true);
  const blocked = rl.hit('u', t0 + 10);
  assert.equal(blocked.ok, false);
  assert.ok(blocked.retryAfterMs > 0);
  assert.equal(rl.hit('other', t0 + 10).ok, true, 'keys are independent');
  assert.equal(rl.hit('u', t0 + 10_001).ok, true);
  rl.close();
});

test('passwords are hashed with a salt and verified in constant time', async () => {
  const h1 = await hashPassword('secret123');
  const h2 = await hashPassword('secret123');
  assert.notEqual(h1, h2, 'different salts');
  assert.ok(!h1.includes('secret123'));
  assert.equal(await verifyPassword('secret123', h1), true);
  assert.equal(await verifyPassword('wrong', h1), false);
});
