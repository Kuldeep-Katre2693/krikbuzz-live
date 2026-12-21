import bcrypt from 'bcryptjs';

const rounds = 12;
// A fixed dummy digest keeps the bcrypt workload comparable when an email is absent.
export const dummyPasswordHash = '$2b$12$LQv3c1yqBWVHxkd0LHAkCOYz6TtxXfZV/JmHVZ1LlOIr/j2.XJooy';

export function hashPassword(password: string) {
  return bcrypt.hash(password, rounds);
}

export function verifyPassword(password: string, passwordHash: string) {
  return bcrypt.compare(password, passwordHash);
}
