/**
 * Minimal client for any OpenAI-compatible chat API (Groq, Gemini, OpenRouter, ...).
 *
 * Failure handling (the AI must never take the app down):
 *   - hard timeout on every call
 *   - circuit breaker: after 3 failures in a row the LLM is skipped for 30 s (20 s after an HTTP 429)
 *   - complete() never throws: it returns null and the caller uses a deterministic fallback
 */
export class Llm {
  constructor(cfg, log = console) {
    this.cfg = cfg;
    this.log = log;
    this.failures = 0;
    this.openUntil = 0;
  }

  get configured() {
    return Boolean(this.cfg.apiKey);
  }

  get available() {
    return this.configured && Date.now() >= this.openUntil;
  }

  async complete({ system, user, maxTokens = 120, temperature = 0.3, timeoutMs }) {
    if (!this.available) return null;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs ?? this.cfg.timeoutMs);
    try {
      const res = await fetch(`${this.cfg.baseUrl.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.cfg.apiKey}` },
        body: JSON.stringify({
          model: this.cfg.model,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
          max_tokens: maxTokens,
          temperature,
        }),
        signal: ctrl.signal,
      });
      if (res.status === 429) {
        this.openUntil = Date.now() + 20_000;
        throw new Error('LLM rate limited (429)');
      }
      if (!res.ok) throw new Error(`LLM HTTP ${res.status}`);
      const data = await res.json();
      const text = data?.choices?.[0]?.message?.content?.trim();
      this.failures = 0;
      return text || null;
    } catch (err) {
      this.failures += 1;
      if (this.failures >= 3) {
        this.openUntil = Date.now() + 30_000;
        this.failures = 0;
      }
      this.log.warn?.(`[llm] call failed: ${err.message}`);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}
