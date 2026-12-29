// Generates one realistic delivery. The random source is injectable so tests can be deterministic.

const OUTCOMES = [
  { w: 30, make: () => ({ batRuns: 0 }) }, // dot ball
  { w: 27, make: () => ({ batRuns: 1 }) },
  { w: 8, make: () => ({ batRuns: 2 }) },
  { w: 1, make: () => ({ batRuns: 3 }) },
  { w: 12, make: () => ({ batRuns: 4 }) },
  { w: 6, make: () => ({ batRuns: 6 }) },
  { w: 4.5, make: (rng) => ({ batRuns: 0, wicket: true, wicketType: pick(rng, ['bowled', 'caught', 'caught', 'lbw', 'run out', 'stumped']) }) },
  { w: 3.5, make: () => ({ batRuns: 0, extraType: 'wide', extraRuns: 1 }) },
  { w: 1.5, make: (rng) => ({ batRuns: pick(rng, [0, 0, 1, 4]), extraType: 'noball', extraRuns: 1 }) },
  { w: 1.5, make: () => ({ batRuns: 0, extraType: 'legbye', extraRuns: 1 }) },
  { w: 1, make: () => ({ batRuns: 0, extraType: 'bye', extraRuns: 1 }) },
];
const TOTAL_WEIGHT = OUTCOMES.reduce((sum, o) => sum + o.w, 0);

function pick(rng, list) {
  return list[Math.floor(rng() * list.length)];
}

/** Returns { batRuns, extraType, extraRuns, wicket, wicketType } for one delivery. */
export function rollDelivery(rng = Math.random) {
  let r = rng() * TOTAL_WEIGHT;
  let chosen = OUTCOMES[0];
  for (const o of OUTCOMES) {
    r -= o.w;
    if (r < 0) {
      chosen = o;
      break;
    }
  }
  const d = chosen.make(rng);
  return {
    batRuns: d.batRuns ?? 0,
    extraType: d.extraType ?? null,
    extraRuns: d.extraRuns ?? 0,
    wicket: Boolean(d.wicket),
    wicketType: d.wicketType ?? null,
  };
}

/** Wides and no-balls are not legal deliveries: they do not count towards the six balls of an over. */
export function isLegal(delivery) {
  return delivery.extraType !== 'wide' && delivery.extraType !== 'noball';
}
