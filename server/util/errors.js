/** An error that maps straight to an HTTP response: { error: code, message } with the given status. */
export class HttpError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message || code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

/** Thrown by a store when a unique constraint is violated (same email, same seq, same prediction). */
export class DuplicateError extends Error {
  constructor(field) {
    super(`duplicate ${field}`);
    this.field = field;
  }
}
