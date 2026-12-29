import { useRef, useState } from 'react';
import { api } from '../api.js';

const SUGGESTIONS = ['Who is the top scorer?', 'What is the score?', 'How many sixes so far?', 'Who has taken the most wickets?', 'What was the last over?'];
const Recognition = typeof window !== 'undefined' ? window.SpeechRecognition || window.webkitSpeechRecognition : null;

export default function Ask({ matchId, user, onNeedLogin }) {
  const [question, setQuestion] = useState('');
  const [log, setLog] = useState([]); // [{ q, a, grounded } | { q, error }]
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const recRef = useRef(null);

  async function ask(q) {
    const value = q.trim();
    if (!value) return;
    if (!user) return onNeedLogin();
    setBusy(true);
    setQuestion('');
    try {
      const r = await api(`/api/matches/${matchId}/ask`, { method: 'POST', body: { question: value } });
      setLog((l) => [{ q: value, a: r.answer, grounded: r.grounded }, ...l]);
    } catch (err) {
      setLog((l) => [{ q: value, error: err.status === 429 ? 'You are asking too fast. Wait a few seconds and try again.' : err.message }, ...l]);
    } finally {
      setBusy(false);
    }
  }

  // Bonus: voice "Ask the match" using the browser's built-in speech recognition (no server cost)
  function toggleVoice() {
    if (listening) return recRef.current?.stop();
    const rec = new Recognition();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    rec.onresult = (e) => ask(e.results[0][0].transcript);
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);
    recRef.current = rec;
    setListening(true);
    rec.start();
  }

  return (
    <section className="panel" aria-labelledby="ask-h">
      <h2 id="ask-h">Ask the match</h2>
      <p className="hint">Answers come only from the recorded balls of this match. I will say so if the data cannot answer.</p>
      <form className="composer" onSubmit={(e) => { e.preventDefault(); ask(question); }}>
        <label htmlFor="ask-input" className="sr-only">Your question</label>
        <input id="ask-input" value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={300} placeholder="Who is the top scorer?" autoComplete="off" />
        {Recognition && (
          <button type="button" className={`btn btn-ghost${listening ? ' on' : ''}`} onClick={toggleVoice} aria-pressed={listening}>
            {listening ? 'Listening…' : 'Speak'}
          </button>
        )}
        <button className="btn" disabled={busy || !question.trim()}>{busy ? 'Checking' : 'Ask'}</button>
      </form>
      <div className="chips" role="group" aria-label="Example questions">
        {SUGGESTIONS.map((s) => (
          <button key={s} className="chip" disabled={busy} onClick={() => ask(s)}>{s}</button>
        ))}
      </div>
      {!user && <p className="hint"><button className="link" onClick={onNeedLogin}>Log in or sign up</button> to ask questions.</p>}
      <ul className="qa" aria-live="polite">
        {log.length === 0 && <li className="empty">Ask anything about the scores, wickets, boundaries or top performers.</li>}
        {log.map((item, i) => (
          <li key={i}>
            <p className="q">{item.q}</p>
            {item.error ? <p className="notice error" role="alert">{item.error}</p> : <p className={`a${item.grounded ? '' : ' a-refused'}`}>{item.a}</p>}
          </li>
        ))}
      </ul>
    </section>
  );
}
