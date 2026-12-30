import crypto from 'node:crypto';

// Provider presets. All three expose an OpenAI-compatible /chat/completions endpoint,
// so one small client (ai/llm.js) works for every provider. Override with LLM_BASE_URL / LLM_MODEL.
const PRESETS = {
  groq: { baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.1-8b-instant' },
  gemini: { baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.0-flash' },
  openrouter: { baseUrl: 'https://openrouter.ai/api/v1', model: 'meta-llama/llama-3.1-8b-instruct:free' },
};

const num = (v, d) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d);

/** Reads all settings from environment variables in one place. */
export function loadConfig(env = process.env) {
  const provider = (env.LLM_PROVIDER || 'groq').toLowerCase();
  const preset = PRESETS[provider] || PRESETS.groq;
  const isProd = env.NODE_ENV === 'production';

  let jwtSecret = env.JWT_SECRET;
  if (!jwtSecret) {
    jwtSecret = crypto.randomBytes(32).toString('hex');
    if (isProd) console.warn('[config] JWT_SECRET is not set - using a random secret. Logins will reset on every restart. Set JWT_SECRET!');
  }

  return {
    isProd,
    port: num(env.PORT, 3000),
    jwtSecret,
    mongoUri: env.MONGODB_URI || '',
    mongoDb: env.MONGODB_DB || 'krikbuzz',
    // Simulator
    ballIntervalMs: num(env.BALL_INTERVAL_MS, 2500), // spec: "at least one ball every 3 seconds"
    oversPerInnings: num(env.OVERS_PER_INNINGS, 10),
    autoplay: env.AUTOPLAY !== 'false',
    retainBalls: num(env.RETAIN_BALLS, 3000), // keeps the free database small on an always-live match

    // Admin account is created at startup ONLY when ADMIN_PASSWORD is set. There is no default password.
    adminEmail: (env.ADMIN_EMAIL || 'admin@krikbuzz.live').toLowerCase(),
    adminPassword: env.ADMIN_PASSWORD || '',
    // Chat
    chatRateMax: num(env.CHAT_RATE_MAX, 5),
    chatRateWindowMs: num(env.CHAT_RATE_WINDOW_MS, 10_000),
    // LLM (optional: every AI feature has a safe fallback)
    llm: {
      provider,
      apiKey: env.LLM_API_KEY || '',
      baseUrl: env.LLM_BASE_URL || preset.baseUrl,
      model: env.LLM_MODEL || preset.model,
      timeoutMs: num(env.LLM_TIMEOUT_MS, 3500),
    },
  };
}
