import { Router } from 'express';
import { HttpError } from '../util/errors.js';
import { wrap, requireInt } from '../util/validate.js';
import { requireRole } from '../middleware/auth.js';

export function matchRoutes({ store, hub, engines, ai, authenticate }) {
  const router = Router();

  const engineOf = (req) => {
    const engine = engines.get(req.params.id);
    if (!engine) throw new HttpError(404, 'match_not_found', 'No such match');
    return engine;
  };

  router.get('/', (_req, res) => {
    res.json({ matches: [...engines.values()].map((e) => ({ ...e.snapshot(), viewers: hub.count(e.id) })) });
  });

  router.get('/:id', (req, res) => {
    const engine = engineOf(req);
    res.json({ ...engine.snapshot(), viewers: hub.count(engine.id) });
  });

  // Catch-up endpoint: every ball AFTER `since`, in order.
  router.get(
    '/:id/balls',
    wrap(async (req, res) => {
      const engine = engineOf(req);
      const raw = req.query.since === undefined ? 0 : Number(req.query.since);
      if (!Number.isInteger(raw) || raw < 0) throw new HttpError(400, 'invalid_input', 'since must be a non-negative integer');
      res.json({ balls: await store.ballsSince(engine.id, raw, 5000) });
    }),
  );

  router.get('/:id/summary', (req, res) => {
    const engine = engineOf(req);
    const innings = Number(req.query.innings);
    if (!Number.isInteger(innings) || innings < 1) throw new HttpError(400, 'invalid_input', 'innings is required');
    const summary = ai.summary.get(engine.id, innings);
    if (!summary) throw new HttpError(404, 'summary_not_ready', 'No summary for that innings yet');
    res.json({ summary });
  });

  // Admin only. Roles are enforced here on the server; the UI hiding the button is just convenience.
  router.post(
    '/:id/simulate',
    authenticate,
    requireRole('admin'),
    wrap(async (req, res) => {
      const engine = engineOf(req);
      const body = req.body || {};
      if (body.autoplay !== undefined) engine.setAutoplay(Boolean(body.autoplay));
      const count = body.count === undefined ? (body.autoplay === undefined ? 1 : 0) : requireInt(body.count, 'count', { min: 0, max: 120 });
      if (count > 0) await engine.bowl(count);
      res.json({ ok: true, generated: count, lastSeq: engine.seq, autoplay: engine.autoplay });
    }),
  );

  return router;
}
