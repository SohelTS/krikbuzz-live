import { DuplicateError } from '../util/errors.js';

/**
 * In-memory implementation of the store contract. Used by the test-suite and for local
 * development without a database. MongoStore implements exactly the same methods.
 */
export class MemoryStore {
  constructor() {
    this.users = [];
    this.matches = new Map();
    this.balls = new Map(); // matchId -> balls sorted by seq
    this.predictions = [];
    this.chat = [];
    this.nextId = 1;
  }

  async init() {}
  async close() {}
  #id() {
    return String(this.nextId++);
  }
  #ballsOf(matchId) {
    if (!this.balls.has(matchId)) this.balls.set(matchId, []);
    return this.balls.get(matchId);
  }

  // ---- users
  async createUser(u) {
    if (this.users.some((x) => x.email === u.email)) throw new DuplicateError('email');
    const doc = { id: this.#id(), createdAt: Date.now(), ...u };
    this.users.push(doc);
    return { ...doc };
  }
  async findUserByEmail(email) {
    const u = this.users.find((x) => x.email === email);
    return u ? { ...u } : null;
  }
  async findUserById(id) {
    const u = this.users.find((x) => x.id === String(id));
    return u ? { ...u } : null;
  }

  // ---- matches
  async upsertMatch(m) {
    this.matches.set(m.id, { ...m });
  }
  async getMatch(id) {
    const m = this.matches.get(id);
    return m ? { ...m } : null;
  }
  async listMatches() {
    return [...this.matches.values()].map((m) => ({ ...m }));
  }

  // ---- balls
  async insertBall(b) {
    const arr = this.#ballsOf(b.matchId);
    if (arr.some((x) => x.seq === b.seq)) throw new DuplicateError('seq');
    arr.push({ ...b });
    arr.sort((x, y) => x.seq - y.seq);
  }
  async ballsSince(matchId, since, limit = 5000) {
    return this.#ballsOf(matchId).filter((b) => b.seq > since).slice(0, limit).map((b) => ({ ...b }));
  }
  async ballsForInnings(matchId, innings) {
    return this.#ballsOf(matchId).filter((b) => b.innings === innings).map((b) => ({ ...b }));
  }
  async ballsFromInnings(matchId, minInnings) {
    return this.#ballsOf(matchId).filter((b) => b.innings >= minInnings).map((b) => ({ ...b }));
  }
  async lastBall(matchId) {
    const arr = this.#ballsOf(matchId);
    return arr.length ? { ...arr[arr.length - 1] } : null;
  }
  async updateBall(matchId, seq, patch) {
    const b = this.#ballsOf(matchId).find((x) => x.seq === seq);
    if (b) Object.assign(b, patch);
  }
  async pruneBalls(matchId, keepLast) {
    const arr = this.#ballsOf(matchId);
    if (arr.length > keepLast) arr.splice(0, arr.length - keepLast);
  }

  // ---- predictions
  async insertPrediction(p) {
    const clash = this.predictions.some(
      (x) => x.matchId === p.matchId && x.userId === p.userId && x.innings === p.innings && x.over === p.over,
    );
    if (clash) throw new DuplicateError('prediction');
    const doc = { id: this.#id(), settled: false, points: null, createdAt: Date.now(), ...p };
    this.predictions.push(doc);
    return { ...doc };
  }
  async predictionsForOver(matchId, innings, over) {
    return this.predictions.filter((p) => p.matchId === matchId && p.innings === innings && p.over === over).map((p) => ({ ...p }));
  }
  async settlePrediction(id, { points, actualBucket }) {
    const p = this.predictions.find((x) => x.id === id);
    if (p) Object.assign(p, { points, actualBucket, settled: true });
  }
  async voidUnsettled(matchId, beforeInnings) {
    for (const p of this.predictions) {
      if (p.matchId === matchId && !p.settled && p.innings < beforeInnings) Object.assign(p, { settled: true, points: 0, void: true });
    }
  }
  async userPredictions(matchId, userId, limit = 50) {
    return this.predictions
      .filter((p) => p.matchId === matchId && p.userId === userId)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limit)
      .map((p) => ({ ...p }));
  }
  async leaderboard(matchId, limit = 20) {
    const byUser = new Map();
    for (const p of this.predictions) {
      if (p.matchId !== matchId || !p.settled || p.void) continue;
      const row = byUser.get(p.userId) || { userId: p.userId, name: p.name, points: 0, played: 0, exact: 0 };
      row.points += p.points;
      row.played += 1;
      row.exact += p.points === 10 ? 1 : 0;
      byUser.set(p.userId, row);
    }
    return [...byUser.values()]
      .sort((a, b) => b.points - a.points || b.exact - a.exact || a.name.localeCompare(b.name))
      .slice(0, limit)
      .map((r, i) => ({ rank: i + 1, ...r }));
  }

  // ---- chat
  async insertChat(m) {
    const doc = { id: this.#id(), ...m };
    this.chat.push(doc);
    return { ...doc };
  }
  async recentChat(matchId, limit = 50) {
    return this.chat.filter((m) => m.matchId === matchId).slice(-limit).map((m) => ({ ...m }));
  }
}
