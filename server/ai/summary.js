import { foldInnings, playerStats, oversString } from '../domain/scoring.js';
import { numbersAreGrounded, cleanLine } from './grounding.js';

/**
 * when an innings ends, produce a 3-point summary. The facts are computed from stored balls;
 * the model may only reword them (same number guard as everywhere else), otherwise templates are used.
 */
export class SummaryService {
  constructor({ store, hub, llm, log = console }) {
    Object.assign(this, { store, hub, llm, log });
    this.cache = new Map(); // `${matchId}:${innings}` -> { innings, highlights, source }
  }

  get(matchId, innings) {
    return this.cache.get(`${matchId}:${innings}`) ?? null;
  }

  async generate(matchId, innings) {
    try {
      const balls = await this.store.ballsForInnings(matchId, innings);
      if (!balls.length) return null;
      const total = foldInnings(balls);
      const { batters, bowlers } = playerStats(balls);
      const topBat = [...batters].sort((a, b) => b.runs - a.runs)[0];
      const topBowl = [...bowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0];
      const boundaries = balls.filter((b) => b.batRuns === 4 || b.batRuns === 6).length;
      const facts = {
        team: balls[0].battingTeam,
        total: `${total.runs}/${total.wickets}`,
        overs: total.overs,
        topBatter: { name: topBat.name, runs: topBat.runs, balls: topBat.balls },
        bestBowler: { name: topBowl.name, wickets: topBowl.wickets, runs: topBowl.runs, overs: oversString(topBowl.legalBalls) },
        boundaries,
      };
      const template = [
        `${facts.team} finished on ${facts.total} after ${facts.overs} overs.`,
        `${topBat.name} top-scored with ${topBat.runs} off ${topBat.balls} balls.`,
        topBowl.wickets
          ? `${topBowl.name} was the pick of the bowlers with ${topBowl.wickets} wicket${topBowl.wickets === 1 ? '' : 's'} for ${topBowl.runs}.`
          : `The innings produced ${boundaries} boundaries in total.`,
      ];

      let highlights = template;
      let source = 'template';
      const raw = await this.llm.complete({
        system:
          'Write exactly 3 short cricket innings highlights as a JSON array of 3 strings. Use ONLY the facts provided; never add a number or name that is not in them. Output the JSON array only.',
        user: JSON.stringify(facts),
        maxTokens: 160,
        temperature: 0.3,
        timeoutMs: 4000,
      });
      if (raw) {
        try {
          const arr = JSON.parse(raw.replace(/^```(?:json)?|```$/g, '').trim());
          if (Array.isArray(arr) && arr.length === 3 && arr.every((s) => typeof s === 'string' && numbersAreGrounded(s, { facts, template }))) {
            highlights = arr.map(cleanLine);
            source = 'ai';
          }
        } catch {
          /* keep the template */
        }
      }
      const summary = { innings, highlights, source };
      this.cache.set(`${matchId}:${innings}`, summary);
      if (this.cache.size > 50) this.cache.delete(this.cache.keys().next().value);
      this.hub.broadcast(matchId, { type: 'summary', ...summary });
      return summary;
    } catch (err) {
      this.log.error('[summary] failed', err);
      return null;
    }
  }
}
