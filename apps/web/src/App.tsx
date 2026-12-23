import { demoMatchId, type AuthResponse } from '@krikbuzz/shared';
import {
  Activity, ArrowUpRight, ClipboardList, Crosshair, LogOut, MessageCircle, Radio, Sparkles, Trophy, UserRound,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { AuthDialog } from './AuthDialog';
import { ChatPanel } from './ChatPanel';
import { DeliveryFeed } from './DeliveryFeed';
import { Leaderboard } from './Leaderboard';
import { AskPanel, Highlights, useMatchAi } from './MatchAiPanel';
import { inningsComplete } from './matchState';
import { PredictionsPanel } from './PredictionsPanel';
import { Scoreboard } from './Scoreboard';
import { Scorecard } from './Scorecard';
import { PanelHeading } from './ui';
import { useBallFeed } from './useBallFeed';
import { usePredictions } from './usePredictions';

const navigation = [
  { id: 'match', label: 'Match', icon: Activity },
  { id: 'scorecard', label: 'Scorecard', icon: ClipboardList },
  { id: 'predictions', label: 'Predict', icon: Crosshair },
  { id: 'leaderboard', label: 'Standings', icon: Trophy },
  { id: 'chat', label: 'Chat', icon: MessageCircle },
  { id: 'match-ai', label: 'Match AI', icon: Sparkles },
] as const;

function currentView() {
  return navigation.find(item => `#${item.id}` === location.hash)?.id ?? 'match';
}

export function App() {
  const [view, setView] = useState(currentView);
  const [session, setSession] = useState<AuthResponse>();
  const [auth, setAuth] = useState<'login' | 'signup'>();
  const signIn = useCallback(() => setAuth('login'), []);
  const onSignIn = session ? undefined : signIn;
  const token = session?.user.role === 'fan' ? session.token : undefined;
  const feed = useBallFeed();
  const { state, match, balls, connections, aiUpdates, chatMessages } = feed;
  const picks = usePredictions(demoMatchId, token, feed);
  const complete = match && inningsComplete(match);
  const lastCompleted = match ? Math.max(0, match.innings - (complete ? 0 : 1)) : 0;
  const ai = useMatchAi(demoMatchId, connections, aiUpdates, lastCompleted ? `${match?.cycle.id}/${lastCompleted}` : '');

  useEffect(() => {
    function update() { setView(currentView()); }
    window.addEventListener('hashchange', update);
    return () => window.removeEventListener('hashchange', update);
  }, []);

  function closeAuth() { setAuth(undefined); }

  return <>
    <a className="skip-link" href="#main-content" onClick={event => {
      event.preventDefault();
      document.getElementById('main-content')?.focus();
    }}>Skip to match content</a>
    <header className="app-header">
      <div className="shell header-inner">
        <a className="wordmark" href="#match" aria-label="Krikbuzz Live home">
          <span className="brand-mark" aria-hidden="true"><Activity size={23} strokeWidth={2.7} /></span>
          <span>Krikbuzz <strong>Live</strong></span>
        </a>
        <div className="header-actions">
          <span className={`connection ${state === 'Live' ? 'connection-live' : ''}`} role="status">
            <span className="connection-dot" aria-hidden="true" />{state}
          </span>
          {session ? <div className="account">
            <span className="account-name" title={session.user.name}><UserRound size={16} aria-hidden="true" />{session.user.name}</span>
            <button className="icon-button" aria-label="Sign out" title="Sign out" onClick={() => setSession(undefined)}><LogOut size={17} /></button>
          </div> : <button className="button button-secondary account-signin" onClick={signIn}>
            <UserRound size={16} aria-hidden="true" /> Sign in
          </button>}
        </div>
      </div>
    </header>

    <main className={`shell app-main${view === 'match' ? '' : ' section-view'}`} id="main-content" tabIndex={-1}>
      <Scoreboard match={match} balls={balls} state={state} retry={feed.retry} />
      <nav className="match-nav" aria-label="Match sections">
        {navigation.map(({ id, label, icon: Icon }) => <a key={id} href={`#${id}`} aria-current={view === id ? 'page' : undefined}>
          <Icon size={19} strokeWidth={1.9} aria-hidden="true" /><span>{label}</span>
        </a>)}
      </nav>

      <div className="match-grid">
        <div className="primary-column">
          <div hidden={view !== 'match'}>
            <DeliveryFeed matchId={demoMatchId} balls={balls} commentary={ai.commentary} backgroundAvailable={ai.backgroundAvailable}
              loading={!match && state !== 'Offline'} />
          </div>
          <div hidden={view !== 'scorecard'}><Scorecard matchId={demoMatchId} match={match} connections={connections} active={view === 'scorecard'} /></div>
          <div hidden={view !== 'predictions'}>
            <PredictionsPanel snapshot={picks.window} own={picks.own} token={token} lastBall={balls.at(-1)} match={match}
              live={state === 'Live'} windowError={picks.windowError} privateError={picks.privateError} retry={picks.retry}
              submit={picks.submit} onSignIn={onSignIn} />
          </div>
          <div hidden={view !== 'leaderboard'}><Leaderboard board={picks.board} userId={session?.user.id} error={picks.boardError} retry={picks.retry} /></div>
          <div hidden={view !== 'chat'}><ChatPanel matchId={demoMatchId} live={chatMessages} token={token} connections={connections}
            onSignIn={onSignIn} active={view === 'chat'} /></div>
          <div className="panel-stack" hidden={view !== 'match-ai'}>
            <AskPanel matchId={demoMatchId} token={token} onSignIn={onSignIn} chase={Boolean(match?.target && !complete)} />
            <Highlights matchId={demoMatchId} recent={ai.summaries} cycle={match?.cycle.number}
              pending={lastCompleted && match ? { cycleId: match.cycle.id, innings: lastCompleted } : undefined}
              loading={ai.loading} error={ai.error} retry={ai.retry} backgroundAvailable={ai.backgroundAvailable} />
          </div>
        </div>
        <aside className="secondary-column" aria-label="Around the match">
          {view === 'match' ? <PredictionsPanel compact snapshot={picks.window} own={picks.own} token={token}
            lastBall={balls.at(-1)} match={match} live={state === 'Live'} windowError={picks.windowError}
            privateError={picks.privateError} retry={picks.retry} submit={picks.submit} onSignIn={onSignIn} />
            : <section className="panel context-panel" aria-labelledby="context-title">
              <PanelHeading id="context-title" icon={<Radio size={19} />} title="Match activity" />
              <a className="jump-row" href="#match"><span className="jump-icon"><Activity size={18} /></span>
                <span><strong>Ball-by-ball</strong><small>Follow the latest deliveries</small></span><ArrowUpRight size={16} aria-hidden="true" /></a>
            </section>}
          <section className="panel shortcuts" aria-labelledby="fan-zone-title">
            <PanelHeading id="fan-zone-title" icon={<MessageCircle size={19} />} title="Fan zone" />
            {view !== 'leaderboard' && <a className="jump-row" href="#leaderboard"><span className="jump-icon"><Trophy size={18} /></span>
              <span><strong>Leaderboard</strong><small>See the fan standings</small></span><ArrowUpRight size={16} aria-hidden="true" /></a>}
            {view !== 'chat' && <a className="jump-row" href="#chat"><span className="jump-icon"><MessageCircle size={18} /></span>
              <span><strong>Fan chat</strong><small>Join the conversation</small></span><ArrowUpRight size={16} aria-hidden="true" /></a>}
            {view !== 'match-ai' && <a className="jump-row" href="#match-ai"><span className="jump-icon"><Sparkles size={18} /></span>
              <span><strong>Ask the Match</strong><small>Explore match facts and highlights</small></span><ArrowUpRight size={16} aria-hidden="true" /></a>}
          </section>
        </aside>
      </div>
    </main>
    <footer className="shell app-footer"><span>Krikbuzz Live</span><span>Fictional teams · Simulated deliveries</span></footer>
    {auth && <AuthDialog mode={auth} onClose={closeAuth} onMode={setAuth} onSession={value => { setSession(value); closeAuth(); }} />}
  </>;
}
