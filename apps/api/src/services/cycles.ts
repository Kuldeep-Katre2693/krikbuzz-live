import type { Innings, MatchCycle, Prisma } from '../generated/prisma/client.ts';

export const latestInnings = { orderBy: { number: 'desc' }, take: 1 } as const;

// The only cycle without an innings is the reserved successor. It becomes
// current when rollover creates innings one and its first ball together.
export async function readCycles(tx: Prisma.TransactionClient, matchId: string): Promise<{
  cycle: MatchCycle;
  innings: Innings;
  upcoming: MatchCycle | null;
}> {
  const [latest, previous] = await tx.matchCycle.findMany({
    where: { matchId },
    orderBy: { number: 'desc' },
    take: 2,
    include: { innings: latestInnings },
  });
  if (latest?.innings[0]) return { cycle: latest, innings: latest.innings[0], upcoming: null };
  if (!latest || !previous?.innings[0] || latest.number !== previous.number + 1) {
    throw new Error('Demo cycle state is incomplete');
  }
  return { cycle: previous, innings: previous.innings[0], upcoming: latest };
}

export function reserveNextCycle(tx: Prisma.TransactionClient, cycle: MatchCycle) {
  // Callers already hold the Match write lock and have checked for a reservation.
  return tx.matchCycle.create({ data: { matchId: cycle.matchId, number: cycle.number + 1 } });
}
