import { HttpError } from './errors.js';

/** Wraps an async route so a thrown error reaches the error middleware instead of hanging the request. */
export const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export function requireString(value, field, { min = 1, max = 500, trim = true } = {}) {
  if (typeof value !== 'string') throw new HttpError(400, 'invalid_input', `${field} must be a string`);
  const v = trim ? value.trim() : value;
  if (v.length < min || v.length > max) throw new HttpError(400, 'invalid_input', `${field} must be ${min}-${max} characters`);
  return v;
}

export function requireInt(value, field, { min = -Infinity, max = Infinity } = {}) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new HttpError(400, 'invalid_input', `${field} must be an integer between ${min} and ${max}`);
  }
  return value;
}

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
