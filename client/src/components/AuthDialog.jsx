import { useEffect, useRef, useState } from 'react';
import { api, session } from '../api.js';

// Uses the native <dialog> element: focus is trapped, Escape closes it, and screen readers announce it for free.
export default function AuthDialog({ open, onClose, onAuthed }) {
  const ref = useRef(null);
  const [mode, setMode] = useState('login');
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = mode === 'signup' ? form : { email: form.email, password: form.password };
      const r = await api(`/api/auth/${mode}`, { method: 'POST', body });
      session.save(r.token, r.user);
      onAuthed(r.user);
      setForm({ name: '', email: '', password: '' });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog ref={ref} className="dialog" onClose={onClose} aria-labelledby="auth-h">
      <form onSubmit={submit} className="stack">
        <h2 id="auth-h">{mode === 'login' ? 'Log in to Krikbuzz' : 'Create your account'}</h2>
        {mode === 'signup' && (
          <label>Name<input value={form.name} onChange={set('name')} autoComplete="name" required maxLength={60} /></label>
        )}
        <label>Email<input type="email" value={form.email} onChange={set('email')} autoComplete="email" required /></label>
        <label>Password<input type="password" value={form.password} onChange={set('password')} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} required minLength={6} /></label>
        {error && <p className="notice error" role="alert">{error}</p>}
        <div className="row">
          <button className="btn" disabled={busy}>{busy ? 'Please wait' : mode === 'login' ? 'Log in' : 'Sign up'}</button>
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
        </div>
        <p className="hint">
          {mode === 'login' ? 'New here?' : 'Already have an account?'}{' '}
          <button type="button" className="link" onClick={() => { setMode(mode === 'login' ? 'signup' : 'login'); setError(null); }}>
            {mode === 'login' ? 'Create an account' : 'Log in'}
          </button>
        </p>
      </form>
    </dialog>
  );
}
