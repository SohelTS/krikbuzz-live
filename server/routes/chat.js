import { Router } from 'express';
import { HttpError } from '../util/errors.js';
import { wrap, requireString } from '../util/validate.js';
import { RateLimiter } from '../middleware/rateLimit.js';

export function chatRoutes({ config, store, hub, engines, ai, authenticate }) {
  const router = Router();
  const chatLimiter = new RateLimiter({ max: config.chatRateMax, windowMs: config.chatRateWindowMs }); // 5 messages / 10 s
  const askLimiter = new RateLimiter({ max: 10, windowMs: 60_000 }); // protects the LLM quota

  const engineOf = (req) => {
    const engine = engines.get(req.params.id);
    if (!engine) throw new HttpError(404, 'match_not_found', 'No such match');
    return engine;
  };

  router.get(
    '/:id/chat',
    wrap(async (req, res) => {
      const engine = engineOf(req);
      res.json({ messages: await store.recentChat(engine.id, 50) });
    }),
  );

  router.post(
    '/:id/chat',
    authenticate,
    wrap(async (req, res) => {
      const engine = engineOf(req);
      const text = requireString((req.body || {}).text, 'text', { min: 1, max: 300 });

      // 1) rate limit first, so spam never reaches the moderation model
      const rate = chatLimiter.hit(`${engine.id}:${req.user.id}`);
      if (!rate.ok) {
        res.set('Retry-After', String(Math.ceil(rate.retryAfterMs / 1000)));
        throw new HttpError(429, 'rate_limited', 'Slow down: max 5 messages per 10 seconds', { retryAfterMs: rate.retryAfterMs });
      }
      // 2) moderation: rules + AI. Abusive messages are rejected with 422 and never stored or broadcast.
      const verdict = await ai.moderator.check(text);
      if (verdict.blocked) throw new HttpError(422, 'message_blocked', `Message blocked: ${verdict.reason}`);

      const message = await store.insertChat({
        matchId: engine.id, userId: req.user.id, name: req.user.name, text, ts: Date.now(),
      });
      const out = { id: message.id, userId: message.userId, name: message.name, text: message.text, ts: message.ts };
      hub.broadcast(engine.id, { type: 'chat', message: out });
      res.status(201).json({ message: out });
    }),
  );

  router.post(
    '/:id/ask',
    authenticate,
    wrap(async (req, res) => {
      const engine = engineOf(req);
      const question = requireString((req.body || {}).question, 'question', { min: 2, max: 300 });
      const rate = askLimiter.hit(req.user.id);
      if (!rate.ok) {
        res.set('Retry-After', String(Math.ceil(rate.retryAfterMs / 1000)));
        throw new HttpError(429, 'rate_limited', 'Too many questions, try again in a moment');
      }
      const { answer, grounded, intent } = await ai.ask.answer(engine.id, question);
      res.json({ answer, grounded, intent });
    }),
  );

  return router;
}
