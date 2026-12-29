import { cleanLine } from './grounding.js';

/**
 * Two layers, because each covers the other's weakness:
 *   1. Rules (instant, free, deterministic, works when the AI is down).
 *   2. AI check (catches context the rules miss): only runs on messages the rules allowed.
 * If the AI is unavailable we fall back to the rules alone rather than blocking everyone.
 */

// Strong profanity / abuse, matched as substrings of the normalised text (so "f u c k" and "fuuuck" are caught).
const STRONG = [
  'fuck', 'shit', 'bitch', 'asshole', 'bastard', 'motherfucker', 'bullshit', 'slut',
  'madarchod', 'bhenchod', 'chutiya', 'chutiye', 'gandu', 'harami', 'bhosdi',
];
// Words that are only abusive as whole words (avoids "class", "assist", "pass" and similar false positives)
const WORDS = new Set([
  'ass', 'dick', 'idiot', 'stupid', 'loser', 'retard', 'scum', 'jerk', 'bsdk', 'mc', 'bc',
   'lauda', 'kamina', 'kameena', 'saala', 'saale',
]);
// Direct attacks and threats
const PATTERNS = [
  /\b(you|u|ur|you're|youre)\s+(are\s+|r\s+)?(an?\s+)?(idiot|stupid|moron|loser|trash|garbage|dumb|useless|pathetic|scum)\b/,
  /\b(kill|murder|rape|hang|beat|hurt|stab|shoot)\s+(you|u|him|her|them|ur|your)\b/,
  /\bgo\s+(and\s+)?(die|kill yourself)\b/,
  /\bkys\b/,
  /\bi\s*(will|'ll|am going to|m gonna|will)\s+(kill|hurt|find|beat)\b/,
  /\b(shut\s*up|stfu)\b.*\b(idiot|stupid|moron|loser)\b/,
];

const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's', '!': 'i', '+': 't' };

function normalise(text) {
  const base = text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[0134578@$!+]/g, (c) => LEET[c] ?? c);
  const collapsed = base.replace(/(.)\1{2,}/g, '$1$1'); // "fuuuuck" -> "fuuck"
  const spaced = collapsed.replace(/[^a-z\s']/g, ' ');
  const raw = spaced.split(/\s+/).filter(Boolean);
  // Join runs of single letters so "f u c k" becomes "fuck". Matching is per word (never across words),
  // so innocent text like "this hit" can not accidentally form a bad word.
  const words = [];
  let run = '';
  for (const w of raw) {
    if (w.length === 1) run += w;
    else {
      if (run) words.push(run), (run = '');
      words.push(w);
    }
  }
  if (run) words.push(run);
  const squash = (w) => w.replace(/(.)\1+/g, '$1'); 
  return { words: words.map((w) => w.replace(/'/g, '')), squashedWords: words.map((w) => squash(w.replace(/'/g, ''))), spaced };
}

export function ruleCheck(text) {
  const { words, squashedWords, spaced } = normalise(text);
  const strong = STRONG.map((w) => w.replace(/(.)\1+/g, '$1'));
  if (squashedWords.some((w) => strong.some((s) => w.includes(s)))) return { blocked: true, reason: 'abusive language', by: 'rules' };
  if (words.some((w) => WORDS.has(w))) return { blocked: true, reason: 'abusive language', by: 'rules' };
  if (PATTERNS.some((p) => p.test(spaced))) return { blocked: true, reason: 'insult or threat', by: 'rules' };
  return { blocked: false };
}

const SYSTEM = [
  'You are a strict but fair chat moderator for a cricket fan chat room.',
  'Reply with ONLY compact JSON: {"abusive":true|false,"reason":"short reason"}.',
  'abusive=true for hate speech, slurs, harassment, threats, sexual content or personal attacks (in any language, including Hindi written in English letters).',
  'Passionate cricket opinions, banter about teams and criticism of players or umpires WITHOUT abuse are fine.',
].join(' ');

export class Moderator {
  constructor({ llm, log = console }) {
    this.llm = llm;
    this.log = log;
  }

  async check(text) {
    const rules = ruleCheck(text);
    if (rules.blocked) return rules;
    if (!this.llm.available) return { blocked: false, by: 'rules' };
    const raw = await this.llm.complete({ system: SYSTEM, user: text, maxTokens: 40, temperature: 0, timeoutMs: 2500 });
    if (!raw) return { blocked: false, by: 'rules' }; // AI down or slow: rely on the rules
    try {
      const json = JSON.parse(cleanLine(raw).replace(/^json/i, '').trim());
      if (json.abusive === true) return { blocked: true, reason: String(json.reason || 'abusive content').slice(0, 80), by: 'ai' };
    } catch {
      /* unparseable verdict: treat as "not flagged" */
    }
    return { blocked: false, by: 'ai' };
  }
}
