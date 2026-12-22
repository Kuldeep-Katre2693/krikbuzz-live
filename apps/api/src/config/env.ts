import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';
import { z } from 'zod';

export const defaultSimulatorIntervalMs = 2300;
export const defaultAiModel = 'openai/gpt-oss-20b';

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  SIMULATOR_ENABLED: z.enum(['true', 'false']).default('true').transform(value => value === 'true'),
  SIMULATOR_INTERVAL_MS: z.coerce.number().int().min(1).max(3000).default(defaultSimulatorIntervalMs),
  GROQ_API_KEY: z.string().trim().optional(),
  AI_MODEL: z.string().trim().optional(),
  AI_MODERATION_MODEL: z.string().trim().optional(),
  AI_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(100).max(30_000).default(6000),
  AI_WORKER_ENABLED: z.enum(['true', 'false']).default('true').transform(value => value === 'true'),
  AI_REQUESTS_PER_MINUTE: z.coerce.number().int().min(1).max(10_000).default(10),
  AI_REQUESTS_PER_DAY: z.coerce.number().int().min(1).max(250_000).default(100),
  AI_CONCURRENCY: z.coerce.number().int().min(2).max(16).default(3),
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
