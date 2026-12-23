import { authResponseSchema, loginSchema, signupSchema, type AuthResponse } from '@krikbuzz/shared';
import { Eye, EyeOff, UserRound, X } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, postJson } from './api';
import { Notice } from './ui';

export function AuthDialog({ mode, connected, onClose, onMode, onSession }: {
  mode: 'login' | 'signup'; onClose: () => void; onMode: (mode: 'login' | 'signup') => void;
  onSession: (session: AuthResponse) => void; connected: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const emailField = useRef<HTMLInputElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const request = useRef<AbortController | null>(null);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const signup = mode === 'signup';

  useEffect(() => {
    const element = dialog.current!;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    element.showModal();
    return () => { request.current?.abort(); element.close(); trigger?.focus(); };
  }, []);

  useEffect(() => {
    (signup ? nameField.current : emailField.current)?.focus();
  }, [signup]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!connected || !navigator.onLine || request.current) return;
    const details = signup ? signupSchema.safeParse({ name, email, password }) : loginSchema.safeParse({ email, password });
    if (!details.success) {
      const field = details.error.issues[0]?.path[0];
      setError(field === 'email' ? 'Enter a valid email address.' : field === 'name' ? 'Enter a display name.' :
        'Use at least 8 characters and at most 72 UTF-8 bytes for your password.');
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    try {
      const result = authResponseSchema.parse(await postJson(`/api/auth/${mode}`, details.data, undefined, controller.signal));
      if (!controller.signal.aborted) onSession(result);
    } catch (failure) {
      if (controller.signal.aborted) return;
      setError(failure instanceof ApiError && failure.status === 401 ? 'Email or password is incorrect.'
        : failure instanceof ApiError && failure.status === 409 ? 'That email already has an account. Sign in to continue.'
          : 'Could not complete your request. Please try again.');
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <dialog ref={dialog} className="auth-dialog" aria-labelledby="auth-title"
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <div className="dialog-heading">
      <span className="panel-icon" aria-hidden="true"><UserRound size={20} /></span>
      <button className="icon-button" aria-label="Close account dialog" onClick={onClose}><X size={20} /></button>
    </div>
    <h2 id="auth-title">{signup ? 'Create your fan account' : 'Sign in to Krikbuzz Live'}</h2>
    <p>Make predictions, join fan chat and ask about the match.</p>
    <form className="auth-form" onSubmit={submit}>
      {signup && <label>Display name<input ref={nameField} autoComplete="nickname" required maxLength={100} value={name} onChange={event => setName(event.target.value)} /></label>}
      <label>Email<input ref={emailField} type="email" autoComplete="email" required maxLength={254} value={email} onChange={event => setEmail(event.target.value)} /></label>
      <div>
        <label htmlFor="account-password">Password</label>
        <div className="password-field">
          <input id="account-password" type={visible ? 'text' : 'password'} autoComplete={signup ? 'new-password' : 'current-password'}
            required minLength={8} maxLength={72} value={password} onChange={event => setPassword(event.target.value)} />
          <button className="icon-button" type="button" aria-label={visible ? 'Hide password' : 'Show password'} onClick={() => setVisible(value => !value)}>
            {visible ? <EyeOff size={18} /> : <Eye size={18} />}
          </button>
        </div>
        {signup && <small>Use at least 8 characters.</small>}
      </div>
      {error && <Notice error>{error}</Notice>}
      {!connected && <Notice>Sign-in is available when the live connection returns.</Notice>}
      <button className="button button-primary" disabled={busy || !connected}>{busy ? 'Please wait…' : signup ? 'Create account' : 'Sign in'}</button>
    </form>
    <div className="auth-switch">{signup ? 'Already have an account?' : 'New to Krikbuzz Live?'}
      <button className="text-button" disabled={busy} onClick={() => { setError(''); setPassword(''); setVisible(false); onMode(signup ? 'login' : 'signup'); }}>
        {signup ? 'Sign in' : 'Create account'}
      </button>
    </div>
  </dialog>;
}
