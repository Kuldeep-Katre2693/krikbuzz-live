import { predictionBuckets, type AuthResponse, type PredictionBucket } from '@krikbuzz/shared';
import { useState, type FormEvent } from 'react';
import { ApiError } from './api';
import { loginFan } from './predictionApi';
import { usePredictions } from './usePredictions';

type Feed = Parameters<typeof usePredictions>[2];

export function PredictionsPanel({ matchId, feed, session, setSession }: {
  matchId: string;
  feed: Feed;
  session?: AuthResponse;
  setSession: (session?: AuthResponse) => void;
}) {
  const token = session?.user.role === 'fan' ? session.token : undefined;
  const { board, window, own, publicError, privateError, refresh, submit } = usePredictions(matchId, token, feed);
  const [bucket, setBucket] = useState<PredictionBucket>('0-5');
  const [signingIn, setSigningIn] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [lastSubmittedId, setLastSubmittedId] = useState('');
  const [preferUpcoming, setPreferUpcoming] = useState(false);
  const current = window?.target ? { cycleId: window.cycleId, target: window.target } : null;
  const upcoming = window?.upcomingCycle ?? null;
  const selection = preferUpcoming ? upcoming ?? current : current ?? upcoming;
  const target = selection?.target;
  const targetId = selection ? `${selection.cycleId}/${selection.target.innings}/${selection.target.over}` : '';
  const predicted = target && (
    lastSubmittedId === targetId || own?.some(row => (
      row.cycleId === selection.cycleId && row.innings === target.innings && row.over === target.over
    ))
  );

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setSigningIn(true);
    setError('');
    try {
      setSession(await loginFan({ email: String(form.get('email')), password: String(form.get('password')) }));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Unable to sign in.');
    } finally {
      setSigningIn(false);
    }
  }

  async function predict(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selection || !token || !own || predicted || submitting) return;
    setSubmitting(true);
    setError('');
    setMessage('');
    try {
      const { target, cycleId } = selection;
      await submit({ ...target, bucket, cycleId });
      setLastSubmittedId(targetId);
      setMessage(selection === upcoming ? 'Prediction saved for the next cycle’s opening over.'
        : `Prediction saved for innings ${target.innings}, over ${target.over}.`);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Unable to submit prediction.');
      if (failure instanceof ApiError && failure.status === 401) setSession(undefined);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <section aria-labelledby="predictions-heading">
        <h2 id="predictions-heading">Predictions</h2>
        {publicError && <p>{publicError} <button onClick={refresh}>Retry</button></p>}
        {current && upcoming ? (
          <label>Over to predict{' '}
            <select value={preferUpcoming ? 'upcoming' : 'current'} disabled={submitting}
              onChange={event => setPreferUpcoming(event.target.value === 'upcoming')}>
              <option value="current">Current cycle · innings {current.target.innings}, over {current.target.over}</option>
              <option value="upcoming">Next cycle · opening over</option>
            </select>
          </label>
        ) : (
          <p>{upcoming ? 'The next cycle’s opening over is open for predictions.'
            : current ? `Innings ${current.target.innings}, over ${current.target.over} is open for predictions.`
              : window ? 'Predictions are locked until the next window opens.'
                : publicError ? 'Prediction window unavailable.' : 'Loading prediction window…'}</p>
        )}
        {session ? (
          <p>{session.user.name}{token ? '' : ' (predictions require a fan account)'}{' '}
            <button onClick={() => {
              setSession(undefined);
              setLastSubmittedId('');
              setMessage('');
              setError('');
            }}>Sign out</button>
          </p>
        ) : (
          <form onSubmit={signIn}>
            <label>Email <input name="email" type="email" autoComplete="email" required /></label>
            <label>Password <input name="password" type="password" autoComplete="current-password" required /></label>
            <button disabled={signingIn}>{signingIn ? 'Signing in…' : 'Sign in to predict'}</button>
          </form>
        )}
        {token && privateError && <p role="alert">{privateError} <button onClick={refresh}>Retry</button></p>}
        {token && !own && !privateError && <p>Loading your predictions…</p>}
        {token && target && (predicted ? <p>Prediction submitted.</p> : (
          <form onSubmit={predict}>
            <fieldset disabled={submitting || !own || Boolean(privateError)}>
              <legend>Runs in the over</legend>
              {predictionBuckets.map(choice => (
                <label key={choice}>
                  <input type="radio" name="bucket" value={choice} checked={bucket === choice}
                    onChange={() => setBucket(choice)} /> {choice}
                </label>
              ))}
              <button>{submitting ? 'Submitting…' : 'Submit prediction'}</button>
            </fieldset>
          </form>
        ))}
        {error && <p role="alert">{error}</p>}
        {message && <p aria-live="polite">{message}</p>}
        {own && own.length > 0 && (
          <ul aria-label="Recent predictions">
            {own.slice(0, 5).map(row => (
              <li key={row.id}>
                Innings {row.innings}, over {row.over} · {row.bucket} ·{' '}
                {row.status === 'SETTLED' ? `${row.actualRuns} runs, ${row.points} points` : row.status.toLowerCase()}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-labelledby="leaderboard-heading">
        <h2 id="leaderboard-heading">Leaderboard</h2>
        {!board ? <p>{publicError ? 'Leaderboard unavailable.' : 'Loading leaderboard…'}</p>
          : board.leaderboard.length === 0 ? <p>No settled predictions yet.</p> : (
            <table>
              <thead><tr><th>Rank</th><th>Fan</th><th>Points</th><th>Settled</th><th>Exact</th></tr></thead>
              <tbody>{board.leaderboard.map(row => (
                <tr key={row.userId}>
                  <td>{row.rank}</td><th scope="row">{row.name}</th><td>{row.totalPoints}</td>
                  <td>{row.settledPredictions}</td><td>{row.exactPredictions}</td>
                </tr>
              ))}</tbody>
            </table>
          )}
      </section>
    </>
  );
}
