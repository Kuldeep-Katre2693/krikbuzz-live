import { ballsPerOver, formatOvers, type MatchSummary, type Scorecard as Card } from '@krikbuzz/shared';
import { ClipboardList, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { readScorecard } from './matchApi';
import { inningsComplete } from './matchState';
import { restoreMatch, saveScorecard } from './offlineMatch';
import { Loading, Notice, PanelHeading } from './ui';

export function Scorecard({ matchId, match, connections, active, live }: {
  matchId: string; match?: MatchSummary; connections: number; active: boolean; live: boolean;
}) {
  const [card, setCard] = useState<Card | undefined>(() => restoreMatch()?.scorecard);
  const [selected, setSelected] = useState<{ cycleId: string; innings: number }>();
  const [error, setError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const cycleId = match?.cycle.id;
  const innings = match?.innings;
  const finishedOver = match === undefined ? 0 : Math.floor(match.score.legalBalls / ballsPerOver);
  const complete = Boolean(match && inningsComplete(match));
  const retry = () => setRefresh(value => value + 1);

  useEffect(() => {
    if (!live || !cycleId) return;
    const controller = new AbortController();
    setBusy(true);
    void readScorecard(matchId, controller.signal).then(data => {
      if (!controller.signal.aborted) {
        setCard(previous => previous && previous.asOfBallSeq > data.asOfBallSeq ? previous : data);
        saveScorecard(data);
        setError(false);
      }
    }).catch(() => { if (!controller.signal.aborted) setError(true); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [matchId, cycleId, innings, finishedOver, complete, connections, active, refresh, live]);

  const current = card?.cycleId === cycleId || !live ? card : undefined;
  const selection = selected?.cycleId === cycleId ? selected?.innings : innings;
  const entry = current?.innings.find(item => item.number === selection) ?? current?.innings.at(-1);
  return <section className="panel" aria-labelledby="scorecard-title">
    <PanelHeading id="scorecard-title" icon={<ClipboardList size={20} />} title="Scorecard"
      detail={current ? `${live ? 'Through' : 'Saved through'} delivery #${current.asOfBallSeq}` : 'Batting and bowling by innings'}
      action={current && <button className="icon-button" aria-label="Refresh scorecard" onClick={retry} disabled={busy || !live}><RefreshCw size={17} /></button>} />
    <div className="panel-body">
      {live && error && <Notice error retry={retry}>Could not refresh the scorecard.</Notice>}
      {!current && (!live ? <Notice>No saved scorecard is available.</Notice> : !error && <Loading label="Loading scorecard" />)}
      {current && <div className="segmented" role="group" aria-label="Choose innings">
        {current.innings.map(item => <button key={item.number} aria-pressed={entry?.number === item.number}
          onClick={() => setSelected({ cycleId: current.cycleId, innings: item.number })}>Innings {item.number}</button>)}
      </div>}
      {entry && <>
        <h3 className="scorecard-innings">{entry.battingTeam.name} <span className="muted">{entry.completed ? 'Complete' : 'Batting'}</span></h3>
        {entry.batting.length === 0 ? <Notice>No player deliveries in this innings yet.</Notice> : <>
          <h4>Batting</h4>
          <table className="stats-table player-stats">
            <caption className="sr-only">Batting statistics</caption>
            <thead><tr><th scope="col">Batter</th><th scope="col"><abbr title="Runs">R</abbr></th><th scope="col"><abbr title="Balls faced">B</abbr></th>
              <th scope="col">4s</th><th scope="col">6s</th><th scope="col"><abbr title="Strike rate">SR</abbr></th></tr></thead>
            <tbody>{entry.batting.map(player => <tr key={player.id}><th scope="row">{player.name}<small>{player.out ? 'Bowled' : 'Not out'}</small></th>
              <td>{player.runs}</td><td>{player.faced}</td><td>{player.fours}</td><td>{player.sixes}</td>
              <td>{player.faced ? (player.runs * 100 / player.faced).toFixed(1) : '—'}</td></tr>)}</tbody>
          </table>
          <h4>Bowling</h4>
          <table className="stats-table player-stats">
            <caption className="sr-only">Bowling statistics</caption>
            <thead><tr><th scope="col">Bowler</th><th scope="col"><abbr title="Overs">O</abbr></th><th scope="col"><abbr title="Runs conceded">R</abbr></th>
              <th scope="col"><abbr title="Wickets">W</abbr></th><th scope="col"><abbr title="Economy rate">Econ</abbr></th></tr></thead>
            <tbody>{entry.bowling.map(player => <tr key={player.id}><th scope="row">{player.name}</th>
              <td>{formatOvers(player.legalBalls)}</td><td>{player.runs}</td><td>{player.wickets}</td>
              <td>{player.legalBalls ? (player.runs * ballsPerOver / player.legalBalls).toFixed(2) : '—'}</td></tr>)}</tbody>
          </table>
        </>}
      </>}
    </div>
  </section>;
}
