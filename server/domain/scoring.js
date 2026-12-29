export const BUCKETS = ['0-5', '6-10', '11+'];

/** Which prediction bucket a number of runs in an over falls into. */
export function bucketOf(runs) {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

/** 10 points for the right bucket, 3 for a neighbouring bucket, otherwise 0. */
export function scorePrediction(predicted, actual) {
  const a = BUCKETS.indexOf(predicted);
  const b = BUCKETS.indexOf(actual);
  if (a < 0 || b < 0) return 0;
  if (a === b) return 10;
  if (Math.abs(a - b) === 1) return 3;
  return 0;
}

/** Legal balls -> cricket overs notation: 20 balls = "3.2". Wides and no-balls are never counted. */
export function oversString(legalBalls) {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

export function runRateOf(runs, legalBalls) {
  if (!legalBalls) return 0;
  return Math.round((runs / (legalBalls / 6)) * 100) / 100;
}

/** Rebuilds an innings scoreboard from its balls. This is the source of truth the live state must agree with. */
export function foldInnings(balls) {
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;
  let extras = 0;
  for (const b of balls) {
    runs += b.runs;
    wickets += b.wicket ? 1 : 0;
    legalBalls += b.legal ? 1 : 0;
    extras += b.extraRuns || 0;
  }
  return { runs, wickets, legalBalls, extras, overs: oversString(legalBalls), runRate: runRateOf(runs, legalBalls) };
}

/** Per-player batting and bowling numbers computed from stored balls (used by "Ask the match" and summaries). */
export function playerStats(balls) {
  const batters = new Map();
  const bowlers = new Map();
  const bat = (name) => {
    if (!batters.has(name)) batters.set(name, { name, runs: 0, balls: 0, fours: 0, sixes: 0, out: false });
    return batters.get(name);
  };
  const bowl = (name) => {
    if (!bowlers.has(name)) bowlers.set(name, { name, wickets: 0, runs: 0, legalBalls: 0 });
    return bowlers.get(name);
  };
  for (const b of balls) {
    const bt = bat(b.batter);
    bt.runs += b.batRuns;
    if (b.extraType !== 'wide') bt.balls += 1; // a wide is not a ball faced
    if (b.batRuns === 4) bt.fours += 1;
    if (b.batRuns === 6) bt.sixes += 1;
    if (b.wicket) bt.out = true;
    const bw = bowl(b.bowler);
    // byes and leg-byes are not charged to the bowler
    bw.runs += b.runs - (b.extraType === 'bye' || b.extraType === 'legbye' ? b.extraRuns : 0);
    if (b.legal) bw.legalBalls += 1;
    if (b.wicket && b.wicketType !== 'run out') bw.wickets += 1;
  }
  return { batters: [...batters.values()], bowlers: [...bowlers.values()] };
}
