import crypto from 'node:crypto';
import { promisify } from 'node:util';
import jwt from 'jsonwebtoken';
import { HttpError } from '../util/errors.js';

const scrypt = promisify(crypto.scrypt);

/** Passwords are hashed with scrypt (built into Node, memory-hard, salted).*/
export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}

export async function verifyPassword(password, stored) {
  const [alg, saltHex, keyHex] = String(stored).split('$');
  if (alg !== 'scrypt' || !saltHex || !keyHex) return false;
  const expected = Buffer.from(keyHex, 'hex');
  const actual = await scrypt(password, Buffer.from(saltHex, 'hex'), expected.length);
  return crypto.timingSafeEqual(expected, actual); // constant-time compare
}

export const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name, role: u.role });

export function signToken(user, secret) {
  // The token only identifies the user. The ROLE is always read from the database on each request,
  // so a token can never grant more than the user currently has.
  return jwt.sign({ sub: user.id }, secret, { expiresIn: '7d' });
}

/** Express middleware factory: requires "Authorization: Bearer <token>", loads the user, attaches req.user. */
export function authenticate({ config, store }) {
  return async (req, _res, next) => {
    try {
      const header = req.headers.authorization || '';
      const [scheme, token] = header.split(' ');
      if (scheme !== 'Bearer' || !token) throw new HttpError(401, 'unauthorized', 'Missing bearer token');
      let payload;
      try {
        payload = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
      } catch {
        throw new HttpError(401, 'unauthorized', 'Invalid or expired token');
      }
      const user = await store.findUserById(payload.sub);
      if (!user) throw new HttpError(401, 'unauthorized', 'User no longer exists');
      req.user = user;
      next();
    } catch (e) {
      next(e);
    }
  };
}

/** Role check that runs on the server after authenticate(). Hiding a button in the UI is never enough. */
export const requireRole = (role) => (req, _res, next) => {
  if (!req.user || req.user.role !== role) return next(new HttpError(403, 'forbidden', `Requires role: ${role}`));
  next();
};
