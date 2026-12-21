import type { PublicUser } from '@krikbuzz/shared';
import { Prisma, type PrismaClient } from '../generated/prisma/client.ts';
import { HttpError } from '../lib/http-error.ts';

type NewUser = Pick<PublicUser, 'email' | 'name'> & { passwordHash: string };

export interface Users {
  createFan(data: NewUser): Promise<PublicUser>;
  findLogin(email: string): Promise<(PublicUser & { passwordHash: string }) | null>;
  findPublic(id: string): Promise<PublicUser | null>;
}

const publicFields = { id: true, email: true, name: true, role: true } as const;

export function prismaUsers(prisma: PrismaClient): Users {
  return {
    async createFan(data) {
      try {
        return await prisma.user.create({
          data: { ...data, role: 'fan' },
          select: publicFields,
        });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          throw new HttpError(409, 'Email is already registered');
        }
        throw error;
      }
    },
    findLogin(email) {
      return prisma.user.findUnique({
        where: { email },
        select: { ...publicFields, passwordHash: true },
      });
    },
    findPublic(id) {
      return prisma.user.findUnique({ where: { id }, select: publicFields });
    },
  };
}
