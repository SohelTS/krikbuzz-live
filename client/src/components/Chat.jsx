import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';

export default function Chat({ matchId, messages, user, onNeedLogin }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const listRef = useRef(null);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight; // it keep the newest message in view
  }, [messages.length]);

  async function send(e) {
    e.preventDefault();
    const value = text.trim();
    if (!value) return;
    if (!user) return onNeedLogin();
    setBusy(true);
    setError(null);
    try {
      await api(`/api/matches/${matchId}/chat`, { method: 'POST', body: { text: value } });
      setText(''); // the message itself arrives through the WebSocket
    } catch (err) {
      if (err.status === 422) setError('Your message was blocked because it looks abusive. Keep it friendly and try again.');
      else if (err.status === 429) setError(`Slow down: you can send 5 messages every 10 seconds. Try again in ${Math.max(1, Math.ceil((err.data?.retryAfterMs ?? 3000) / 1000))}s.`);
      else setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel chat" aria-labelledby="chat-h">
      <h2 id="chat-h">Fan chat</h2>
      <ul className="chat-list" ref={listRef} aria-label="Chat messages" aria-live="polite">
        {messages.length === 0 && <li className="empty">No messages yet. Say hello to the other fans.</li>}
        {messages.map((m) => (
          <li key={m.id} className={m.userId === user?.id ? 'mine' : ''}>
            <span className="chat-name">{m.name}</span>
            <span className="chat-text">{m.text}</span>
          </li>
        ))}
      </ul>
      <form onSubmit={send} className="composer">
        <label htmlFor="chat-input" className="sr-only">Message</label>
        <input
          id="chat-input" value={text} onChange={(e) => setText(e.target.value)} maxLength={300}
          placeholder={user ? 'Say something about the match' : 'Log in to chat'} autoComplete="off"
        />
        <button className="btn" disabled={busy || !text.trim()}>{busy ? 'Sending' : 'Send'}</button>
      </form>
      {error && <p className="notice error" role="alert">{error}</p>}
      {!user && <p className="hint"><button className="link" onClick={onNeedLogin}>Log in or sign up</button> to join the chat.</p>}
    </section>
  );
}
