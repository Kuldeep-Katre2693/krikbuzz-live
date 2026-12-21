import { roleSchema, type AuthResponse, type Login, type PublicUser, type Signup } from '@krikbuzz/shared';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { HttpError } from '../lib/http-error.ts';
import { dummyPasswordHash, hashPassword, verifyPassword } from './passwords.ts';
import type { Users } from './users.ts';

const claimsSchema = z.object({
  sub: z.string().min(1),
  role: roleSchema,
  exp: z.number().int(),
});
const issuer = 'krikbuzz-live';
const audience = 'krikbuzz-live-api';

export function createAuthService(users: Users, secret: string) {
  function issueToken(user: PublicUser): AuthResponse {
    const token = jwt.sign({ role: user.role }, secret, {
      algorithm: 'HS256',
      subject: user.id,
      expiresIn: '1h',
      issuer,
      audience,
    });
    return { token, user };
  }

  return {
    async signup({ email, name, password }: Signup) {
      const passwordHash = await hashPassword(password);
      const user = await users.createFan({ email, name, passwordHash });
      return issueToken(user);
    },
    async login({ email, password }: Login) {
      const record = await users.findLogin(email);
      const passwordHash = record?.passwordHash ?? dummyPasswordHash;
      const valid = await verifyPassword(password, passwordHash);
      if (!record || !valid) {
        throw new HttpError(401, 'Invalid email or password');
      }
      return issueToken({ id: record.id, email: record.email, name: record.name, role: record.role });
    },
    async authenticate(token: string): Promise<PublicUser> {
      let claims: z.infer<typeof claimsSchema>;
      try {
        const payload = jwt.verify(token, secret, { algorithms: ['HS256'], issuer, audience });
        claims = claimsSchema.parse(payload);
      } catch {
        throw new HttpError(401, 'Invalid or expired bearer token');
      }

      const user = await users.findPublic(claims.sub);
      if (!user || user.role !== claims.role) {
        throw new HttpError(401, 'Invalid or expired bearer token');
      }
      return user;
    },
  };
}

export type AuthService = ReturnType<typeof createAuthService>;
