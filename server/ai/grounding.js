// The guard shared by commentary, "Ask the match" and innings summaries.
// Rule: the LLM may only PHRASE facts that our code computed from the database. After it answers we
// check that every number in its text appears in the facts we gave it. If one does not, the answer is
// thrown away and a deterministic template is used instead.

const NUM = /\d+(?:\.\d+)?/g;

/** All numbers that appear anywhere in the facts (decimals also contribute their integer parts). */
export function allowedNumbers(facts) {
  const allowed = new Set();
  for (const token of JSON.stringify(facts).match(NUM) || []) {
    allowed.add(token);
    if (token.includes('.')) for (const part of token.split('.')) allowed.add(String(Number(part)));
  }
  return allowed;
}

/** True when every number in `text` is present in `facts`. */
export function numbersAreGrounded(text, facts) {
  const allowed = allowedNumbers(facts);
  for (const token of text.match(NUM) || []) {
    if (!allowed.has(token) && !allowed.has(String(Number(token)))) return false;
  }
  return true;
}

/** Strips quotes/markdown the model sometimes adds and keeps a single line. */
export function cleanLine(text) {
  return String(text || '')
    .replace(/^["'`\s]+|["'`\s]+$/g, '')
    .replace(/[*_#>]/g, '')
    .replace(/\s*\n+\s*/g, ' ')
    .trim();
}
