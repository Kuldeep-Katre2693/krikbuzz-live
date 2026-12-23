import type { Leaderboard as Standings } from '@krikbuzz/shared';
import { Trophy } from 'lucide-react';
import { memo, useState } from 'react';
import { Loading, Notice, PanelHeading } from './ui';

export const Leaderboard = memo(function Leaderboard({ board, userId, error, retry }: {
  board: Standings | null; userId?: string; error: boolean; retry: () => void;
}) {
  const [page, setPage] = useState(0);
  const rows = board?.leaderboard ?? [];
  const lastPage = Math.max(0, Math.ceil(rows.length / 25) - 1);
  const current = Math.min(lastPage, page);
  return <section className="panel" aria-labelledby="standings-title">
    <PanelHeading id="standings-title" icon={<Trophy size={20} />} title="Leaderboard" detail="Cumulative fan standings across demo cycles." />
    <div className="panel-body">
      {error && <Notice error retry={retry}>Could not refresh the leaderboard.</Notice>}
      {!board && !error && <Loading label="Loading standings" />}
      {board && !rows.length && <Notice>Standings appear after the first prediction settles.</Notice>}
      {rows.length > 0 && <>
        <table className="stats-table leaderboard-table">
          <caption className="sr-only">Fan prediction standings</caption>
          <thead><tr><th scope="col">Rank</th><th scope="col">Fan</th><th scope="col" className="wide-stat">Settled</th>
            <th scope="col" className="wide-stat">Exact</th><th scope="col">Points</th></tr></thead>
          <tbody>{rows.slice(current * 25, (current + 1) * 25).map(row => <tr key={row.userId} className={userId === row.userId ? 'own-standing' : ''}>
            <td><span className="rank">{row.rank}</span></td>
            <th scope="row">{row.name} {userId === row.userId && <small className="you-label">You</small>}
              <small className="narrow-stat">{row.settledPredictions} settled · {row.exactPredictions} exact</small></th>
            <td className="wide-stat">{row.settledPredictions}</td><td className="wide-stat">{row.exactPredictions}</td><td className="points">{row.totalPoints}</td>
          </tr>)}</tbody>
        </table>
        {lastPage > 0 && <div className="archive-controls">
          <button className="text-button" disabled={current === 0} onClick={() => setPage(current - 1)}>Previous</button>
          <span>Page {current + 1} of {lastPage + 1}</span>
          <button className="text-button" disabled={current === lastPage} onClick={() => setPage(current + 1)}>Next</button>
        </div>}
      </>}
    </div>
  </section>;
});
