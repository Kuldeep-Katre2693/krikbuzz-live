import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';
import { z } from 'zod';

export const defaultSimulatorIntervalMs = 2300;

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  SIMULATOR_ENABLED: z.enum(['true', 'false']).default('true').transform(value => value === 'true'),
  SIMULATOR_INTERVAL_MS: z.coerce.number().int().min(1).max(3000).default(defaultSimulatorIntervalMs),
});

export function loadEnvironment() {
  config({ path: fileURLToPath(new URL('../../../../.env', import.meta.url)), quiet: true });
}

export function readDatabaseUrl() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error('DATABASE_URL is required for database-backed authentication.');
  }
  return url;
}

export function readJwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret || Buffer.byteLength(secret.trim(), 'utf8') < 32) {
    throw new Error('JWT_SECRET must contain at least 32 bytes for authentication.');
  }
  return secret;
}

export function readEnv() {
  loadEnvironment();
  return envSchema.parse(process.env);
}
