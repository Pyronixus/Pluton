import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import Icon from './Icon';

export default function Login({ onAuthed }: { onAuthed: () => void }) {
  const [needSetup, setNeedSetup] = useState(false);
  const [token, setToken] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.authStatus().then((s) => setNeedSetup(s.setupRequired)).catch(() => {});
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    if (needSetup && password.length < 8) {
      setErr('Password must be at least 8 characters');
      return;
    }
    if (needSetup && password !== confirm) {
      setErr('Passwords do not match');
      return;
    }
    setBusy(true);
    try {
      if (needSetup) {
        await api.setup(token.trim(), password);
      } else {
        await api.login(password);
      }
      onAuthed();
    } catch (e: any) {
      setErr(e.message ?? 'Failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-screen">
      <form className="login-card" onSubmit={submit}>
        <div className="logo">
          <Icon name="gem" size={40} />
        </div>
        <h1>Pluton</h1>
        <p>{needSetup ? 'Set a master password to secure your vault' : 'Enter your password to unlock'}</p>
        <div className="err">{err}</div>
        {needSetup && (
          <>
            <p className="muted" style={{ fontSize: 12 }}>
              Enter the setup token printed in the server log (or stored in the data folder as <code>setup-token</code>).
            </p>
            <input
              className="text-input"
              type="text"
              placeholder="Setup token"
              autoFocus
              autoComplete="off"
              spellCheck={false}
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
          </>
        )}
        <input
          className="text-input"
          type="password"
          placeholder={needSetup ? 'New password (min. 8 characters)' : 'Password'}
          autoFocus={!needSetup}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        {needSetup && (
          <input
            className="text-input"
            type="password"
            placeholder="Confirm password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
          />
        )}
        <button className="btn" type="submit" disabled={busy}>
          {needSetup ? 'Create & Unlock' : 'Unlock'}
        </button>
      </form>
    </div>
  );
}
