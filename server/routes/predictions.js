import { Router } from 'express';
import { HttpError, DuplicateError } from '../util/errors.js';
import { wrap, requireInt } from '../util/validate.js';
import { BUCKETS } from '../domain/scoring.js';

export function predictionRoutes({ config, store, engines, authenticate }) {
  const router = Router();

  const engineOf = (req) => {
    const engine = engines.get(req.params.id);
    if (!engine) throw new HttpError(404, 'match_not_found', 'No such match');
    return engine;
  };

  router.post(
    '/:id/predictions',
    authenticate,
    wrap(async (req, res) => {
      const engine = engineOf(req);
      const body = req.body || {};
      const innings = requireInt(body.innings, 'innings', { min: 1 });
      const over = requireInt(body.over, 'over', { min: 1, max: config.oversPerInnings });
      if (!BUCKETS.includes(body.bucket)) throw new HttpError(400, 'invalid_input', `bucket must be one of ${BUCKETS.join(', ')}`);
      if (innings > engine.lock.innings + 1) throw new HttpError(400, 'invalid_input', 'That innings is too far ahead to predict');

      // Locked once the over has started (checked on the server, so a stale or modified client cannot cheat)
      if (engine.isLocked(innings, over)) throw new HttpError(409, 'prediction_locked', 'That over has already started');

      try {
        const p = await store.insertPrediction({
          matchId: engine.id, userId: req.user.id, name: req.user.name, innings, over, bucket: body.bucket,
        });
        res.status(201).json({ prediction: { id: p.id, innings, over, bucket: p.bucket } });
      } catch (err) {
        // One prediction per fan per over: the unique index in the database decides, even for simultaneous requests
        if (err instanceof DuplicateError) throw new HttpError(409, 'already_predicted', 'You already predicted this over');
        throw err;
      }
    }),
  );

  router.get(
    '/:id/predictions/mine',
    authenticate,
    wrap(async (req, res) => {
      const engine = engineOf(req);
      const list = await store.userPredictions(engine.id, req.user.id, 30);
      res.json({
        predictions: list.map((p) => ({
          id: p.id, innings: p.innings, over: p.over, bucket: p.bucket,
          settled: p.settled, points: p.points, actualBucket: p.actualBucket ?? null,
        })),
      });
    }),
  );

  router.get(
    '/:id/leaderboard',
    wrap(async (req, res) => {
      const engine = engineOf(req);
      res.json({ leaderboard: await store.leaderboard(engine.id, 20) });
    }),
  );

  return router;
}
