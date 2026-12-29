import { useEffect, useReducer, useRef } from 'react';
import { api, lastKnown } from './api.js';

const MAX_BALLS = 80;

const initial = {
  status: 'loading', // loading | connecting | live | reconnecting | error
  error: null,
  match: null,
  balls: [],
  chat: [],
  leaderboard: [],
  overResult: null,
  inningsResult: null,
  summary: null,
  announce: '',
};

function describe(b) {
  if (b.wicket) return `Wicket! ${b.dismissed} is out, ${b.wicketType}. ${b.score.runs} for ${b.score.wickets}.`;
  if (b.batRuns === 6) return `Six! ${b.batter} hits ${b.bowler} out of the ground.`;
  if (b.batRuns === 4) return `Four runs to ${b.batter}.`;
  return '';
}

function reducer(state, action) {
  switch (action.type) {
    case 'reset':
      return { ...initial };
    case 'status':
      return { ...state, status: action.status };
    case 'error':
      return { ...state, status: 'error', error: action.error };
    case 'init':
      return {
        ...state, status: 'connecting', error: null, match: action.match, balls: action.balls,
        chat: action.chat, leaderboard: action.leaderboard,
      };
    case 'msg': {
      const m = action.msg;
      switch (m.type) {
        case 'ball': {
          if (state.balls.length && m.seq <= state.balls[state.balls.length - 1].seq) return state; // never show a ball twice
          const { type: _t, ...ball } = m;
          const balls = [...state.balls, ball].slice(-MAX_BALLS);
          const match = {
            ...state.match,
            innings: ball.innings, battingTeam: ball.battingTeam, bowlingTeam: ball.bowlingTeam,
            score: ball.score, target: ball.target, over: ball.over, lastSeq: ball.seq,
          };
          return {
            ...state, balls, match,
            inningsResult: ball.inningsEnd ? { innings: ball.innings, score: ball.score, result: ball.result } : state.inningsResult && state.inningsResult.innings === ball.innings ? state.inningsResult : null,
            announce: describe(ball) || state.announce,
          };
        }
        case 'commentary':
          return { ...state, balls: state.balls.map((b) => (b.seq === m.seq ? { ...b, commentary: m.text, commentarySource: m.source } : b)) };
        case 'chat':
          return state.chat.some((c) => c.id === m.message.id) ? state : { ...state, chat: [...state.chat, m.message].slice(-100) };
        case 'leaderboard':
          return { ...state, leaderboard: m.leaderboard };
        case 'over_complete':
          return { ...state, overResult: m, announce: `Over ${m.over} complete: ${m.runs} runs.` };
        case 'summary':
          return { ...state, summary: m };
        default:
          return state; // hello, innings_end, anything new: ignored safely
      }
    }
    default:
      return state;
  }
}

/**
 * Loads the match, then keeps a WebSocket open.
 * On every (re)connect the socket sends the last seq we saw, so the server replays exactly the balls we missed.
 * Balls are de-duplicated by seq, so a replay can never show anything twice.
 */
export function useMatch(matchId) {
  const [state, dispatch] = useReducer(reducer, initial);
  const lastSeq = useRef(0);
  const socket = useRef({ ws: null, timer: null, attempts: 0, closed: false });

  useEffect(() => {
    const s = socket.current;
    s.closed = false;
    s.attempts = 0;
    lastSeq.current = 0;
    dispatch({ type: 'reset' });

    const connect = () => {
      if (s.closed) return;
      dispatch({ type: 'status', status: s.attempts === 0 ? 'connecting' : 'reconnecting' });
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      const ws = new WebSocket(`${proto}://${location.host}/ws?matchId=${encodeURIComponent(matchId)}&since=${lastSeq.current}`);
      s.ws = ws;
      ws.onopen = () => {
        s.attempts = 0;
        dispatch({ type: 'status', status: 'live' });
      };
      ws.onmessage = (e) => {
        let msg;
        try { msg = JSON.parse(e.data); } catch { return; }
        if (msg.type === 'ball') {
          if (msg.seq <= lastSeq.current) return;
          lastSeq.current = msg.seq;
        }
        dispatch({ type: 'msg', msg });
      };
      ws.onclose = () => {
        if (s.closed || s.ws !== ws) return;
        s.attempts += 1;
        dispatch({ type: 'status', status: 'reconnecting' });
        const delay = Math.min(15_000, 500 * 2 ** Math.min(s.attempts, 5)) + Math.random() * 300; // exponential backoff + jitter
        s.timer = setTimeout(connect, delay);
      };
      ws.onerror = () => ws.close();
    };

    const boot = async () => {
      try {
        const [match, chat, lb] = await Promise.all([
          api(`/api/matches/${matchId}`),
          api(`/api/matches/${matchId}/chat`),
          api(`/api/matches/${matchId}/leaderboard`),
        ]);
        const since = Math.max(0, match.lastSeq - 40);
        const { balls } = await api(`/api/matches/${matchId}/balls?since=${since}`);
        if (s.closed) return;
        lastSeq.current = balls.length ? balls[balls.length - 1].seq : match.lastSeq;
        dispatch({ type: 'init', match, balls, chat: chat.messages, leaderboard: lb.leaderboard });
        connect();
      } catch (error) {
        if (s.closed) return;
        dispatch({ type: 'error', error });
        s.timer = setTimeout(boot, 3000);
      }
    };

    // Phones lose the socket silently when they sleep or switch networks: reconnect as soon as we can
    const wake = () => {
      if (s.closed || !s.ws || s.ws.readyState === WebSocket.OPEN || s.ws.readyState === WebSocket.CONNECTING) return;
      clearTimeout(s.timer);
      connect();
    };
    const onVisible = () => document.visibilityState === 'visible' && wake();
    window.addEventListener('online', wake);
    document.addEventListener('visibilitychange', onVisible);

    boot();
    return () => {
      s.closed = true;
      clearTimeout(s.timer);
      s.ws?.close();
      window.removeEventListener('online', wake);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [matchId]);

  // Remember the last score so the scorecard still opens when the phone is offline
  const m = state.match;
  useEffect(() => {
    if (m?.score) lastKnown.save({ matchId, name: m.name, battingTeam: m.battingTeam, innings: m.innings, score: m.score, at: Date.now() });
  }, [matchId, m?.score?.runs, m?.score?.wickets, m?.score?.legalBalls]); // eslint-disable-line react-hooks/exhaustive-deps

  return state;
}
