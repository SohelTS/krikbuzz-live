# Architecture

## Overview

One Node.js process serves everything: the REST API, the WebSocket hub, the ball simulator and the built React app. MongoDB stores users, balls, predictions and chat. An optional LLM (Groq, Gemini or OpenRouter) writes commentary, moderates chat and phrases answers.

```
                     +-------------------------------- Node process --------------------------------+
  Phone (React PWA)  |                                                                               |
  ------------------>|  Express  --> routes (auth, matches, predictions, chat, ask)                    |
   REST  /api/*      |                  |                       |                                     |
                     |                  v                       v                                     |
  ------------------>|  WebSocket Hub <-- MatchEngine (1 per match) ---> Store (Mongo | Memory)        |
   WS  /ws?since=N   |   rooms, replay      simulator + state              users, balls,              |
                     |        ^                 |   hooks (never block)    predictions, chat          |
                     |        |                 v                                                     |
                     |        +---------- AI services: commentary, moderation, ask, summary --> LLM   |
                     +--------------------------------------------------------------------------------+
```

## The life of one ball

1. The engine's timer fires. Ball production goes through a promise queue, so two balls are never made at once.
2. The engine locks the current over for predictions **before any `await`**, rolls a delivery, and builds the ball (next `seq`, runs, wicket, scoreboard snapshot).
3. The ball is **saved first**. The unique index on `(matchId, seq)` guarantees one ball per seq.
4. The in-memory state is advanced, then the ball is **broadcast** to every connected fan.
5. Side effects run fire-and-forget: commentary generation and, at the end of an innings, the summary. They can fail or be slow without affecting the feed.
6. If the over is complete, predictions for it are scored and the leaderboard is pushed.

Saving before broadcasting is what makes replay trustworthy: any ball a client has not seen is either already in the database or will reach it through the live path.

## Reconnect and replay (how a fan never misses a ball)

The client remembers the highest `seq` it has shown and connects with `/ws?matchId=demo&since=<seq>`. The hub then:

1. Registers the client in the room in "not ready" mode. From this moment, balls broadcast to the room are buffered for that client instead of sent.
2. Reads stored balls with `seq > since` in order and sends them.
3. Sends the buffered live balls, skipping any with `seq <= last sent` (duplicates are impossible).
4. Marks the client ready. Steps 3 and 4 have no `await` between them, so no ball can fall into the gap.

The client also de-duplicates by `seq`, reconnects with exponential backoff plus jitter, and reconnects at once when the phone comes back online or the tab becomes visible. `GET /api/matches/:id/balls?since=` offers the same catch-up over plain HTTP.

## Data model

| Collection | Key fields | Constraints |
|---|---|---|
| `users` | email, name, passwordHash (scrypt), role | unique `email` |
| `balls` | matchId, seq, innings, over, runs, batRuns, extra*, wicket*, score snapshot, commentary | unique `(matchId, seq)` |
| `predictions` | matchId, userId, innings, over, bucket, points, settled | unique `(matchId, userId, innings, over)` |
| `chat` | matchId, userId, name, text, ts | index `(matchId, ts)` |
| `matches` | id, name, autoplay | `_id` is the match id |

The business rules that must never break are enforced by **database unique indexes**, not only by API checks. Two simultaneous prediction requests from the same fan, for example, are decided by the index (one gets 201, the other 409), and a test covers it.

## Predictions

- A prediction targets `(innings, over, bucket)`. Over numbers are 1-based.
- The engine keeps a "lock" marker: the highest `(innings, over)` whose first delivery has started. A prediction is accepted only if its over is above the marker, so it is locked the instant the over's first ball begins. The server decides, never the client.
- When the 6th legal ball is bowled (or the innings ends mid-over), the engine sums the over's runs, maps them to a bucket, scores every prediction (10 exact, 3 neighbouring, 0 otherwise) and pushes the leaderboard.
- Wides and no-balls add runs but are not legal balls, so they never count towards the six.

## AI: how hallucinations are prevented

**Principle: the model never decides what is true. Our code computes facts from stored data. The model can only phrase them.**

| Feature | What the model sees | Guard |
|---|---|---|
| Ball commentary | A small JSON of that ball only (over label, bowler, batter, outcome, score) | Numbers in the output must appear in the facts. Claims such as "six", "four", "wicket", "wide" must match the ball. Otherwise a template line is used. |
| Ask the match | Facts our code computed from stored balls, plus a draft answer | **Intent rules** decide what is being asked, and plain queries over stored balls produce the numbers. The model may reword, but any number not in the facts makes us discard its text and use the draft. Unsupported questions (predictions, opinions, players not in the data) are refused. |
| Chat moderation | The chat message | Rules run first (instant, no AI needed). The AI is a second layer. If the AI is down, rules alone apply. |
| Innings summary | Facts computed from the innings | Same number guard, template fallback. |

The LLM client has a hard timeout and a circuit breaker (3 failures in a row pause it for 30 seconds), and it never throws. With no API key at all, every feature still works using the deterministic paths.

To respect free-tier daily quotas on an always-live match, AI commentary is only requested while at least one fan is connected to that match. Otherwise a template line is stored.

## Security

- Passwords: scrypt with a random salt, constant-time comparison.
- Tokens: signed JWT (HS256, 7 days). The token identifies the user only. The **role is loaded from the database on every request**.
- Signup ignores any `role` field. Admins are seeded by the server.
- Login errors do not reveal whether an email exists, and failed logins are throttled per IP and email.
- Admin-only `simulate` is protected by `authenticate` then `requireRole('admin')`.
- Input validation on every body, a 10 KB body limit, security headers with a content-security policy, a 1 KB maximum WebSocket message.
- Chat: 5 messages per 10 seconds per user (429 with `Retry-After`), then moderation (422). Blocked messages are never stored or broadcast.

## Testing

28 automated tests (`npm test`) start the real server on a random port. The whole suite also passes against a real MongoDB (`TEST_MONGO_URI`). They cover the contract, roles, 50 WebSocket clients receiving each ball within 1 second, replay without gaps or duplicates (including balls produced during the replay), prediction locking, scoring and the simultaneous-submit race, chat limits and moderation, grounded answers, refusals, and the guards against invented numbers.

Measured on one machine (clients and server on the same box, so indicative only): 1,000 connected clients each received every ball with p99 latency around 60 ms and about 130 MB of memory.

## What breaks first at 100,000 fans

In order of what I expect to hit first:

1. **One process doing all the fan-out.** Every ball means 100,000 `send` calls (the JSON is serialised once, but each socket still writes). At roughly 700 bytes per ball that is about 70 MB per ball, so around 28 MB/s of outbound traffic at one ball every 2.5 seconds. A single Node event loop, the file-descriptor limit and the network card will run out before the database does.
2. **The reconnect storm.** After a network blip or a deploy, every client reconnects at once and each triggers a replay read from MongoDB. That thundering herd hits the database long before steady-state traffic does.
3. **Per-connection memory.** Each socket costs buffers and bookkeeping, so one instance tops out in the tens of thousands.

The database write path is not the problem: there is one ball write every 2.5 seconds per match.

**How I would scale it (G1, not implemented here):**

- Run N stateless WebSocket instances behind a load balancer. Sticky sessions are not needed because replay is keyed by `seq`.
- Make **one instance the match producer** (a Redis lock for leader election). It publishes each ball to a Redis pub/sub channel, and every instance fans it out to its own sockets. The unique `(matchId, seq)` index is the safety net: a second writer would fail with a duplicate-key error instead of corrupting the sequence.
- Keep a small in-memory ring buffer of the last few hundred balls on every instance, so reconnects are served from memory and only very old requests touch MongoDB. Add jitter on the client (already done) and per-IP connection limits.
- Trim the ball payload for fans and compress it, serve the static app from a CDN, and move the rate limiters to Redis so they are shared.

## Trade-offs I made on purpose

- **One service for API, WebSocket and UI**: one URL, no CORS setup, one deploy. The cost is that they scale together.
- **Memory and Mongo stores behind one interface**: tests run fast without a database and the same suite can run against Mongo.
- **Fixed-rate simulator**: the next ball is scheduled from the previous due time, so database latency cannot make the feed drift slower than one ball per 3 seconds.
- **After a restart the demo starts a new innings** instead of resuming a half-played one. It is simpler and always consistent, and unfinished predictions are voided.
- **Retention of 3,000 balls** keeps a free database small on a match that never ends. Replay older than that is not possible.

## Known limitations

- Hub state and rate limiters are per instance (see scaling above).
- Chat history is stored but not paginated.
- Moderation rules cover common English and Hindi abuse written in Latin letters, not every language.
- The simulated match uses fictional teams and has simplified cricket rules (no free hits, no run-out batter selection).
