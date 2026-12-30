# Krikbuzz Live

A real-time cricket match centre with AI, built for **Full Stack Development**.

Fans open one screen and see every ball the moment it is bowled. If their network drops they catch up without missing a ball. They can predict each over, chat with other fans, and ask an AI about the match. The AI answers only from stored ball data.

- **Live link:** `https://krikbuzz-live-6sa6.onrender.com`
- **Live link:** [https://hirenova-lime.vercel.app](https://krikbuzz-live-6sa6.onrender.com)
- **Architecture and decisions:** see [ARCHITECTURE.md](./ARCHITECTURE.md)

## What it does

| Requirement | What you get | Where in the code |
|---|---|---|
| **1 Auth and roles** | Signup and login with bearer tokens. Roles `fan` and `admin` are checked on the server, and the role is read from the database on every request. Nobody can sign up as admin. | `server/middleware/auth.js`, `server/routes/auth.js` |
| **2 Live feed** | Every delivery is stored with an increasing `seq`. The scoreboard shows runs, wickets, overs (legal balls only) and run rate, and matches a recount of the balls. | `server/domain/engine.js`, `server/domain/scoring.js` |
| **3 Realtime** | A WebSocket hub pushes each ball to every connected fan. A reconnecting client sends its last `seq` and receives every missed ball in order before live ones. | `server/realtime/hub.js`, `client/src/useMatch.js` |
| **4 Predictions** | One pick per fan per over (0-5, 6-10, 11+). It locks when the over's first ball starts. Scoring: 10 exact, 3 neighbouring bucket. Live leaderboard. | `server/routes/predictions.js`, `server/domain/engine.js` |
| **5 Fan chat** | Realtime chat, limited to 5 messages per 10 seconds, with rule-based plus AI moderation. Abuse returns HTTP 422. | `server/routes/chat.js`, `server/ai/moderation.js` |
| **6 AI** | One commentary line for every ball, which never blocks the feed. "Ask the match" answers from stored data and refuses what the data cannot answer. | `server/ai/commentary.js`, `server/ai/ask.js` |
| **7 Product quality** | Mobile-first UI with loading, empty and error states, reconnect banner, keyboard-navigable tabs, labelled controls and screen-reader announcements for wickets, boundaries and overs. | `client/src` |
| **G2 Innings summary** | Three highlights when an innings ends. | `server/ai/summary.js` |
| **Bonus** | Installable PWA with an offline scorecard (last known score), and voice input for "Ask the match". | `client/public/sw.js`, `client/src/components/Ask.jsx` |

Not built: **G1** (WebSocket hub across 2 instances with Redis). The design for it is explained in ARCHITECTURE.md.

## Matches

- `demo`: plays by itself forever. A ball every 2.5 seconds, innings after innings (first innings, then a chase with a target, then a new match).
- `practice`: only moves when an admin calls `POST /api/matches/practice/simulate`. Useful for testing.

## Run it locally

Requirements: Node.js 20 or newer.

```bash
npm install
npm run build          # builds the React app into client/dist
npm start              # http://localhost:3000
```

Without `MONGODB_URI` it uses an in-memory store (data is lost on restart). To use MongoDB:

```bash
export MONGODB_URI="mongodb+srv://..."
npm start
```

For development with hot reload, run `npm run dev` in one terminal and `npm run client:dev` in another (Vite proxies `/api` and `/ws`).

## Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `MONGODB_URI` | none | MongoDB connection string. Required in production. |
| `JWT_SECRET` | random per boot | Signing key for login tokens. Set it in production. |
| `ADMIN_EMAIL` | `admin@krikbuzz.live` | Email of the admin account. |
| `ADMIN_PASSWORD` | none | Password of the admin account. The admin is created at startup only if this is set. |
| `LLM_PROVIDER` | `groq` | `groq`, `gemini` or `openrouter`. |
| `LLM_API_KEY` | none | Without it, every AI feature uses its deterministic fallback. |
| `LLM_MODEL`, `LLM_BASE_URL` | provider preset | Override the model or endpoint. |
| `BALL_INTERVAL_MS` | `2500` | Time between balls in autoplay. |
| `OVERS_PER_INNINGS` | `10` | Innings length. |
| `AUTOPLAY` | `true` | Set `false` to stop the demo match from playing by itself. |
| `RETAIN_BALLS` | `3000` | Older balls are pruned so a free database never fills up. |

## API contract

| Method and path | Notes |
|---|---|
| `GET /api/health` | `{ "status": "ok" }` |
| `POST /api/auth/signup` | `{email, password, name}` returns `{token, user}` (201). 409 if the email exists. |
| `POST /api/auth/login` | `{email, password}` returns `{token, user}`. 401 on bad credentials. |
| `GET /api/matches` | `{ matches: [...] }` |
| `GET /api/matches/:id/balls?since=<seq>` | `{ balls: [...] }`: every ball after `seq`, in order. |
| `WS /ws?matchId=<id>&since=<seq>` | Every ball is `{"type":"ball","seq":N,...}`. Replays missed balls first. Also sends `commentary`, `chat`, `over_complete`, `leaderboard`, `summary`, `innings_end`. |
| `POST /api/matches/:id/predictions` | `{innings, over, bucket}`. 201, 400 invalid, 409 already predicted or locked. |
| `GET /api/matches/:id/leaderboard` | `{ leaderboard: [...] }` |
| `POST /api/matches/:id/chat` | `{text}`. 201, 422 blocked by moderation, 429 rate limited. |
| `POST /api/matches/:id/ask` | `{question}` returns `{answer}` (plus `grounded`, `intent`). |
| `POST /api/matches/:id/simulate` | **Admin only.** `{count?: 1-120, autoplay?: boolean}`. 401 without a token, 403 for fans. |

Numbering: `over` is 1-based (over 1 is the first over). Ball labels use cricket notation, so label `2.3` means two overs done plus three balls.

## Demo admin account (for reviewers)

## Admin account

The admin role can call the admin-only endpoint `POST /api/matches/:id/simulate`, which bowls balls and pauses or resumes autoplay. Fans get 403. Signup always creates a fan, and the role is checked on the server for every request.

The admin account is created at startup from the `ADMIN_EMAIL` and `ADMIN_PASSWORD` environment variables. No password is stored in this repository, and without `ADMIN_PASSWORD` no admin exists. Credentials are shared privately on request.

## Tests

```bash
npm test
```

28 tests run against a real server on a random port: contract tests for every endpoint, roles, auth failures, 50 simultaneous WebSocket clients receiving every ball within 1 second, reconnect replay with no gaps or duplicates, prediction locking and scoring (including a simultaneous double-submit race), chat rate limiting and moderation, grounded answers and refusals, and unit tests for scoring, the simulator and the guards.

To run the same suite against a real MongoDB: `TEST_MONGO_URI=mongodb://127.0.0.1:27017 npm test`.

## Deploy (Render + MongoDB Atlas)

1. Create a free MongoDB Atlas cluster, create a database user, and under Network Access allow `0.0.0.0/0`. Copy the connection string.
2. Push this repo to GitHub, then create a Render **Web Service** from it (or use `render.yaml`).
   - Build command: `npm install && npm run build`
   - Start command: `npm start`
   - Environment: `MONGODB_URI`, `JWT_SECRET`, `ADMIN_PASSWORD`, `LLM_API_KEY` (optional), `NODE_ENV=production`
3. Open the Render URL and check `/api/health`.


## Project structure

```
server/
  index.js            entry point
  bootstrap.js        wires store, hub, engines, AI services, HTTP and WebSocket
  app.js              Express app, security headers, static client, error handler
  config.js           every setting, read from environment variables
  domain/             scoring (pure), simulator, roster, MatchEngine
  realtime/hub.js     WebSocket rooms, fan-out, ordered replay
  routes/             auth, matches, predictions, chat (and ask)
  middleware/         auth (scrypt, JWT, roles), rate limiter
  store/              memory.js, mongo.js (same interface)
  ai/                 llm client, commentary, moderation, ask, summary, grounding guard
client/               React + Vite app (PWA)
test/                 contract, realtime, feature and unit tests
```

## Known limits

- The match is simulated, not a real feed.
- The WebSocket hub and rate limiters live in the memory of one server instance. ARCHITECTURE.md explains how to scale beyond that.
- On the free LLM tiers the AI is only used while someone is watching a match. Otherwise ball commentary uses template lines.
- After a server restart the demo match starts a fresh innings, and predictions for overs that were lost are voided.
