import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';

const BUCKETS = [
  { value: '0-5', label: '0 to 5 runs' },
  { value: '6-10', label: '6 to 10 runs' },
  { value: '11+', label: '11 or more' },
];

/** The first over a fan can still predict, worked out from the latest ball. */
export function nextOver(match, last) {
  if (!last) return { innings: match.innings, over: 1 };
  if (last.inningsEnd) return { innings: last.innings + 1, over: 1 };
  const over = last.over + 1;
  return over <= match.oversPerInnings ? { innings: last.innings, over } : { innings: last.innings + 1, over: 1 };
}

export function Leaderboard({ rows, me }) {
  if (!rows.length) return <p className="empty">No scores yet. Predict an over and your points appear when it finishes.</p>;
  return (
    <ol className="board-list" aria-label="Prediction leaderboard">
      {rows.map((r) => (
        <li key={r.userId} className={r.userId === me?.id ? 'me' : ''}>
          <span className="rank">{r.rank}</span>
          <span className="who">{r.name}{r.userId === me?.id ? ' (you)' : ''}</span>
          <span className="pts">{r.points} pts</span>
        </li>
      ))}
    </ol>
  );
}

export default function Predict({ matchId, match, balls, leaderboard, overResult, user, onNeedLogin }) {
  const last = balls[balls.length - 1];
  const target = nextOver(match, last);
  const [mine, setMine] = useState([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null); // { kind: 'ok' | 'error', text }

  const loadMine = useCallback(async () => {
    if (!user) return setMine([]);
    try {
      setMine((await api(`/api/matches/${matchId}/predictions/mine`)).predictions);
    } catch { /* leaderboard still works without it */ }
  }, [matchId, user]);

  useEffect(() => { loadMine(); }, [loadMine, overResult?.over, overResult?.innings]);

  const already = mine.find((p) => p.innings === target.innings && p.over === target.over);

  async function submit(bucket) {
    if (!user) return onNeedLogin();
    setBusy(true);
    setMsg(null);
    try {
      await api(`/api/matches/${matchId}/predictions`, { method: 'POST', body: { innings: target.innings, over: target.over, bucket } });
      setMsg({ kind: 'ok', text: `Locked in for over ${target.over}: ${bucket}.` });
      await loadMine();
    } catch (err) {
      setMsg({ kind: 'error', text: err.code === 'prediction_locked' ? 'That over just started, so predictions for it are closed. Try the next one.' : err.message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <section className="panel" aria-labelledby="pred-h">
        <h2 id="pred-h">Predict over {target.over}{target.innings !== match.innings ? ` of innings ${target.innings}` : ''}</h2>
        <p className="hint">How many runs will the over make? One pick per over. It locks when the first ball of that over is bowled. Exact bucket: 10 points. Neighbouring bucket: 3.</p>
        {already ? (
          <p className="notice ok" role="status">Your pick: <strong>{already.bucket}</strong>. Good luck!</p>
        ) : (
          <div className="buckets" role="group" aria-label={`Runs bucket for over ${target.over}`}>
            {BUCKETS.map((b) => (
              <button key={b.value} className="bucket" disabled={busy} onClick={() => submit(b.value)}>
                <span className="bucket-v">{b.value}</span>
                <span className="bucket-l">{b.label}</span>
              </button>
            ))}
          </div>
        )}
        {!user && <p className="hint">You need an account to predict. <button className="link" onClick={onNeedLogin}>Log in or sign up</button></p>}
        {msg && <p className={`notice ${msg.kind}`} role={msg.kind === 'error' ? 'alert' : 'status'}>{msg.text}</p>}
        {overResult && (
          <p className="hint">Last scored: over {overResult.over} made {overResult.runs} runs, bucket {overResult.bucket}.</p>
        )}
      </section>

      {user && (
        <section className="panel" aria-labelledby="mine-h">
          <h2 id="mine-h">Your picks</h2>
          {mine.length === 0 ? (
            <p className="empty">You have not predicted yet.</p>
          ) : (
            <ul className="picks">
              {mine.slice(0, 8).map((p) => (
                <li key={p.id}>
                  <span>Innings {p.innings}, over {p.over}</span>
                  <span>{p.bucket}</span>
                  <span className={p.settled ? (p.points > 0 ? 'pts-good' : 'pts-zero') : 'pts-wait'}>
                    {p.settled ? `${p.points} pts (was ${p.actualBucket ?? 'void'})` : 'waiting'}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <section className="panel" aria-labelledby="lb-h">
        <h2 id="lb-h">Leaderboard</h2>
        <Leaderboard rows={leaderboard} me={user} />
      </section>
    </div>
  );
}
