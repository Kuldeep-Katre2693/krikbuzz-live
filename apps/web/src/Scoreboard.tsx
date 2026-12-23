import { ballsPerOver, type BallEvent, type MatchSummary } from '@krikbuzz/shared';
import { Activity, CircleDot, Radio, Trophy } from 'lucide-react';
import { memo } from 'react';
import { deliveryOutcome, inningsBallLimit, inningsComplete } from './matchState';
import type { ConnectionState } from './useBallFeed';
import { Loading, Notice } from './ui';

export function DeliveryBadge({ ball }: { ball: BallEvent }) {
  const outcome = deliveryOutcome(ball);
  return <span className={`delivery-badge delivery-${outcome.tone}`} title={outcome.description}>
    <span aria-hidden="true">{outcome.label}</span><span className="sr-only">{outcome.description}</span>
  </span>;
}

function result(match: MatchSummary) {
  const { score, teams, target } = match;
  if (match.status !== 'completed' || target === null) return undefined;
  if (score.runs >= target) {
    const wickets = 10 - score.wickets;
    return `${teams.away.name} won by ${wickets} ${wickets === 1 ? 'wicket' : 'wickets'}`;
  }
  const margin = target - 1 - score.runs;
  return margin ? `${teams.home.name} won by ${margin} ${margin === 1 ? 'run' : 'runs'}` : 'Match tied';
}

export const Scoreboard = memo(function Scoreboard({ match, balls, state, retry }: {
  match?: MatchSummary; balls: BallEvent[]; state: ConnectionState; retry: () => void;
}) {
  const complete = match && inningsComplete(match);
  const final = match && result(match);
  const ballsLeft = match && (complete ? 0 : Math.max(0, inningsBallLimit - match.score.legalBalls));
  const runsNeeded = match?.target == null ? undefined : Math.max(0, match.target - match.score.runs);
  const recent = match ? balls.filter(ball => ball.cycleId === match.cycle.id && ball.innings === match.innings).slice(-8) : [];

  return <section className="scorecard-hero" aria-labelledby="match-heading">
    <header className="match-heading">
      <div><p className="match-context"><CircleDot size={15} aria-hidden="true" /> T20 <span aria-hidden="true">/</span> Simulated demo</p>
        <h1 id="match-heading">Match centre</h1></div>
      {match && <span className="cycle-label">Cycle {match.cycle.number}</span>}
    </header>
    {!match && (state === 'Offline' ? <Notice error retry={retry}>Could not load the demo match.</Notice> : <Loading label="Loading scoreboard" />)}
    {match && <>
      <div className="score-layout">
        <div className="teams" data-seq={match.latestSeq}>
          {[match.teams.home, match.teams.away].map((team, index) => {
            const active = team.id === match.battingTeamId;
            const score = active ? match.score : index === 0 ? match.firstInningsScore : undefined;
            const initials = team.name.split(' ').map(word => word[0]).slice(0, 3).join('');
            return <div key={team.id} className={`team-row${active ? ' team-active' : ''}`}>
              <span className={`team-badge team-${index}`} aria-hidden="true">{initials}</span>
              <div className="team-name"><strong>{team.name}</strong><span>{active ? (complete ? 'Innings complete' : 'Batting') :
                score ? 'Innings complete' : 'Yet to bat'}</span></div>
              {score && <div className="team-score"><strong>{score.runs}<span>/{score.wickets}</span></strong><small>{score.overs} ov</small></div>}
            </div>;
          })}
        </div>
        <div className={`match-stats${complete ? ' match-transition' : ''}`}>
          <div className="stats-heading"><Activity size={16} aria-hidden="true" /><strong>Innings {match.innings} of 2</strong></div>
          <dl className="metrics">
            <div><dt>Run rate</dt><dd>{match.score.runRate.toFixed(2)}</dd></div>
            <div><dt>Legal balls left</dt><dd>{ballsLeft}</dd></div>
            {match.target !== null && <div><dt>Target</dt><dd>{match.target}</dd></div>}
            {runsNeeded !== undefined && !complete && <div><dt>Runs needed</dt><dd>{runsNeeded}</dd></div>}
            {runsNeeded !== undefined && !!ballsLeft && <div><dt>Required rate</dt><dd>{(runsNeeded * ballsPerOver / ballsLeft).toFixed(2)}</dd></div>}
          </dl>
          {final && <p className="transition"><Trophy size={16} aria-hidden="true" />{final}</p>}
          {complete && <p className="muted">{final ? 'Next demo cycle starts with the next delivery.' : 'Innings break · Chase starts with the next delivery.'}</p>}
        </div>
      </div>
      <div className="recent-strip">
        <span className="recent-label"><Radio size={16} aria-hidden="true" /> Recent balls</span>
        {recent.length ? <ol aria-label="Recent balls, oldest to newest">
          {recent.map(ball => <li key={ball.seq}><DeliveryBadge ball={ball} /></li>)}
        </ol> : <span className="muted">Waiting for the first delivery</span>}
        {state !== 'Live' && <span className="stale-label">Last known score</span>}
      </div>
      {state !== 'Live' && <p className="stale-label compact-stale">Last known score</p>}
    </>}
  </section>;
});
