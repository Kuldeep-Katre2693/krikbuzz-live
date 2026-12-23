import type { BallEvent, MatchAiSnapshot } from '@krikbuzz/shared';
import { History, List, Sparkles } from 'lucide-react';
import { memo, useState } from 'react';
import { readBalls } from './matchApi';
import { deliveryText } from './matchState';
import { DeliveryBadge } from './Scoreboard';
import { Loading, Notice, PanelHeading } from './ui';

const pageSize = 18;

export const DeliveryFeed = memo(function DeliveryFeed({ matchId, balls, commentary, loading, backgroundAvailable }: {
  matchId: string; balls: BallEvent[]; commentary: Map<number, MatchAiSnapshot['commentary'][number]>; loading: boolean; backgroundAvailable?: boolean;
}) {
  const [archive, setArchive] = useState<BallEvent[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const shown = archive ?? balls.slice(-pageSize);
  const oldest = shown[0]?.seq ?? 1;

  async function older() {
    if (oldest <= 1 || busy) return;
    setBusy(true);
    setError(false);
    try { setArchive(await readBalls(matchId, oldest, pageSize)); }
    catch { setError(true); }
    finally { setBusy(false); }
  }

  return <section className="panel delivery-feed" aria-labelledby="feed-title">
    <PanelHeading id="feed-title" icon={<List size={20} />} title="Ball-by-ball" detail={archive ? 'Earlier deliveries' : 'Latest deliveries first'}
      action={archive && <button className="text-button" onClick={() => { setArchive(undefined); setError(false); }}>Back to live</button>} />
    {loading && <div className="panel-body"><Loading label="Loading deliveries" /></div>}
    {!loading && !shown.length && <div className="panel-body"><Notice>Waiting for the first delivery.</Notice></div>}
    <ol className="timeline" aria-label="Delivery commentary">
      {[...shown].reverse().map((ball, index, newestFirst) => {
        const saved = commentary.get(ball.seq);
        const ai = saved?.result ?? ball.commentary;
        const unavailable = backgroundAvailable === false || saved?.state === 'unavailable' || ball.commentaryState === 'unavailable';
        const later = newestFirst[index - 1];
        const startsGroup = !later || later.cycleId !== ball.cycleId || later.innings !== ball.innings;
        return <li key={ball.seq} data-ball-seq={ball.seq}>
          {startsGroup && <div className="timeline-group">Innings {ball.innings} <span>·</span> {index === 0 && !archive ? 'Latest' : `Delivery #${ball.seq}`}</div>}
          <div className="timeline-line">
            <div className="timeline-position"><span title={ball.isLegal ? 'Legal delivery' : 'Extra at this delivery position'}>{ball.over - 1}.{ball.ballInOver}</span><DeliveryBadge ball={ball} /></div>
            <div className="timeline-copy">
              <p className="player-line">{ball.bowler.name} <span>to</span> {ball.batter.name}</p>
              <p>{deliveryText(ball)} <span className="inline-score">{ball.score.runs}/{ball.score.wickets}</span></p>
              {ai ? <p className="ai-line"><Sparkles size={14} aria-hidden="true" /><span><strong>AI commentary</strong> {ai.text}</span></p>
                : <p className="ai-status">{unavailable ? 'AI temporarily unavailable' : 'AI commentary pending'}</p>}
            </div>
          </div>
        </li>;
      })}
    </ol>
    {(oldest > 1 || error) && <div className="panel-body load-older">
      {error && <Notice error>Could not load earlier deliveries.</Notice>}
      <button className="button button-secondary" disabled={busy} onClick={older}><History size={16} /> {busy ? 'Loading…' : 'Earlier deliveries'}</button>
    </div>}
  </section>;
});
