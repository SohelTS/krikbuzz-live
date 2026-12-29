import { MongoClient, ObjectId } from 'mongodb';
import { DuplicateError } from '../util/errors.js';

const isDup = (e) => e && e.code === 11000;

// Mongo documents -> plain objects with a string `id` (the rest of the app never sees ObjectId)
const withId = (doc) => {
  if (!doc) return null;
  const { _id, ...rest } = doc;
  return { id: _id.toString(), ...rest };
};
const noId = (doc) => {
  if (!doc) return null;
  const { _id, ...rest } = doc;
  return rest;
};

/** Production store. Same methods as MemoryStore. The unique indexes below are what enforce the business rules. */
export class MongoStore {
  constructor(uri, dbName) {
    this.client = new MongoClient(uri, { serverSelectionTimeoutMS: 10_000 });
    this.dbName = dbName;
  }

  async init() {
    await this.client.connect();
    const db = this.client.db(this.dbName);
    this.users = db.collection('users');
    this.matches = db.collection('matches');
    this.balls = db.collection('balls');
    this.predictions = db.collection('predictions');
    this.chat = db.collection('chat');
    await Promise.all([
      this.users.createIndex({ email: 1 }, { unique: true }),
      // one seq per match, ever: replay and ordering depend on it
      this.balls.createIndex({ matchId: 1, seq: 1 }, { unique: true }),
      this.balls.createIndex({ matchId: 1, innings: 1 }),
      // one prediction per fan per over, enforced by the database (not just by the API)
      this.predictions.createIndex({ matchId: 1, userId: 1, innings: 1, over: 1 }, { unique: true }),
      this.predictions.createIndex({ matchId: 1, innings: 1, over: 1 }),
      this.chat.createIndex({ matchId: 1, ts: -1 }),
    ]);
  }
  async close() {
    await this.client.close();
  }

  // ---- users
  async createUser(u) {
    try {
      const doc = { createdAt: Date.now(), ...u };
      const res = await this.users.insertOne(doc);
      return withId({ _id: res.insertedId, ...doc });
    } catch (e) {
      if (isDup(e)) throw new DuplicateError('email');
      throw e;
    }
  }
  async findUserByEmail(email) {
    return withId(await this.users.findOne({ email }));
  }
  async findUserById(id) {
    if (!ObjectId.isValid(id)) return null;
    return withId(await this.users.findOne({ _id: new ObjectId(id) }));
  }

  // ---- matches
  async upsertMatch(m) {
    const { id, ...rest } = m;
    await this.matches.updateOne({ _id: id }, { $set: rest }, { upsert: true });
  }
  async getMatch(id) {
    const d = await this.matches.findOne({ _id: id });
    return d ? { id: d._id, ...noId(d) } : null;
  }
  async listMatches() {
    return (await this.matches.find().toArray()).map((d) => ({ id: d._id, ...noId(d) }));
  }

  // ---- balls
  async insertBall(b) {
    try {
      await this.balls.insertOne({ ...b });
    } catch (e) {
      if (isDup(e)) throw new DuplicateError('seq');
      throw e;
    }
  }
  async ballsSince(matchId, since, limit = 5000) {
    const docs = await this.balls.find({ matchId, seq: { $gt: since } }).sort({ seq: 1 }).limit(limit).toArray();
    return docs.map(noId);
  }
  async ballsForInnings(matchId, innings) {
    return (await this.balls.find({ matchId, innings }).sort({ seq: 1 }).toArray()).map(noId);
  }
  async ballsFromInnings(matchId, minInnings) {
    return (await this.balls.find({ matchId, innings: { $gte: minInnings } }).sort({ seq: 1 }).toArray()).map(noId);
  }
  async lastBall(matchId) {
    return noId(await this.balls.findOne({ matchId }, { sort: { seq: -1 } }));
  }
  async updateBall(matchId, seq, patch) {
    await this.balls.updateOne({ matchId, seq }, { $set: patch });
  }
  async pruneBalls(matchId, keepLast) {
    const last = await this.lastBall(matchId);
    if (!last) return;
    await this.balls.deleteMany({ matchId, seq: { $lte: last.seq - keepLast } });
  }

  // ---- predictions
  async insertPrediction(p) {
    try {
      const doc = { settled: false, points: null, createdAt: Date.now(), ...p };
      const res = await this.predictions.insertOne(doc);
      return withId({ _id: res.insertedId, ...doc });
    } catch (e) {
      if (isDup(e)) throw new DuplicateError('prediction');
      throw e;
    }
  }
  async predictionsForOver(matchId, innings, over) {
    return (await this.predictions.find({ matchId, innings, over }).toArray()).map(withId);
  }
  async settlePrediction(id, { points, actualBucket }) {
    await this.predictions.updateOne({ _id: new ObjectId(id) }, { $set: { points, actualBucket, settled: true } });
  }
  async voidUnsettled(matchId, beforeInnings) {
    await this.predictions.updateMany(
      { matchId, settled: false, innings: { $lt: beforeInnings } },
      { $set: { settled: true, points: 0, void: true } },
    );
  }
  async userPredictions(matchId, userId, limit = 50) {
    return (await this.predictions.find({ matchId, userId }).sort({ createdAt: -1 }).limit(limit).toArray()).map(withId);
  }
  async leaderboard(matchId, limit = 20) {
    const rows = await this.predictions
      .aggregate([
        { $match: { matchId, settled: true, void: { $ne: true } } },
        {
          $group: {
            _id: '$userId',
            name: { $last: '$name' },
            points: { $sum: '$points' },
            played: { $sum: 1 },
            exact: { $sum: { $cond: [{ $eq: ['$points', 10] }, 1, 0] } },
          },
        },
        { $sort: { points: -1, exact: -1, name: 1 } },
        { $limit: limit },
      ])
      .toArray();
    return rows.map((r, i) => ({ rank: i + 1, userId: r._id, name: r.name, points: r.points, played: r.played, exact: r.exact }));
  }

  // ---- chat
  async insertChat(m) {
    const doc = { ...m };
    const res = await this.chat.insertOne(doc);
    return withId({ _id: res.insertedId, ...doc });
  }
  async recentChat(matchId, limit = 50) {
    const docs = await this.chat.find({ matchId }).sort({ ts: -1 }).limit(limit).toArray();
    return docs.reverse().map(withId);
  }
}
