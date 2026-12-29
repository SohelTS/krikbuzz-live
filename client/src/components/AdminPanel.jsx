import { useState } from 'react';
import { api } from '../api.js';

// Visible only to admins. The server enforces the role anyway: this panel is just the control surface.
export default function AdminPanel({ matchId, autoplay }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);

  async function run(body, label) {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api(`/api/matches/${matchId}/simulate`, { method: 'POST', body });
      setMsg({ kind: 'ok', text: `${label} done. Last ball: #${r.lastSeq}. Autoplay is ${r.autoplay ? 'on' : 'off'}.` });
    } catch (err) {
      setMsg({ kind: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel" aria-labelledby="admin-h">
      <h2 id="admin-h">Admin: simulate</h2>
      <div className="row wrap">
        <button className="btn" disabled={busy} onClick={() => run({ count: 1 }, 'Bowled 1 ball')}>Bowl 1 ball</button>
        <button className="btn" disabled={busy} onClick={() => run({ count: 6 }, 'Bowled 6 balls')}>Bowl 6 balls</button>
        <button className="btn btn-ghost" disabled={busy} onClick={() => run({ autoplay: !autoplay }, autoplay ? 'Autoplay off' : 'Autoplay on')}>
          {autoplay ? 'Pause autoplay' : 'Resume autoplay'}
        </button>
      </div>
      {msg && <p className={`notice ${msg.kind}`} role={msg.kind === 'error' ? 'alert' : 'status'}>{msg.text}</p>}
    </section>
  );
}
