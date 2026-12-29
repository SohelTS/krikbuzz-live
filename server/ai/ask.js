import { allPlayerNames, TEAMS } from '../domain/roster.js';
import { foldInnings, playerStats, oversString } from '../domain/scoring.js';
import { numbersAreGrounded, cleanLine } from './grounding.js';

/**
 * "Ask the match": answers fan questions ONLY from stored ball data.
 *
 *   question --(1) intent rules--> intent --(2) SQL-style queries over stored balls--> facts + template answer
 *            --(3) optional LLM rewrite in friendlier words--> (4) number guard --> answer
 *
 * The model never decides WHAT the answer is. Our code computes the facts; the model can only phrase them,
 * and any number it adds that is not in the facts makes us discard its text and use the template.
 * Questions the data cannot answer (predictions, opinions, players who are not in this match) are refused.
 */

const REFUSAL =
  "I can only answer from this match's recorded ball-by-ball data, like scores, wickets, boundaries and top performers. I can't predict results or answer questions outside the match.";

const RULES = [
  ['refuse', /\b(who will win|will (\w+\s){0,3}win|going to win|predict|forecast|chances? of|likely|probab|should (i|we)|favou?rite|better than|best player|greatest|opinion|do you think|weather|rain)\b/],
  ['top_scorer', /\b(top|highest|best|leading|most)\b.*\b(scorer|batter|batsman|run ?scorer|runs)\b|who (has )?(scored|made) the most|top (score|run)/],
  ['top_bowler', /\b(most|top|leading|highest|best)\b.*\b(wickets?|bowler|wicket.?taker)\b|best bowler|wicket.?taker/],
  ['sixes', /\b(sixes|sixers|six|maximums?)\b/],
  ['fours', /\b(fours?|boundar(y|ies))\b/],
  ['run_rate', /\b(run ?rate|rpo|economy)\b/],
  ['required', /\b(required|needed?|need|target|chase|chasing|to win)\b/],
  ['last_over', /\blast over\b/],
  ['last_ball', /\b(last|previous|latest) (ball|delivery)\b/],
  ['extras', /\b(extras?|wides?|no[- ]?balls?|byes?|leg[- ]?byes?)\b/],
  ['batting_now', /\b(who is|who's|whos) (batting|on strike)|batting now|at the crease|current batter|on strike/],
  ['bowling_now', /\b(who is|who's|whos) bowling|bowling now|current bowler/],
  ['leaderboard', /\b(leaderboard|top predictor|predictions? leader)\b/],
  ['wickets', /\bwickets?\b|\b(fallen|dismissed)\b/],
  ['overs', /\b(overs?|balls (bowled|left|remaining))\b/],
  ['score', /\b(score|total|runs)\b|how many/],
];
const INTENTS = RULES.map(([name]) => name).filter((n) => n !== 'refuse');

const plural = (n, word) => {
  if (n === 1) return `${n} ${word}`;
  const many = /[sx]$/.test(word) ? `${word}es` : /[^aeiou]y$/.test(word) ? `${word.slice(0, -1)}ies` : `${word}s`;
  return `${n} ${many}`;
};

function findPlayers(q) {
  const lower = q.toLowerCase();
  const hits = [];
  for (const full of allPlayerNames()) {
    const [first, last] = full.toLowerCase().split(' ');
    const word = (w) => new RegExp(`\\b${w}\\b`).test(lower);
    if (lower.includes(full.toLowerCase()) || (last.length >= 4 && word(last)) || (first.length >= 4 && word(first))) hits.push(full);
  }
  return hits;
}

function findTeam(q) {
  const lower = q.toLowerCase();
  return Object.values(TEAMS).find((t) => lower.includes(t.name.toLowerCase()) || new RegExp(`\\b${t.short.toLowerCase()}\\b`).test(lower)) ?? null;
}

function detectIntent(q) {
  for (const [name, re] of RULES) if (re.test(q)) return name;
  return null;
}

export class AskService {
  constructor({ store, engines, llm, log = console }) {
    Object.assign(this, { store, engines, llm, log });
  }

  async answer(matchId, question) {
    const engine = this.engines.get(matchId);
    const q = question.toLowerCase().replace(/\s+/g, ' ').trim();

    let intent = detectIntent(q);
    const players = findPlayers(q);
    // "how many runs did X player score": a player name makes it a player question
    if (players.length && intent !== 'refuse') {
      if (/\b(wicket|bowl|bowled|economy)/.test(q)) intent = 'player_bowling';
      else if (/\b(run|runs|score|scored|bat|batting|four|six|strike|ball|faced)/.test(q)) intent = 'player_batting';
    }
    // a name-like request about someone who is not in this match
    if (!players.length && /\b(did|has|have|was)\s+(?!the\b|any\b|a\b)([a-z]+)\s+(score|scored|bowl|bowled|take|taken|hit|make|made|get|got|play|played)\b/.test(q) && intent !== 'refuse') {
      return { answer: "I don't have that player in this match's data, so I can't answer that.", grounded: false, intent: 'unknown_player' };
    }
    if (!intent) intent = await this.#classifyWithLlm(question);
    if (!intent || intent === 'refuse') return { answer: REFUSAL, grounded: false, intent: 'refused' };

    // Load the data and this answer will be computed from: the current match (two innings), or the last one if it just started.
    const current = engine.snapshot();
    let start = 2 * Math.ceil(current.innings / 2) - 1;
    let balls = await this.store.ballsFromInnings(matchId, start);
    let scope = 'this match';
    if (balls.length === 0 && start > 1) {
      start -= 2;
      balls = (await this.store.ballsFromInnings(matchId, start)).filter((b) => b.innings < start + 2);
      scope = 'the last match';
    }
    if (balls.length === 0 && intent !== 'leaderboard') {
      return { answer: 'No balls have been bowled yet, so there is no data to answer from.', grounded: true, intent };
    }

    const ctx = { balls, current, scope, players, team: findTeam(q), engine, matchId };
    const built = await this.#build(intent, ctx);
    if (!built) return { answer: REFUSAL, grounded: false, intent: 'refused' };

    const phrased = await this.#phrase(question, built);
    return { answer: phrased, grounded: true, intent };
  }

  async #classifyWithLlm(question) {
    if (!this.llm.available) return null;
    const raw = await this.llm.complete({
      system: `Classify a cricket fan's question into exactly one label from this list: ${INTENTS.join(', ')}, or "none" if the question is about the future, opinions, or anything that recorded ball data cannot answer. Reply with the label only.`,
      user: question,
      maxTokens: 8,
      temperature: 0,
      timeoutMs: 2500,
    });
    const label = raw?.toLowerCase().replace(/[^a-z_]/g, '');
    return INTENTS.includes(label) ? label : null;
  }

  /** Turns the template answer into friendlier words, but only if the model adds no number that is not in the facts. */
  async #phrase(question, built) {
    if (!this.llm.available) return built.text;
    const raw = await this.llm.complete({
      system:
        'You rewrite FACTS as a friendly answer of at most two short sentences for a cricket fan, in simple English. ' +
        'Use ONLY the facts provided. Never add a number, name or claim that is not in the facts. No emojis.',
      user: JSON.stringify({ question, facts: built.facts, answer_draft: built.text }),
      maxTokens: 90,
      temperature: 0.2,
      timeoutMs: 3000,
    });
    const text = raw ? cleanLine(raw) : null;
    if (text && text.length <= 320 && numbersAreGrounded(text, { facts: built.facts, draft: built.text })) return text;
    return built.text; 
  }

  async #build(intent, { balls, current, scope, players, team, matchId }) {
    const stats = playerStats(balls);
    const innings = [...new Set(balls.map((b) => b.innings))].sort((a, b) => a - b);
    const byInnings = innings.map((n) => {
      const list = balls.filter((b) => b.innings === n);
      return { innings: n, team: list[0].battingTeam, ...foldInnings(list) };
    });
    const last = balls[balls.length - 1];
    const cur = byInnings.find((i) => i.innings === last.innings);

    switch (intent) {
      case 'top_scorer': {
        const sorted = [...stats.batters].sort((a, b) => b.runs - a.runs || a.balls - b.balls);
        const best = sorted[0];
        const tied = sorted.filter((b) => b.runs === best.runs);
        const facts = { scope, topScorers: tied };
        const text =
          tied.length > 1
            ? `${tied.map((t) => t.name).join(' and ')} are joint top scorers with ${best.runs} runs each in ${scope}.`
            : `${best.name} is the top scorer in ${scope} with ${best.runs} runs off ${best.balls} balls (${plural(best.fours, 'four')}, ${plural(best.sixes, 'six')}).`;
        return { facts, text };
      }
      case 'top_bowler': {
        const sorted = [...stats.bowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs);
        const best = sorted[0];
        if (!best || best.wickets === 0) return { facts: { scope, wickets: 0 }, text: `No bowler has taken a wicket yet in ${scope}.` };
        const facts = { scope, bestBowler: { ...best, overs: oversString(best.legalBalls) } };
        return { facts, text: `${best.name} leads the bowlers in ${scope} with ${plural(best.wickets, 'wicket')}, giving ${best.runs} runs in ${oversString(best.legalBalls)} overs.` };
      }
      case 'sixes':
      case 'fours': {
        const sixes = balls.filter((b) => b.batRuns === 6).length;
        const fours = balls.filter((b) => b.batRuns === 4).length;
        const facts = { scope, fours, sixes, boundaries: fours + sixes };
        const text =
          intent === 'sixes'
            ? `There have been ${plural(sixes, 'six')} in ${scope}.`
            : `There have been ${plural(fours, 'four')} and ${plural(sixes, 'six')} in ${scope}, so ${plural(fours + sixes, 'boundary')} in total.`;
        return { facts, text };
      }
      case 'run_rate': {
        const facts = { team: cur.team, runRate: cur.runRate, runs: cur.runs, overs: cur.overs };
        return { facts, text: `${cur.team} are scoring at ${cur.runRate} runs an over (${cur.runs} runs in ${cur.overs} overs).` };
      }
      case 'required': {
        if (current.target == null || !current.required) {
          const facts = { innings: current.innings, firstInningsScore: current.score.runs };
          return { facts, text: `It is the first innings, so there is no target yet. ${current.battingTeam} have ${current.score.runs} runs so far.` };
        }
        const r = current.required;
        const facts = { team: current.battingTeam, target: current.target, ...r };
        return { facts, text: `${current.battingTeam} need ${r.runsNeeded} more runs from ${r.ballsLeft} balls to reach the target of ${current.target} (required rate ${r.requiredRate}).` };
      }
      case 'last_over': {
        const closed = [...balls].reverse().find((b) => b.overComplete);
        if (!closed) return { facts: { overs: 0 }, text: 'No over has been completed yet.' };
        const runs = balls.filter((b) => b.innings === closed.innings && b.over === closed.over).reduce((s, b) => s + b.runs, 0);
        const facts = { innings: closed.innings, over: closed.over, runs };
        return { facts, text: `The last completed over (over ${closed.over} of innings ${closed.innings}) went for ${plural(runs, 'run')}.` };
      }
      case 'last_ball': {
        const what = last.wicket ? `a wicket (${last.wicketType}, ${last.dismissed} out)` : last.extraType ? `${last.extraType} (${last.runs} runs)` : `${plural(last.batRuns, 'run')}`;
        const facts = { over: last.label, bowler: last.bowler, batter: last.batter, runs: last.runs, wicket: last.wicket };
        return { facts, text: `On the last ball (${last.label}), ${last.bowler} bowled to ${last.batter}: ${what}.` };
      }
      case 'extras': {
        const count = (t) => balls.filter((b) => b.innings === last.innings && b.extraType === t).length;
        const facts = { innings: last.innings, extras: cur.extras, wides: count('wide'), noBalls: count('noball'), byes: count('bye'), legByes: count('legbye') };
        return { facts, text: `In the current innings there are ${cur.extras} extras: ${plural(facts.wides, 'wide')}, ${plural(facts.noBalls, 'no-ball')}, ${plural(facts.byes, 'bye')} and ${plural(facts.legByes, 'leg bye')}.` };
      }
      case 'batting_now':
        return { facts: { batter: last.batter, nonStriker: last.nonStriker }, text: `${last.batter} faced the last ball, with ${last.nonStriker} at the other end.` };
      case 'bowling_now':
        return { facts: { bowler: last.bowler, over: last.over }, text: `${last.bowler} bowled the last ball, in over ${last.over}.` };
      case 'leaderboard': {
        const top = (await this.store.leaderboard(matchId, 3)).map(({ name, points }) => ({ name, points }));
        if (!top.length) return { facts: { entries: 0 }, text: 'Nobody has a prediction score yet. Make a prediction and it will show up after the over.' };
        return { facts: { top }, text: `Prediction leaders: ${top.map((t, i) => `${i + 1}. ${t.name} (${t.points} points)`).join(', ')}.` };
      }
      case 'wickets': {
        const facts = { team: cur.team, wickets: cur.wickets };
        return { facts, text: `${cur.team} have lost ${plural(cur.wickets, 'wicket')} so far.` };
      }
      case 'overs': {
        const left = current.oversPerInnings * 6 - current.score.legalBalls;
        const facts = { overs: current.score.overs, oversPerInnings: current.oversPerInnings, ballsLeft: left };
        return { facts, text: `${current.score.overs} overs have been bowled in this innings, with ${left} balls left out of ${current.oversPerInnings} overs.` };
      }
      case 'score': {
        const row = team ? byInnings.find((i) => i.team === team.name) : cur;
        if (!row) return { facts: { team: team?.name }, text: `${team?.name} have not batted yet in ${scope}.` };
        const facts = { team: row.team, runs: row.runs, wickets: row.wickets, overs: row.overs, runRate: row.runRate };
        return { facts, text: `${row.team} ${row.innings === last.innings ? 'are' : 'scored'} ${row.runs}/${row.wickets} in ${row.overs} overs (run rate ${row.runRate}).` };
      }
      case 'player_batting': {
        const name = players[0];
        const p = stats.batters.find((b) => b.name === name);
        if (!p) return { facts: { player: name }, text: `${name} has not batted yet in ${scope}.` };
        const facts = { player: name, runs: p.runs, balls: p.balls, fours: p.fours, sixes: p.sixes, out: p.out };
        return { facts, text: `${name} has scored ${p.runs} runs off ${p.balls} balls (${plural(p.fours, 'four')}, ${plural(p.sixes, 'six')})${p.out ? ' and is out' : ''}.` };
      }
      case 'player_bowling': {
        const name = players[0];
        const p = stats.bowlers.find((b) => b.name === name);
        if (!p) return { facts: { player: name }, text: `${name} has not bowled yet in ${scope}.` };
        const facts = { player: name, wickets: p.wickets, runs: p.runs, overs: oversString(p.legalBalls) };
        return { facts, text: `${name} has ${plural(p.wickets, 'wicket')} for ${p.runs} runs in ${oversString(p.legalBalls)} overs.` };
      }
      default:
        return null;
    }
  }
}
