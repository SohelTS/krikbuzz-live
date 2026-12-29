import { Router } from 'express';
import { HttpError, DuplicateError } from '../util/errors.js';
import { wrap, requireString, EMAIL_RE } from '../util/validate.js';
import { hashPassword, verifyPassword, signToken, publicUser } from '../middleware/auth.js';
import { RateLimiter } from '../middleware/rateLimit.js';

export function authRoutes({ config, store, authenticate }) {
  const router = Router();
  // Brute-force guard: only FAILED logins count, so normal signups and logins are never throttled.
  const failedLogins = new RateLimiter({ max: 10, windowMs: 10 * 60_000 });

  router.post(
    '/signup',
    wrap(async (req, res) => {
      const body = req.body || {};
      const email = requireString(body.email, 'email', { max: 254 }).toLowerCase();
      if (!EMAIL_RE.test(email)) throw new HttpError(400, 'invalid_input', 'email is not valid');
      const password = requireString(body.password, 'password', { min: 6, max: 128, trim: false });
      const name = body.name === undefined || body.name === '' ? email.split('@')[0].slice(0, 60) : requireString(body.name, 'name', { max: 60 });

      // The role is NEVER read from the request. Everyone who signs up is a fan; admins are seeded by the server.
      try {
        const user = await store.createUser({ email, name, passwordHash: await hashPassword(password), role: 'fan' });
        res.status(201).json({ token: signToken(user, config.jwtSecret), user: publicUser(user) });
      } catch (err) {
        if (err instanceof DuplicateError) throw new HttpError(409, 'email_taken', 'An account with this email already exists');
        throw err;
      }
    }),
  );

  router.post(
    '/login',
    wrap(async (req, res) => {
      const body = req.body || {};
      const email = requireString(body.email, 'email', { max: 254 }).toLowerCase();
      const password = requireString(body.password, 'password', { min: 1, max: 128, trim: false });
      const key = `${req.ip}|${email}`;
      if (failedLogins.peek(key) >= failedLogins.max) throw new HttpError(429, 'too_many_attempts', 'Too many failed logins. Try again later.');

      const user = await store.findUserByEmail(email);
      // Same error for "no such user" and "wrong password" so the API does not reveal which emails exist
      if (!user || !(await verifyPassword(password, user.passwordHash))) {
        failedLogins.hit(key);
        throw new HttpError(401, 'invalid_credentials', 'Email or password is incorrect');
      }
      res.json({ token: signToken(user, config.jwtSecret), user: publicUser(user) });
    }),
  );

  router.get('/me', authenticate, (req, res) => res.json({ user: publicUser(req.user) }));

  return router;
}
