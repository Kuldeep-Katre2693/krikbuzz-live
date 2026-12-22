import {
  askAnswerSchema, matchAiSnapshotSchema, type BallEvent, type MatchAiEvent, type MatchAiSnapshot,
} from '@krikbuzz/shared';
import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, authorization, matchPath } from './api';

function deliveryText(ball: BallEvent) {
  const delivery = ball.isWicket ? `${ball.bowler.name} bowls ${ball.batter.name}`
    : ball.extraType === 'wide' ? `Wide from ${ball.bowler.name}`
      : ball.extraType === 'no_ball' ? `No-ball from ${ball.bowler.name}, ${ball.runsOffBat} off the bat`
        : `${ball.batter.name} scores ${ball.runsOffBat} off ${ball.bowler.name}`;
  return `${delivery}. Score ${ball.score.runs}/${ball.score.wickets} after ${ball.score.overs} overs.`;
}

const examples = [
  'Who is the top scorer?', 'What is the current run rate?', 'How many runs are needed?', 'Who has taken the most wickets?',
];

export function MatchAiPanel({ matchId, token, balls, updates, connections }: {
  matchId: string; token?: string; balls: BallEvent[]; updates: MatchAiEvent[]; connections: number;
}) {
  const [snapshot, setSnapshot] = useState<MatchAiSnapshot>();
  const [snapshotError, setSnapshotError] = useState(false);
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [error, setError] = useState('');
  const [asking, setAsking] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let inFlight = false;
    async function refresh() {
      if (inFlight || controller.signal.aborted) return;
      inFlight = true;
      try {
        const data = matchAiSnapshotSchema.parse(await api(`${matchPath(matchId)}/ai`, { signal: controller.signal }));
        if (!controller.signal.aborted) {
          setSnapshot(data);
          setSnapshotError(false);
        }
      } catch {
        if (!controller.signal.aborted) setSnapshotError(true);
      } finally {
        inFlight = false;
      }
    }
    void refresh();
    const timer = setInterval(() => { void refresh(); }, 10_000);
    return () => { clearInterval(timer); controller.abort(); };
  }, [matchId, connections]);

  const commentary = new Map(snapshot?.commentary.map(item => [item.ballSeq, item]));
  const summaries = new Map(snapshot?.summaries.map(item => [`${item.cycleId}/${item.innings}`, item]));
  for (const update of updates) {
    if (update.type === 'commentary') {
      commentary.set(update.ballSeq, { ballSeq: update.ballSeq, state: 'complete', result: update });
    } else {
      summaries.set(`${update.cycleId}/${update.innings}`, { ...update, state: 'complete', result: update });
    }
  }
  const recentSummaries = [...summaries.values()].sort((a, b) => b.cycleNumber - a.cycleNumber || b.innings - a.innings).slice(0, 10);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token || asking || !question.trim()) return;
    setAsking(true);
    setAnswer('');
    setError('');
    try {
      const result = askAnswerSchema.parse(await api(`${matchPath(matchId)}/ask`, {
        method: 'POST', headers: { ...authorization(token), 'Content-Type': 'application/json' },
        body: JSON.stringify({ question }),
      }));
      setAnswer(result.answer);
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 429) {
        setError(`Question limit reached. Try again in ${failure.retryAfterSeconds ?? 60} seconds.`);
      } else if (failure instanceof ApiError && failure.status === 401) {
        setError('Sign in again to ask a question.');
      } else {
        setError(failure instanceof ApiError ? failure.message : 'Unable to answer right now.');
      }
    } finally {
      setAsking(false);
    }
  }

  return (
    <>
      <section aria-labelledby="ball-commentary-heading">
        <h2 id="ball-commentary-heading">Recent deliveries</h2>
        {snapshotError && <p>Unable to refresh saved AI updates.</p>}
        {!balls.length && <p>Waiting for the first delivery.</p>}
        <ol aria-label="Recent deliveries">
          {[...balls].reverse().map(ball => {
            const saved = commentary.get(ball.seq);
            const result = saved?.result ?? ball.commentary;
            return (
              <li key={ball.seq}>
                <p>#{ball.seq} {deliveryText(ball)}</p>
                <p>{result ? `AI commentary — ${result.text}` : saved?.state === 'unavailable'
                  ? 'AI commentary unavailable.' : 'AI commentary pending.'}</p>
              </li>
            );
          })}
        </ol>
      </section>
      <section aria-labelledby="match-ask-heading">
        <h2 id="match-ask-heading">Ask the Match</h2>
        {token ? (
          <>
            <form onSubmit={submit}>
              <label htmlFor="match-question">Question</label>
              <input id="match-question" maxLength={300} value={question} onChange={event => setQuestion(event.target.value)} />
              <button disabled={asking || !question.trim()}>{asking ? 'Checking match data…' : 'Ask'}</button>
            </form>
            <ul>{examples.map(example => <li key={example}><button type="button" onClick={() => setQuestion(example)}>{example}</button></li>)}</ul>
          </>
        ) : <p>Sign in with a fan account to ask a question.</p>}
        {answer && <p aria-live="polite">{answer}</p>}
        {error && <p role="alert">{error}</p>}
      </section>
      <section aria-labelledby="innings-summary-heading">
        <h2 id="innings-summary-heading">Innings summaries</h2>
        {recentSummaries.length === 0 && <p>Summaries appear once an innings ends.</p>}
        {recentSummaries.map(item => (
          <article key={`${item.cycleId}/${item.innings}`}>
            <h3>Cycle {item.cycleNumber}, innings {item.innings}</h3>
            {item.result ? <ol>{item.result.highlights.map(line => <li key={line}>{line}</li>)}</ol>
              : <p>{item.state === 'unavailable' ? 'AI summary unavailable.' : 'AI summary pending.'}</p>}
          </article>
        ))}
      </section>
    </>
  );
}
