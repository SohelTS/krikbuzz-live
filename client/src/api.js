const TOKEN_KEY = 'kb:token';
const USER_KEY = 'kb:user';

// localStorage can throw (private mode, blocked storage): every access is wrapped so the app still works.
const read = (k) => {
  try { return localStorage.getItem(k); } catch { return null; }
};
const write = (k, v) => {
  try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* ignore */ }
};

export const session = {
  get token() { return read(TOKEN_KEY); },
  get user() {
    try { return JSON.parse(read(USER_KEY)); } catch { return null; }
  },
  save(token, user) { write(TOKEN_KEY, token); write(USER_KEY, JSON.stringify(user)); },
  clear() { write(TOKEN_KEY, null); write(USER_KEY, null); },
};

export class ApiError extends Error {
  constructor(status, code, message, data) {
    super(message);
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

export async function api(path, { method = 'GET', body } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (session.token) headers.authorization = `Bearer ${session.token}`;
  let res;
  try {
    res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError(0, 'network', 'No connection. Check your internet and try again.');
  }
  let data = null;
  try { data = await res.json(); } catch { /* empty body */ }
  if (!res.ok) {
    if (res.status === 401 && session.token) session.clear(); // expired token: drop it so the UI asks to log in again
    throw new ApiError(res.status, data?.error || 'error', data?.message || `Request failed (${res.status})`, data);
  }
  return data;
}

// Last known scoreboard, shown when the phone is offline (offline scorecard)
export const lastKnown = {
  save(snapshot) { write('kb:last', JSON.stringify(snapshot)); },
  load() {
    try { return JSON.parse(read('kb:last')); } catch { return null; }
  },
};
