import { useEffect, useRef, useState } from 'react';
import { api, session, lastKnown } from './api.js';
import { useMatch } from './useMatch.js';
import Scoreboard from './components/Scoreboard.jsx';
import BallFeed from './components/BallFeed.jsx';
import Predict from './components/Predict.jsx';
import Chat from './components/Chat.jsx';
import Ask from './components/Ask.jsx';
import AuthDialog from './components/AuthDialog.jsx';
import AdminPanel from './components/AdminPanel.jsx';

const TABS = [
  { id: 'live', label: 'Live' },
  { id: 'predict', label: 'Predict' },
  { id: 'chat', label: 'Chat' },
  { id: 'ask', label: 'Ask' },
];

function OfflineCard({ error }) {
  const saved = lastKnown.load();
  return (
    <section className="board board-off" aria-label="Offline scorecard">
      <p className="team">{error ? 'Cannot reach the match' : 'Loading the match…'}</p>
      {saved ? (
        <>
          <p className="score"><span className="runs">{saved.score.runs}</span><span className="slash">/</span><span className="wkts">{saved.score.wickets}</span></p>
          <p className="meta"><span>{saved.battingTeam}</span><span>{saved.score.overs} overs</span></p>
          <p className="chase">Last known score, saved {new Date(saved.at).toLocaleTimeString()}. Reconnecting automatically.</p>
        </>
      ) : (
        <p className="chase">{error ? 'Check your connection. We keep retrying.' : 'One moment.'}</p>
      )}
    </section>
  );
}

export default function App() {
  const [user, setUser] = useState(() => session.user);
  const [authOpen, setAuthOpen] = useState(false);
  const [matches, setMatches] = useState([]);
  const [matchId, setMatchId] = useState('demo');
  const [tab, setTab] = useState('live');
  const state = useMatch(matchId);
  const tabRefs = useRef({});

  useEffect(() => {
    api('/api/matches').then((r) => setMatches(r.matches)).catch(() => {});
  }, []);

  // If token expires the API client clears it; reflect that in the UI
  useEffect(() => {
    if (user && !session.token) setUser(null);
  }, [state.error, user]);

  function logout() {
    session.clear();
    setUser(null);
  }

  function onTabKey(e) {
    const i = TABS.findIndex((t) => t.id === tab);
    let next = null;
    if (e.key === 'ArrowRight') next = TABS[(i + 1) % TABS.length];
    if (e.key === 'ArrowLeft') next = TABS[(i - 1 + TABS.length) % TABS.length];
    if (e.key === 'Home') next = TABS[0];
    if (e.key === 'End') next = TABS[TABS.length - 1];
    if (next) {
      e.preventDefault();
      setTab(next.id);
      tabRefs.current[next.id]?.focus();
    }
  }

  const { match, balls, status } = state;
  const needLogin = () => setAuthOpen(true);

  return (
    <div className="app">
      <a className="skip" href="#main">Skip to content</a>
      <header className="top">
        <h1 className="brand">Krikbuzz <span>Live</span></h1>
        <div className="top-right">
          {matches.length > 1 && (
            <>
              <label htmlFor="match-select" className="sr-only">Match</label>
              <select id="match-select" value={matchId} onChange={(e) => setMatchId(e.target.value)}>
                {matches.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
            </>
          )}
          {user ? (
            <button className="btn btn-ghost" onClick={logout} aria-label={`Log out ${user.name}`}>{user.name} · Log out</button>
          ) : (
            <button className="btn" onClick={needLogin}>Log in</button>
          )}
        </div>
      </header>

      {/* Screen-reader announcements only for wickets, boundaries and finished overs (not every ball) */}
      <p className="sr-only" role="status" aria-live="polite">{state.announce}</p>

      <main id="main">
        {match ? <Scoreboard match={match} balls={balls} status={status} inningsResult={state.inningsResult} /> : <OfflineCard error={status === 'error'} />}
        {status === 'reconnecting' && <p className="banner" role="status">Connection lost. Reconnecting… you will not miss any ball: missed balls are replayed in order.</p>}

        <div className="tabs" role="tablist" aria-label="Match sections" onKeyDown={onTabKey}>
          {TABS.map((t) => (
            <button
              key={t.id} id={`tab-${t.id}`} role="tab" ref={(el) => (tabRefs.current[t.id] = el)}
              aria-selected={tab === t.id} aria-controls={`panel-${t.id}`} tabIndex={tab === t.id ? 0 : -1}
              className={tab === t.id ? 'tab on' : 'tab'} onClick={() => setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div id={`panel-${tab}`} role="tabpanel" aria-labelledby={`tab-${tab}`} className="tabpanel">
          {tab === 'live' && (
            <div className="stack">
              {state.summary && state.summary.innings && (
                <section className="panel" aria-labelledby="sum-h">
                  <h2 id="sum-h">Innings {state.summary.innings} summary</h2>
                  <ul className="highlights">{state.summary.highlights.map((h, i) => <li key={i}>{h}</li>)}</ul>
                </section>
              )}
              {user?.role === 'admin' && <AdminPanel matchId={matchId} autoplay={match?.autoplay} />}
              <BallFeed balls={balls} status={status} />
            </div>
          )}
          {tab === 'predict' && match && (
            <Predict matchId={matchId} match={match} balls={balls} leaderboard={state.leaderboard} overResult={state.overResult} user={user} onNeedLogin={needLogin} />
          )}
          {tab === 'chat' && <Chat matchId={matchId} messages={state.chat} user={user} onNeedLogin={needLogin} />}
          {tab === 'ask' && <Ask matchId={matchId} user={user} onNeedLogin={needLogin} />}
          {!match && tab !== 'live' && tab !== 'chat' && tab !== 'ask' && <p className="empty">Waiting for the match to load.</p>}
        </div>
      </main>

      <AuthDialog open={authOpen} onClose={() => setAuthOpen(false)} onAuthed={(u) => { setUser(u); setAuthOpen(false); }} />
    </div>
  );
}
