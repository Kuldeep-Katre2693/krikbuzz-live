import {
  predictionBuckets, type BallEvent, type MatchSummary, type Prediction, type PredictionBucket,
  type PredictionWindow, type SubmitPrediction,
} from '@krikbuzz/shared';
import { Check, Crosshair, LockKeyhole } from 'lucide-react';
import { memo, useRef, useState, type FormEvent } from 'react';
import { ApiError } from './api';
import { Loading, Notice, PanelHeading, SignInPrompt } from './ui';

type Target = { cycleId: string; innings: number; over: number };
const targetKey = (target: Target) => `${target.cycleId}/${target.innings}/${target.over}`;
const bucketLabel = (bucket: PredictionBucket) => bucket.replace('-', '–');

function PredictionForm({ target, title, cycle, pending, saved, canSubmit, token, onSignIn, lastBall, submit, onFeedback }: {
  target: Target; title: string; cycle?: number; pending: boolean; saved?: Prediction; canSubmit: boolean;
  token?: string; onSignIn?: () => void; lastBall?: BallEvent; submit: (input: SubmitPrediction) => Promise<Prediction>;
  onFeedback: (message: string) => void;
}) {
  const [bucket, setBucket] = useState<PredictionBucket>();
  const [accepted, setAccepted] = useState<Prediction>();
  const [busy, setBusy] = useState(false);
  const [rejected, setRejected] = useState(false);
  const submitting = useRef(false);
  const pick = saved ?? accepted;
  const started = lastBall?.cycleId === target.cycleId && (lastBall.innings > target.innings ||
    (lastBall.innings === target.innings && lastBall.over >= target.over));
  const locked = Boolean(started || rejected);
  const available = canSubmit && !locked && !pick;

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!navigator.onLine || !token || !available || !bucket || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    onFeedback('');
    try {
      setAccepted(await submit({ ...target, bucket }));
    } catch (failure) {
      if (failure instanceof ApiError && (failure.status === 409 || failure.status === 400)) {
        setRejected(true);
        onFeedback(/already/i.test(failure.message) ? 'You already have a prediction for this over.' : 'This window just locked. Choose an open over.');
      } else {
        onFeedback(failure instanceof ApiError && failure.status === 401 ? 'Your session expired. Sign in again.' : 'Could not save your prediction. Try again.');
      }
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return <form className="prediction-form" onSubmit={send}>
    <div className="prediction-window">
      <div><h3>{title}</h3><p>{cycle === undefined ? '' : `Cycle ${cycle} · `}Innings {target.innings} · Over {target.over}</p></div>
      <span className={`status-pill ${pick || (!locked && canSubmit) ? 'tone-positive' : ''}`}>
        {pick ? <><Check size={13} /> Pick saved</> : locked ? <><LockKeyhole size={13} /> Locked</> : canSubmit ? 'Open' : 'Syncing'}
      </span>
    </div>
    <fieldset disabled={busy || Boolean(pick) || !available}>
      <legend>Runs in the over</legend>
      <div className="buckets">{predictionBuckets.map(value => <label className={(pick?.bucket ?? bucket) === value ? 'bucket selected' : 'bucket'} key={value}>
        <input type="radio" name={targetKey(target)} value={value} checked={(pick?.bucket ?? bucket) === value}
          onChange={() => setBucket(value)} />
        <strong>{bucketLabel(value)}</strong><span>runs</span>
      </label>)}</div>
    </fieldset>
    {pick ? <p className="pick-result" role="status">{pick.status === 'SETTLED'
      ? `${pick.actualRuns} actual runs · +${pick.points} points`
      : pick.status === 'CANCELLED' ? 'Cancelled · Over did not start' : 'Prediction accepted · Awaiting settlement'}</p>
      : token && <button className="button button-primary full-width" disabled={!available || !bucket || busy || pending}>
        {busy ? 'Submitting…' : locked ? 'Over locked' : 'Submit prediction'}
      </button>}
    {!token && <SignInPrompt onSignIn={onSignIn} action="Sign in to place your pick." />}
  </form>;
}

export const PredictionsPanel = memo(function PredictionsPanel({
  snapshot, own, token, lastBall, match, live, windowError, privateError, retry, submit, onSignIn, compact,
}: {
  snapshot: PredictionWindow | null; own?: Prediction[]; token?: string; lastBall?: BallEvent; match?: MatchSummary;
  live: boolean; windowError: boolean; privateError: boolean; retry: () => void; submit: (input: SubmitPrediction) => Promise<Prediction>;
  onSignIn?: () => void; compact?: boolean;
}) {
  const id = compact ? 'quick-pick-title' : 'predictions-title';
  const [feedback, setFeedback] = useState('');
  const targets: { target: Target; title: string; cycle?: number }[] = [];
  if (snapshot?.target) targets.push({ target: { ...snapshot.target, cycleId: snapshot.cycleId },
    title: snapshot.target.over === 1 && snapshot.target.innings === 2 ? 'Chase opener' : 'Next eligible over',
    cycle: match?.cycle.id === snapshot.cycleId ? match.cycle.number : undefined });
  if (snapshot?.upcomingCycle) targets.push({ target: { ...snapshot.upcomingCycle.target, cycleId: snapshot.upcomingCycle.cycleId },
    title: 'Next cycle opener', cycle: match?.cycle.id === snapshot.cycleId ? match.cycle.number + 1 : undefined });
  const canSubmit = live && Boolean(match && snapshot && snapshot.asOfBallSeq <= match.latestSeq &&
    (snapshot.cycleId === match.cycle.id || snapshot.upcomingCycle?.cycleId === match.cycle.id));

  return <section className="panel" aria-labelledby={id}>
    <PanelHeading id={id} icon={<Crosshair size={20} />} title={compact ? 'Over predictions' : 'Predictions'}
      detail="Pick a runs range before the over starts." />
    <div className="panel-body">
      {windowError && <Notice error retry={retry}>Could not refresh the prediction window.</Notice>}
      {privateError && <Notice error retry={retry}>Could not load your picks. Sign in again if your session expired.</Notice>}
      {!snapshot && !windowError && <Loading label="Loading prediction window" />}
      {snapshot && targets.length === 0 && <Notice><LockKeyhole size={15} /> Picks are locked for this cycle. Check back for the next opening over.</Notice>}
      {targets.slice(0, compact ? 1 : undefined).map(item => <PredictionForm key={`${targetKey(item.target)}:${Boolean(token)}`}
        {...item} lastBall={lastBall} canSubmit={canSubmit} token={token} onSignIn={onSignIn}
        pending={Boolean(token && !own && !privateError)} saved={own?.find(pick => targetKey(pick) === targetKey(item.target))}
        submit={submit} onFeedback={setFeedback} />)}
      {feedback && token && <Notice error>{feedback}</Notice>}
      <p className="points-note"><strong>10 points</strong> for an exact pick <span>·</span> <strong>3 points</strong> for an adjacent range</p>
    </div>
    {!compact && token && <div className="panel-body pick-history">
      <h3>Your predictions</h3>
      {!own && !privateError && <Loading label="Loading your predictions" />}
      {own?.length === 0 && <p className="muted">Your submitted picks will appear here.</p>}
      {own && own.length > 0 && <ul className="prediction-history">{own.map(pick => (
        <li key={pick.id}>
          <span><strong>Innings {pick.innings} · Over {pick.over}</strong><small>{bucketLabel(pick.bucket)} runs picked · {new Date(pick.createdAt).toLocaleDateString()}</small></span>
          <span>{pick.status === 'PENDING' ? 'Pending settlement' : pick.status === 'CANCELLED' ? 'Cancelled' : `${pick.actualRuns} runs · +${pick.points} pts`}</span>
        </li>
      ))}</ul>}
    </div>}
  </section>;
});
