import { WebSocket } from 'ws';

/**
 * The WebSocket hub: keeps the set of connected fans per match and fans out every message.
 *
 * RECONNECT GUARANTEE (the part the walkthrough asks about):
 *   A client connects with ?since=<last seq it saw>. We
 *     1. register the client in the room FIRST, in "not ready" mode, so any ball broadcast from now on
 *        is buffered for it instead of being lost;
 *     2. replay every stored ball with seq > since, in order;
 *     3. flush the buffered live balls (skipping any already replayed, de-duplicated by seq);
 *     4. flip to "ready" with no await in between, so no ball can slip through the gap.
 *   Balls are persisted BEFORE they are broadcast, so the replay query can never miss one.
 */
export class Hub {
  constructor(store, log = console) {
    this.store = store;
    this.log = log;
    this.rooms = new Map(); // matchId -> Set<client>
    this.heartbeat = setInterval(() => this.#ping(), 25_000);
    this.heartbeat.unref();
  }

  count(matchId) {
    return this.rooms.get(matchId)?.size ?? 0;
  }

  total() {
    let n = 0;
    for (const room of this.rooms.values()) n += room.size;
    return n;
  }

  /** Serialises once and sends the same string to every ready client (cheap fan-out). */
  broadcast(matchId, msg) {
    const room = this.rooms.get(matchId);
    if (!room || room.size === 0) return;
    const data = JSON.stringify(msg);
    const isBall = msg.type === 'ball';
    for (const client of room) {
      if (client.ws.readyState !== WebSocket.OPEN) continue;
      if (client.ready) client.ws.send(data);
      else if (isBall) client.pending.push({ seq: msg.seq, data }); // buffered until replay finishes
    }
  }

  async attach(ws, matchId, since, lastSeq) {
    const client = { ws, ready: false, pending: [], alive: true };
    if (!this.rooms.has(matchId)) this.rooms.set(matchId, new Set());
    const room = this.rooms.get(matchId);
    room.add(client); // step 1: register before reading history

    const cleanup = () => {
      room.delete(client);
      if (room.size === 0) this.rooms.delete(matchId);
    };
    ws.on('close', cleanup);
    ws.on('error', cleanup);
    ws.on('pong', () => (client.alive = true));
    ws.on('message', () => {}); // clients never send data we act on; ignore (maxPayload is tiny)

    ws.send(JSON.stringify({ type: 'hello', matchId, lastSeq, serverTime: Date.now() }));

    if (since === null) {
      client.ready = true; // live only
      return;
    }
    try {
      let last = since;
      for (;;) {
        const batch = await this.store.ballsSince(matchId, last, 500); // step 2: replay in order
        if (batch.length === 0) break;
        for (const ball of batch) {
          ws.send(JSON.stringify({ type: 'ball', ...ball }));
          last = ball.seq;
        }
      }
      for (const p of client.pending) {
        if (p.seq > last) {
          ws.send(p.data); // step 3: buffered live balls
          last = p.seq;
        }
      }
      client.pending = [];
      client.ready = true; // step 4
    } catch (err) {
      this.log.error('[hub] replay failed', err);
      ws.close(1011, 'replay failed');
    }
  }

  /** Drops connections that stopped answering pings (phones that lost network without a clean close). */
  #ping() {
    for (const room of this.rooms.values()) {
      for (const client of room) {
        if (!client.alive) {
          client.ws.terminate();
          continue;
        }
        client.alive = false;
        try {
          client.ws.ping();
        } catch {
          /* socket already closing */
        }
      }
    }
  }

  close() {
    clearInterval(this.heartbeat);
    for (const room of this.rooms.values()) for (const c of room) c.ws.terminate();
    this.rooms.clear();
  }
}
