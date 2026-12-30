import WebSocket from 'ws';
import { startServer } from '../server/bootstrap.js';
import { loadConfig } from '../server/config.js';
import { MemoryStore } from '../server/store/memory.js';
import { MongoStore } from '../server/store/mongo.js';

const silent = { log() {}, info() {}, warn() {}, error() {} };

/** Starts a real server on a random port with an in-memory store. No LLM key: every AI feature uses its fallback. */
export async function boot(env = {}, opts = {}) {
  const config = loadConfig({
    PORT: '0', BALL_INTERVAL_MS: '300', OVERS_PER_INNINGS: '3', AUTOPLAY: 'false', JWT_SECRET: 'test-secret', ADMIN_PASSWORD: 'test-only-admin-pass', ...env,
  });
  // In-memory by default. Set TEST_MONGO_URI to run the exact same suite against a real MongoDB.
  const store = process.env.TEST_MONGO_URI
    ? new MongoStore(process.env.TEST_MONGO_URI, `kb_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`)
    : new MemoryStore();
  await store.init();
  const srv = await startServer(config, { store, log: silent, ...opts });
  const base = `http://127.0.0.1:${srv.port}`;
  let n = 0;

  async function api(method, path, { token, body } = {}) {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, json, headers: res.headers };
  }

  async function signup(name = 'Fan') {
    n += 1;
    const r = await api('POST', '/api/auth/signup', { body: { email: `fan${n}-${Date.now()}@test.io`, password: 'secret123', name } });
    return { token: r.json.token, user: r.json.user };
  }

  async function adminToken() {
    const r = await api('POST', '/api/auth/login', { body: { email: config.adminEmail, password: config.adminPassword } });
    return r.json.token;
  }

  /** Opens a WebSocket and records every JSON message with its arrival time. */
  function openWs(query) {
    const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws?${query}`);
    const messages = [];
    const waiters = [];
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      msg._at = Date.now();
      messages.push(msg);
      for (const w of [...waiters]) if (w.pred(messages)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(); }
    });
    const opened = new Promise((resolve, reject) => { ws.on('open', resolve); ws.on('error', reject); });
    const waitFor = (pred, ms = 5000) =>
      new Promise((resolve, reject) => {
        if (pred(messages)) return resolve();
        const w = { pred, resolve };
        waiters.push(w);
        setTimeout(() => { if (waiters.includes(w)) reject(new Error('timed out waiting for websocket messages')); }, ms);
      });
    return { ws, messages, opened, waitFor, balls: () => messages.filter((m) => m.type === 'ball') };
  }

  return { ...srv, config, base, api, signup, adminToken, openWs };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
