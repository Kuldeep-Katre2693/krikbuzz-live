import { oversPerInnings, type Scorecard, type ScorecardInnings } from '@krikbuzz/shared';
import type { Prisma, PrismaClient } from '../generated/prisma/client.ts';
import { HttpError } from '../lib/http-error.ts';
import { ballsPerOver, cricketScore } from './scoring.ts';

const player = { select: { id: true, name: true } } as const;
const statBall = {
  seq: true, inningsId: true, over: true, ballInOver: true, batter: player, bowler: player,
  runsOffBat: true, extras: true, isLegal: true, extraType: true, isWicket: true, dismissedPlayer: player,
} satisfies Prisma.BallSelect;
type StatBall = Prisma.BallGetPayload<{ select: typeof statBall }>;

export function battingAndBowling(balls: StatBall[]) {
  const batting = new Map<string, ScorecardInnings['batting'][number]>();
  const bowling = new Map<string, ScorecardInnings['bowling'][number]>();
  const dismissed = new Set<string>();
  for (const ball of balls) {
    const batter = batting.get(ball.batter.id) ?? {
      ...ball.batter, runs: 0, faced: 0, fours: 0, sixes: 0, out: false,
    };
    batter.runs += ball.runsOffBat;
    batter.faced += Number(ball.extraType !== 'wide');
    batter.fours += Number(ball.runsOffBat === 4);
    batter.sixes += Number(ball.runsOffBat === 6);
    batting.set(ball.batter.id, batter);
    const bowler = bowling.get(ball.bowler.id) ?? { ...ball.bowler, wickets: 0, runs: 0, legalBalls: 0 };
    bowler.runs += ball.runsOffBat + ball.extras;
    bowler.legalBalls += Number(ball.isLegal);
    // The current engine only supports bowled dismissals and bowler-conceded extras.
    if (ball.isWicket && ball.dismissedPlayer) {
      bowler.wickets++;
      dismissed.add(ball.dismissedPlayer.id);
    }
    bowling.set(ball.bowler.id, bowler);
  }
  for (const batter of batting.values()) batter.out = dismissed.has(batter.id);
  return {
    batting: [...batting.values()],
    bowling: [...bowling.values()],
  };
}

export type StatIntent = {
  kind: 'top_scorer' | 'score' | 'wickets' | 'overs' | 'run_rate' | 'target' | 'runs_required'
    | 'balls_remaining' | 'required_run_rate' | 'leading_bowler' | 'batting' | 'recent_boundaries'
    | 'recent_wickets' | 'result' | 'unsupported';
  player: string | null;
  cycle: number | null;
};

export const noMatchAnswer = "I can't answer that from the stored match data.";

function leadingBatters(batting: ReturnType<typeof battingAndBowling>['batting']) {
  const runs = Math.max(...batting.map(entry => entry.runs));
  return batting.length ? { names: batting.filter(entry => entry.runs === runs).map(entry => entry.name).sort((a, b) => a.localeCompare(b)), runs } : undefined;
}

function leadingBowlers(bowling: ReturnType<typeof battingAndBowling>['bowling']) {
  const wickets = Math.max(...bowling.map(entry => entry.wickets));
  return wickets > 0 ? { names: bowling.filter(entry => entry.wickets === wickets).map(entry => entry.name).sort((a, b) => a.localeCompare(b)), wickets } : undefined;
}

const scoreLine = (runs: number, wickets: number) => `${runs}/${wickets}`;
const quantity = (value: number, unit: string, plural = `${unit}s`) => `${value} ${value === 1 ? unit : plural}`;
const inningsSelect = {
  id: true, number: true, runs: true, wickets: true, legalBalls: true, target: true, completed: true,
  battingTeam: { select: { name: true } },
} satisfies Prisma.InningsSelect;

export function createCricketStats(prisma: PrismaClient) {
  return {
    async scorecard(matchId: string): Promise<Scorecard> {
      return prisma.$transaction(async tx => {
        const match = await tx.match.findUnique({ where: { id: matchId }, select: { latestSeq: true } });
        if (!match) throw new HttpError(404, 'Match not found');
        const cycle = await tx.matchCycle.findFirstOrThrow({
          where: { matchId, innings: { some: {} } }, orderBy: { number: 'desc' }, select: { id: true },
        });
        const innings = await tx.innings.findMany({
          where: { cycleId: cycle.id }, orderBy: { number: 'asc' },
          select: { id: true, number: true, completed: true, battingTeam: player },
        });
        const balls = await tx.ball.findMany({
          where: { inningsId: { in: innings.map(entry => entry.id) } }, select: statBall, orderBy: { seq: 'asc' },
        });
        return { cycleId: cycle.id, asOfBallSeq: match.latestSeq, innings: innings.map(({ id, ...entry }) => ({
          ...entry, ...battingAndBowling(balls.filter(ball => ball.inningsId === id)),
        })) };
      }, { isolationLevel: 'RepeatableRead', maxWait: 10_000, timeout: 15_000 });
    },

    async answer(matchId: string, intent: StatIntent) {
      if (intent.kind === 'unsupported') return noMatchAnswer;
      return prisma.$transaction(async tx => {
        const match = await tx.match.findUnique({ where: { id: matchId }, select: { latestSeq: true } });
        if (!match) throw new HttpError(404, 'Match not found');
        const cycle = await tx.matchCycle.findFirst({
          where: { matchId, number: intent.cycle ?? undefined, innings: { some: {} } },
          orderBy: { number: 'desc' }, select: { id: true, number: true, completedAt: true },
        });
        if (!cycle) return noMatchAnswer;
        const innings = await tx.innings.findMany({
          where: { cycleId: cycle.id }, orderBy: { number: 'asc' }, select: inningsSelect,
        });
        const current = innings.at(-1)!;
        const score = cricketScore(current.runs, current.wickets, current.legalBalls);
        const scope = `Cycle ${cycle.number}${intent.cycle === null ? `, through ball #${match.latestSeq}` : ''}.`;
        const reply = (value: string) => `${value} ${scope}`;
        const overs = `${score.overs} overs`;
        const ballsLeft = current.completed ? 0 : oversPerInnings * ballsPerOver - score.legalBalls;
        const runsNeeded = current.target === null ? null : Math.max(0, current.target - score.runs);
        switch (intent.kind) {
          case 'score': return reply(`${current.battingTeam.name} are ${scoreLine(score.runs, score.wickets)} after ${overs}.`);
          case 'wickets': return reply(`${current.battingTeam.name} have lost ${quantity(score.wickets, 'wicket')}.`);
          case 'overs': return reply(`${overs} have been played in innings ${current.number}.`);
          case 'run_rate': return score.legalBalls ? reply(`The current run rate is ${score.runRate.toFixed(2)} runs per over.`) : noMatchAnswer;
          case 'target': return current.target === null ? noMatchAnswer : reply(`${current.battingTeam.name} are chasing ${current.target}.`);
          case 'runs_required': return runsNeeded === null || (current.completed && runsNeeded > 0) ? noMatchAnswer
            : reply(`${current.battingTeam.name} need ${quantity(runsNeeded, 'more run')}.`);
          case 'balls_remaining': return reply(`${quantity(ballsLeft, 'legal ball')} ${ballsLeft === 1 ? 'remains' : 'remain'} in innings ${current.number}.`);
          case 'required_run_rate': return runsNeeded === null || ballsLeft === 0 ? noMatchAnswer
            : reply(`The required run rate is ${(runsNeeded * ballsPerOver / ballsLeft).toFixed(2)} runs per over.`);
          case 'result': {
            const [first, chase] = innings;
            if (!cycle.completedAt || !first || !chase) return noMatchAnswer;
            if (chase.runs > first.runs) return reply(`${chase.battingTeam.name} won by ${quantity(10 - chase.wickets, 'wicket')}.`);
            if (chase.runs === first.runs) return reply('The match was tied.');
            return reply(`${first.battingTeam.name} won by ${quantity(first.runs - chase.runs, 'run')}.`);
          }
        }
        const recent = intent.kind === 'recent_boundaries' || intent.kind === 'recent_wickets';
        const balls = await tx.ball.findMany({
          where: {
            inningsId: { in: innings.map(entry => entry.id) },
            ...(intent.kind === 'recent_boundaries' && { runsOffBat: { in: [4, 6] } }),
            ...(intent.kind === 'recent_wickets' && { isWicket: true }),
          },
          select: statBall, orderBy: { seq: 'desc' }, take: recent ? 3 : undefined,
        });
        if (recent) {
          if (!balls.length) return noMatchAnswer;
          return reply(balls.map(ball => ball.isWicket
            ? `#${ball.seq}: ${ball.bowler.name} dismissed ${ball.dismissedPlayer?.name ?? ball.batter.name}`
            : `#${ball.seq}: ${ball.batter.name} scored ${ball.runsOffBat} off the bat`).join('. ') + '.');
        }
        const { batting, bowling } = battingAndBowling(balls);
        if (intent.kind === 'top_scorer') {
          const top = leadingBatters(batting);
          return top ? reply(`Top scorer${top.names.length === 1 ? '' : 's'}: ${top.names.join(', ')} with ${quantity(top.runs, 'run')}.`) : noMatchAnswer;
        }
        if (intent.kind === 'leading_bowler') {
          const top = leadingBowlers(bowling);
          return top ? reply(`Leading wicket-taker${top.names.length === 1 ? '' : 's'}: ${top.names.join(', ')} with ${quantity(top.wickets, 'wicket')}.`) : noMatchAnswer;
        }
        if (intent.kind === 'batting' && intent.player) {
          const normalized = intent.player.toLowerCase();
          const exact = batting.find(entry => entry.name.toLowerCase() === normalized);
          const partial = batting.filter(entry => entry.name.toLowerCase().split(' ').includes(normalized));
          const entry = exact ?? (partial.length === 1 ? partial[0] : undefined);
          if (entry) return reply(`${entry.name} scored ${quantity(entry.runs, 'run')} from ${quantity(entry.faced, 'ball')}, with ${quantity(entry.fours, 'four')} and ${quantity(entry.sixes, 'six', 'sixes')}.`);
        }
        return noMatchAnswer;
      }, { isolationLevel: 'RepeatableRead', maxWait: 10_000, timeout: 15_000 });
    },

    async summaryFacts(inningsId: string) {
      const innings = await prisma.innings.findUniqueOrThrow({
        where: { id: inningsId },
        select: { ...inningsSelect, cycle: { select: { id: true, matchId: true, number: true } } },
      });
      if (!innings.completed) throw new Error('Innings is not complete');
      const balls = await prisma.ball.findMany({ where: { inningsId }, select: statBall });
      const { batting, bowling } = battingAndBowling(balls);
      const batter = leadingBatters(batting);
      const bowler = leadingBowlers(bowling);
      return {
        innings,
        total: `${innings.battingTeam.name} ${scoreLine(innings.runs, innings.wickets)} in ${cricketScore(innings.runs, innings.wickets, innings.legalBalls).overs} overs`,
        batting: batter ? `${batter.names.join(', ')} with ${quantity(batter.runs, 'run')}` : 'no batting record',
        bowling: bowler ? `${bowler.names.join(', ')} with ${quantity(bowler.wickets, 'wicket')}` : 'no credited wickets',
      };
    },
  };
}
