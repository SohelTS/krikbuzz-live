import { MemoryStore } from './memory.js';
import { MongoStore } from './mongo.js';

/** MongoDB when MONGODB_URI is set (production), otherwise an in-memory store (local dev and tests). */
export async function createStore(config) {
  if (config.mongoUri) {
    const store = new MongoStore(config.mongoUri, config.mongoDb);
    await store.init();
    console.log('[store] connected to MongoDB');
    return store;
  }
  console.warn('[store] MONGODB_URI not set - using the in-memory store (data is lost on restart)');
  const store = new MemoryStore();
  await store.init();
  return store;
}
