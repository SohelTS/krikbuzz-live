import { teamsFor, bowlerFor } from './roster.js';
import { rollDelivery, isLegal } from './simulator.js';
import { bucketOf, scorePrediction, oversString, runRateOf, foldInnings } from './scoring.js';

/**
 * One MatchEngine per match. It owns the live state of the current innings and produces balls.
 * 
 * Rules that keep the data correct:
 *  - Every ball gets the next integer `seq` and is SAVED before it is broadcast (replay can never miss it).
 *  - All ball production goes through one promise queue, so two balls are never produced at once.
 *  - A prediction for an over is locked the moment that over's first delivery starts.
 *  - After the 6th legal ball (or the end of the innings) the over is closed and predictions are scored.
 */
export class MatchEngine {
  constructor({ match, store, hub, config, rng = Math.random, hooks = {}, log = console }) {
    this.match = match; // { id, name, autoplay }
    this.id = match.id;
    this.store = store;
    this.hub = hub;
    this.config = config;
    this.rng = rng;
    this.hooks = hooks; // { onBall(ball), onInningsEnd(matchId, innings) } - fire-and-forget, never block play
    this.log = log;
    this.autoplay = Boolean(match.autoplay);
    this.queue = Promise.resolve();
    this.seq = 0;
    this.s = null; // live state of the current innings
    this.lock = { innings: 1, over: 0 }; // highest (innings, over) already started
    this.timer = null;
    this.stopped = false;
    this.nextDue = 0;
  }

  // ---------- lifecycle

  async init() {
    const last = await this.store.lastBall(this.id);
    this.seq = last?.seq ?? 0;
    // After a restart we do not try to resume a half-played innings; we begin the next one.
    await this.#startInnings(last ? last.innings + 1 : 1);
    if (last) await this.store.voidUnsettled(this.id, this.s.innings); // predictions for lost overs are voided
  }

  start() {
    this.stopped = false;
    if (!this.autoplay) return;
    this.nextDue = Date.now() + this.config.ballIntervalMs;
    this.#arm();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  setAutoplay(on) {
    this.autoplay = Boolean(on);
    clearTimeout(this.timer);
    if (this.autoplay && !this.stopped) {
      this.nextDue = Date.now() + this.config.ballIntervalMs;
      this.#arm();
    }
  }

  /** Fixed-rate schedule: the next ball is due `ballIntervalMs` after the previous DUE time, so database latency never makes the feed drift. */
  #arm() {
    if (this.stopped || !this.autoplay) return;
    const delay = Math.max(0, this.nextDue - Date.now());
    this.timer = setTimeout(async () => {
      try {
        await this.bowl(1);
      } catch (err) {
        this.log.error(`[engine:${this.id}] ball failed`, err);
      }
      this.nextDue += this.config.ballIntervalMs;
      if (this.nextDue < Date.now()) this.nextDue = Date.now();
      this.#arm();
    }, delay);
  }

  /** Produces `count` balls now. Calls are queued, so autoplay and admin "simulate" never overlap. */
  bowl(count = 1) {
    const run = this.queue.then(async () => {
      for (let i = 0; i < count; i++) await this.#step();
    });
    this.queue = run.catch(() => {}); 
    return run;
  }

  // ---------- state

  isLocked(innings, over) {
    return innings < this.lock.innings || (innings === this.lock.innings && over <= this.lock.over);
  }

  /** The first (innings, over) a fan can still predict. */
  nextPredictable() {
    const over = this.lock.over + 1;
    return over <= this.config.oversPerInnings
      ? { innings: this.lock.innings, over }
      : { innings: this.lock.innings + 1, over: 1 };
  }

  snapshot() {
    const s = this.s;
    const { batting, bowling } = teamsFor(s.innings);
    const ballsLeft = this.config.oversPerInnings * 6 - s.legalBalls;
    const required =
      s.target != null
        ? {
            runsNeeded: Math.max(0, s.target - s.runs),
            ballsLeft,
            requiredRate: ballsLeft > 0 ? Math.round(((s.target - s.runs) / (ballsLeft / 6)) * 100) / 100 : null,
          }
        : null;
    return {
      id: this.id,
      name: this.match.name,
      autoplay: this.autoplay,
      innings: s.innings,
      matchNo: Math.ceil(s.innings / 2),
      battingTeam: batting.name,
      bowlingTeam: bowling.name,
      score: this.#score(),
      target: s.target,
      required,
      over: Math.floor(s.legalBalls / 6) + 1,
      oversPerInnings: this.config.oversPerInnings,
      lastSeq: this.seq,
      nextPredictable: this.nextPredictable(),
    };
  }

  #score() {
    const s = this.s;
    return {
      runs: s.runs,
      wickets: s.wickets,
      legalBalls: s.legalBalls,
      overs: oversString(s.legalBalls),
      runRate: runRateOf(s.runs, s.legalBalls),
      extras: s.extras,
    };
  }

  async #startInnings(n) {
    let target = null;
    if (n % 2 === 0) {
      const prev = await this.store.ballsForInnings(this.id, n - 1);
      if (prev.length) target = foldInnings(prev).runs + 1; // chasing side needs one more than the first innings total
    }
    this.s = {
      innings: n, runs: 0, wickets: 0, legalBalls: 0, extras: 0,
      striker: 0, nonStriker: 1, nextBatter: 2, overRuns: 0, overDeliveries: 0, target,
    };
    this.lock = { innings: n, over: 0 }; // nothing in the new innings has started yet
  }

  // ---------- one delivery

  async #step() {
    const s = this.s;
    const { batting, bowling } = teamsFor(s.innings);
    const over = Math.floor(s.legalBalls / 6) + 1;

    // Lock this over for predictions BEFORE any await: from this instant it has started.
    this.lock = { innings: s.innings, over };

    const d = rollDelivery(this.rng);
    const legal = isLegal(d);
    const runs = d.batRuns + d.extraRuns;
    const legalAfter = s.legalBalls + (legal ? 1 : 0);
    const total = s.runs + runs;
    const wickets = s.wickets + (d.wicket ? 1 : 0);
    const ballInOver = legalAfter - (over - 1) * 6; // legal balls bowled in this over so far (0..6)
    const overFull = legal && ballInOver === 6;
    const chased = s.target != null && total >= s.target;
    const inningsEnd = wickets >= 10 || legalAfter >= this.config.oversPerInnings * 6 || chased;
    const batter = batting.players[s.striker % 11];
    const seq = this.seq + 1;
    const extrasAfter = s.extras + d.extraRuns;

    let result = null;
    if (inningsEnd && s.innings % 2 === 0 && s.target != null) {
      if (total >= s.target) result = `${batting.name} won by ${10 - wickets} wickets`;
      else if (total === s.target - 1) result = 'Match tied';
      else result = `${bowling.name} won by ${s.target - 1 - total} runs`;
    }

    const ball = {
      matchId: this.id,
      seq,
      innings: s.innings,
      over,
      ballInOver,
      label: `${over - 1}.${ballInOver}`, // cricket notation: 1.3 = one over done + 3 balls (matches the scoreboard)
      legal,
      batter,
      nonStriker: batting.players[s.nonStriker % 11],
      bowler: bowlerFor(bowling, over),
      battingTeam: batting.name,
      bowlingTeam: bowling.name,
      batRuns: d.batRuns,
      extraType: d.extraType,
      extraRuns: d.extraRuns,
      runs, // total runs off this delivery = batRuns + extraRuns
      wicket: d.wicket,
      wicketType: d.wicketType,
      dismissed: d.wicket ? batter : null,
      score: {
        runs: total, wickets, legalBalls: legalAfter, overs: oversString(legalAfter),
        runRate: runRateOf(total, legalAfter), extras: extrasAfter,
      },
      target: s.target,
      overComplete: overFull || inningsEnd,
      inningsEnd,
      result,
      commentary: null,
      commentarySource: null,
      ts: Date.now(),
    };

    // 1) persist first - if this throws, nothing was broadcast and the state is untouched
    await this.store.insertBall(ball);

    // 2) advance the in-memory state
    s.runs = total;
    s.wickets = wickets;
    s.legalBalls = legalAfter;
    s.extras = extrasAfter;
    s.overRuns += runs;
    s.overDeliveries += 1;
    this.seq = seq;
    if (d.wicket) s.striker = s.nextBatter++;
    const ran = d.batRuns + (d.extraType === 'bye' || d.extraType === 'legbye' ? d.extraRuns : 0);
    if (ran % 2 === 1) [s.striker, s.nonStriker] = [s.nonStriker, s.striker];
    if (overFull) [s.striker, s.nonStriker] = [s.nonStriker, s.striker];

    // 3) broadcast to every connected fan
    this.hub.broadcast(this.id, { type: 'ball', ...ball });

    // 4) side effects that must never delay or break the feed
    try {
      this.hooks.onBall?.(ball);
    } catch (err) {
      this.log.error('[engine] onBall hook failed', err);
    }

    if (ball.overComplete) {
      const overRuns = s.overRuns;
      s.overRuns = 0;
      s.overDeliveries = 0;
      await this.#closeOver(ball.innings, over, overRuns);
    }
    if (inningsEnd) {
      this.hub.broadcast(this.id, { type: 'innings_end', innings: ball.innings, score: ball.score, result });
      try {
        this.hooks.onInningsEnd?.(this.id, ball.innings);
      } catch (err) {
        this.log.error('[engine] onInningsEnd hook failed', err);
      }
      await this.#startInnings(ball.innings + 1);
    }
    if (seq % 50 === 0) this.store.pruneBalls(this.id, this.config.retainBalls).catch((e) => this.log.error('[engine] prune failed', e));
  }

  /** Scores every prediction made for the finished over, then tells everyone. */
  async #closeOver(innings, over, runs) {
    try {
      const actual = bucketOf(runs);
      const preds = await this.store.predictionsForOver(this.id, innings, over);
      await Promise.all(
        preds.map((p) => this.store.settlePrediction(p.id, { points: scorePrediction(p.bucket, actual), actualBucket: actual })),
      );
      this.hub.broadcast(this.id, { type: 'over_complete', innings, over, runs, bucket: actual, predictions: preds.length });
      if (preds.length) this.hub.broadcast(this.id, { type: 'leaderboard', leaderboard: await this.store.leaderboard(this.id, 10) });
    } catch (err) {
      this.log.error(`[engine:${this.id}] closing over ${innings}.${over} failed`, err);
    }
  }
}
