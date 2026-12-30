import http from 'node:http';
import { WebSocketServer } from 'ws';
import { createApp } from './app.js';
import { Hub } from './realtime/hub.js';
import { MatchEngine } from './domain/engine.js';
import { Llm } from './ai/llm.js';
import { CommentaryService } from './ai/commentary.js';
import { Moderator } from './ai/moderation.js';
import { AskService } from './ai/ask.js';
import { SummaryService } from './ai/summary.js';
import { hashPassword } from './middleware/auth.js';

/**
 * Wires everything together and starts listening.
 * Used by server/index.js in production and by the tests (with an in-memory store and a seeded random generator).
 */
export async function startServer(config, { store, rng, log = console, listen = true } = {}) {
  const hub = new Hub(store, log);
  const llm = new Llm(config.llm, log);
  const engines = new Map();

  const ai = {
    llm,
    commentary: new CommentaryService({ llm, store, hub, log }),
    moderator: new Moderator({ llm, log }),
    summary: new SummaryService({ store, hub, llm, log }),
  };
  ai.ask = new AskService({ store, engines, llm, log });

  // Two matches: "demo" plays by itself forever, "practice" only moves when an admin calls /simulate.
  const matches = [
    { id: 'demo', name: 'RCB vs SRH (always live)', autoplay: config.autoplay },
    { id: 'practice', name: 'Practice match (admin controlled)', autoplay: false },
  ];
  for (const match of matches) {
    await store.upsertMatch(match);
    const engine = new MatchEngine({
      match, store, hub, config, rng, log,
      hooks: {
        onBall: (ball) => ai.commentary.enqueue(ball),
        onInningsEnd: (id, innings) => ai.summary.generate(id, innings),
      },
    });
    await engine.init();
    engines.set(match.id, engine);
  }

  // // Seed the admin account (so evaluators can test the admin-only endpoint)
  // if (!(await store.findUserByEmail(config.adminEmail))) {
  //   await store.createUser({ email: config.adminEmail, name: 'Admin', passwordHash: await hashPassword(config.adminPassword), role: 'admin' });
  // }

    // Seed the admin account from ADMIN_EMAIL / ADMIN_PASSWORD. Without a password no admin exists (fans only).
  if (!config.adminPassword) {
    log.warn?.('[admin] ADMIN_PASSWORD is not set - no admin account will be created');
  } else if (!(await store.findUserByEmail(config.adminEmail))) {
    await store.createUser({ email: config.adminEmail, name: 'Admin', passwordHash: await hashPassword(config.adminPassword), role: 'admin' });
  }

  const app = createApp({ config, store, hub, engines, ai });
  const server = http.createServer(app);

  // WebSocket endpoint: /ws?matchId=<id>&since=<seq>
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024, perMessageDeflate: false });
  server.on('upgrade', (req, socket, head) => {
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      return socket.destroy();
    }
    if (url.pathname !== '/ws') return socket.destroy();
    const matchId = url.searchParams.get('matchId') || 'demo';
    const sinceParam = url.searchParams.get('since');
    const since = sinceParam === null || sinceParam === '' ? null : Number(sinceParam);
    const engine = engines.get(matchId);
    if (!engine || (since !== null && (!Number.isInteger(since) || since < 0))) {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      return socket.destroy();
    }
    wss.handleUpgrade(req, socket, head, (ws) => hub.attach(ws, matchId, since, engine.seq));
  });

  for (const engine of engines.values()) engine.start();

  if (listen) await new Promise((resolve) => server.listen(config.port, resolve));
  const port = listen ? server.address().port : null;

  const close = async () => {
    for (const engine of engines.values()) engine.stop();
    hub.close();
    wss.close();
    await new Promise((resolve) => server.close(resolve));
    server.closeAllConnections?.();
    await store.close();
  };

  return { app, server, hub, engines, ai, store, port, close };
}
