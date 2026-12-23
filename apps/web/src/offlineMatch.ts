import { offlineMatchSchema, type BallEvent, type MatchSummary, type Scorecard } from '@krikbuzz/shared';

const key = 'krikbuzz.public-match.v1';
const maxLength = 160_000;
type Snapshot = ReturnType<typeof offlineMatchSchema.parse>;

export function restoreMatch(): Snapshot | undefined {
  try {
    const record = localStorage.getItem(key);
    if (record && record.length <= maxLength) return offlineMatchSchema.safeParse(JSON.parse(record)).data;
  } catch { /* Storage is optional. */ }
}

function writeMatch(value: unknown) {
  try {
    const record = offlineMatchSchema.parse(value);
    const json = JSON.stringify(record);
    if (json.length <= maxLength) localStorage.setItem(key, json);
  } catch { /* A failed write leaves the previous valid snapshot in place. */ }
}

export function saveMatch(match: MatchSummary, balls: BallEvent[], updatedAt: string) {
  const previous = restoreMatch();
  if (previous && previous.match.latestSeq > match.latestSeq) return;
  writeMatch({ version: 1, match, balls, updatedAt, scorecard: previous?.scorecard });
}

export function saveScorecard(scorecard: Scorecard) {
  const snapshot = restoreMatch();
  if (snapshot && (snapshot.scorecard?.asOfBallSeq ?? -1) <= scorecard.asOfBallSeq) writeMatch({ ...snapshot, scorecard });
}
