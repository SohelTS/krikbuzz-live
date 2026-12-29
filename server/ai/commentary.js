import { numbersAreGrounded, cleanLine } from './grounding.js';

const SYSTEM = [
  'You are a lively cricket radio commentator.',
  'Write exactly ONE sentence (maximum 22 words) about the delivery described in the JSON facts.',
  'Use only the facts given. Do not mention any player, team, number or event that is not in the facts.',
  'No emojis, no hashtags, no quotation marks.',
].join(' ');

/** Plain-language description of what happened on the ball. This is the ONLY data the model sees. */
export function ballFacts(b) {
  let outcome;
  if (b.wicket) outcome = `WICKET, ${b.wicketType}, ${b.dismissed} is out`;
  else if (b.extraType === 'wide') outcome = 'wide, 1 extra run';
  else if (b.extraType === 'noball') outcome = b.batRuns ? `no-ball, then ${b.batRuns} runs off the bat` : 'no-ball, 1 extra run';
  else if (b.extraType === 'bye') outcome = 'bye, 1 run';
  else if (b.extraType === 'legbye') outcome = 'leg bye, 1 run';
  else if (b.batRuns === 6) outcome = 'SIX runs';
  else if (b.batRuns === 4) outcome = 'FOUR runs';
  else if (b.batRuns === 0) outcome = 'dot ball, no run';
  else outcome = `${b.batRuns} run${b.batRuns > 1 ? 's' : ''}`;
  return {
    over: b.label,
    bowler: b.bowler,
    batter: b.batter,
    outcome,
    scoreAfter: `${b.score.runs}/${b.score.wickets}`,
  };
}

const T = {
  wicket: [
    (b) => `${b.bowler} strikes! ${b.batter} departs, ${b.wicketType}, and the score reads ${b.score.runs}/${b.score.wickets}.`,
    (b) => `Gone! ${b.batter} is out ${b.wicketType} off ${b.bowler}, and that is a big moment.`,
  ],
  six: [
    (b) => `${b.batter} launches ${b.bowler} high and far for SIX!`,
    (b) => `Massive hit from ${b.batter}, that sails over the rope for six.`,
  ],
  four: [
    (b) => `${b.batter} finds the gap and it races away for FOUR.`,
    (b) => `Cracking shot from ${b.batter}, four runs off ${b.bowler}.`,
  ],
  dot: [
    (b) => `${b.bowler} keeps it tight, no run for ${b.batter}.`,
    (b) => `Dot ball. ${b.batter} defends and there is nothing on offer.`,
  ],
  runs: [
    (b) => `${b.batter} works it away for ${b.batRuns} run${b.batRuns > 1 ? 's' : ''}.`,
    (b) => `Good running, ${b.batRuns} taken off ${b.bowler}.`,
  ],
  wide: [(b) => `Wide from ${b.bowler}, an extra run and one more ball to bowl.`],
  noball: [(b) => `No-ball from ${b.bowler}! An extra run and more to come.`],
  bye: [(b) => `They sneak a bye past the keeper.`],
  legbye: [(b) => `Off the pads for a leg bye.`],
};

/** Deterministic fallback commentary built from the same facts (used when the AI is unavailable or rejected). */
export function templateCommentary(b) {
  let key = 'runs';
  if (b.wicket) key = 'wicket';
  else if (b.extraType) key = b.extraType;
  else if (b.batRuns === 6) key = 'six';
  else if (b.batRuns === 4) key = 'four';
  else if (b.batRuns === 0) key = 'dot';
  const options = T[key];
  return options[b.seq % options.length](b);
}

/** Rejects model output that claims something the ball data does not support. */
export function commentaryIsGrounded(text, b) {
  if (!text || text.length > 220) return false;
  if (!numbersAreGrounded(text, ballFacts(b))) return false;
  const t = text.toLowerCase();
  if (!b.wicket && /\b(wicket|lbw|stumped|dismissed|clean bowled|caught|run out)\b/.test(t)) return false;
  if (b.batRuns !== 6 && /\b(six|sixer|maximum)\b/.test(t)) return false;
  if (b.batRuns !== 4 && b.batRuns !== 6 && /\b(four|boundary|fours)\b/.test(t)) return false;
  if (b.extraType !== 'wide' && /\bwide\b/.test(t)) return false;
  if (b.extraType !== 'noball' && /\bno[- ]?ball\b/.test(t)) return false;
  return true;
}

/**
 * Generates one commentary line per ball, off the critical path:
 * the ball is already broadcast before this runs, and a slow or failing model can never delay the feed.
 * Every ball ends up with a line: AI when possible, template otherwise.
 */
export class CommentaryService {
  constructor({ llm, store, hub, log = console, maxConcurrent = 2, maxQueue = 12 }) {
    Object.assign(this, { llm, store, hub, log, maxConcurrent, maxQueue });
    this.queue = [];
    this.running = 0;
  }

  enqueue(ball) {
    // Free LLM tiers have daily quotas and an always-live match never sleeps, so the AI is only used
    // while somebody is actually watching this match. Otherwise the template line is used.
    const watched = this.hub.count(ball.matchId) > 0;
    if (!this.llm.available || !watched || this.queue.length >= this.maxQueue) {
      return this.#finish(ball, templateCommentary(ball), 'template');
    }
    this.queue.push(ball);
    this.#pump();
  }

  #pump() {
    while (this.running < this.maxConcurrent && this.queue.length) {
      const ball = this.queue.shift();
      this.running += 1;
      this.#generate(ball).finally(() => {
        this.running -= 1;
        this.#pump();
      });
    }
  }

  async #generate(ball) {
    let text = null;
    try {
      const raw = await this.llm.complete({ system: SYSTEM, user: JSON.stringify(ballFacts(ball)), maxTokens: 60, temperature: 0.7 });
      const cleaned = raw ? cleanLine(raw) : null;
      if (cleaned && commentaryIsGrounded(cleaned, ball)) text = cleaned;
    } catch (err) {
      this.log.warn?.('[commentary] model error', err.message);
    }
    return this.#finish(ball, text ?? templateCommentary(ball), text ? 'ai' : 'template');
  }

  async #finish(ball, text, source) {
    try {
      await this.store.updateBall(ball.matchId, ball.seq, { commentary: text, commentarySource: source });
      this.hub.broadcast(ball.matchId, { type: 'commentary', seq: ball.seq, text, source });
    } catch (err) {
      this.log.error('[commentary] could not save', err);
    }
  }
}
