import { demoMatchId } from '@krikbuzz/shared';
import type { PrismaClient } from '../generated/prisma/client.ts';

const teams = [
  {
    id: 'nagpur-strikers',
    name: 'Nagpur Strikers',
    players: [
      'Arin Deshmane', 'Kavi Nerulkar', 'Dev Vartak', 'Nilan Soman', 'Rishi Kedar',
      'Avi Mahale', 'Tej Palande', 'Ishan Velankar', 'Mihir Damle', 'Ojas Kurle', 'Veer Kelkar',
    ],
  },
  {
    id: 'mumbai-blazers',
    name: 'Mumbai Blazers',
    players: [
      'Reyan Kamat', 'Vihaan Mhatre', 'Neil Kirtane', 'Atharv Savle', 'Rohan Vaze',
      'Kabir Pednekar', 'Iraaj Sawant', 'Ved Kulave', 'Yash Murkute', 'Dhruv Katre', 'Arav Salvi',
    ],
  },
] as const;

export async function bootstrapDemo(prisma: PrismaClient) {
  await prisma.$transaction(async (tx) => {
    // Serialize first-time startup without holding a session lock on a pooled connection.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(82132, 3)`;
    if (await tx.match.findUnique({ where: { id: demoMatchId }, select: { id: true } })) return;

    await tx.team.createMany({ data: teams.map(({ id, name }) => ({ id, name })) });
    await tx.player.createMany({
      data: teams.flatMap(({ id, players }) => players.map((name, index) => ({
        id: `${id}-${index + 1}`, name, teamId: id, battingOrder: index + 1,
      }))),
    });
    const [home, away] = teams;
    await tx.match.create({
      data: {
        id: demoMatchId, homeTeamId: home.id, awayTeamId: away.id,
        cycles: { create: {
          number: 1,
          innings: { create: { number: 1, battingTeamId: home.id } },
        } },
      },
    });
  }, { maxWait: 10_000, timeout: 15_000 });
}
