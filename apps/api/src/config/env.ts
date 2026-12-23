import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';
import { z } from 'zod';

export const defaultSimulatorIntervalMs = 2300;
export const defaultAiModel = 'openai/gpt-oss-20b';

const dailyFeatureLimit = z.coerce.number().int().min(0).max(250_000).optional();
const redisUrl = z.string().trim().transform(input => input || undefined).refine(input => {
  if (!input) return true;
  try {
    const url = new URL(input);
    decodeURIComponent(url.username);
    decodeURIComponent(url.password);
    return ['redis:', 'rediss:'].includes(url.protocol) && Boolean(url.hostname)
      && !url.search && !url.hash && /^(?:\/\d*)?$/.test(url.pathname)
      && Number.isSafeInteger(Number(url.pathname.slice(1)));
  } catch {
    return false;
  }
}).optional();
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_POOL_MAX: z.coerce.number().int().min(2).max(20).default(6),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(3).default(0),
  REDIS_URL: redisUrl,
  REDIS_CHANNEL_NAMESPACE: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/).default('demo'),
  SIMULATOR_ENABLED: z.enum(['true', 'false']).default('true').transform(value => value === 'true'),
  SIMULATOR_INTERVAL_MS: z.coerce.number().int().min(1).max(3000).default(defaultSimulatorIntervalMs),
  GROQ_API_KEY: z.string().trim().optional(),
  AI_MODEL: z.string().trim().optional(),
  AI_MODERATION_MODEL: z.string().trim().optional(),
  AI_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(100).max(30_000).default(6000),
  AI_WORKER_ENABLED: z.enum(['true', 'false']).default('true').transform(value => value === 'true'),
  AI_REQUESTS_PER_MINUTE: z.coerce.number().int().min(1).max(10_000).default(10),
  AI_REQUESTS_PER_DAY: z.coerce.number().int().min(1).max(250_000).default(100),
  AI_COMMENTARY_REQUESTS_PER_DAY: dailyFeatureLimit,
  AI_SUMMARY_REQUESTS_PER_DAY: dailyFeatureLimit,
  AI_ASK_REQUESTS_PER_DAY: dailyFeatureLimit,
  AI_MODERATION_REQUESTS_PER_DAY: dailyFeatureLimit,
  AI_CONCURRENCY: z.coerce.number().int().min(2).max(16).default(3),
});

export function loadEnvironment() {
  if (process.env.NODE_ENV !== 'production') config({ path: fileURLToPath(new URL('../../../../.env', import.meta.url)), quiet: true });
}

export function readDatabaseUrl() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error('DATABASE_URL is required for database-backed authentication.');
  }
  try {
    const parsed = new URL(url);
    if (parsed.hostname && ['postgres:', 'postgresql:'].includes(parsed.protocol)) return url;
  } catch {
    // A URL parsing error can contain the supplied connection string.
  }
  throw new Error('DATABASE_URL must be a valid PostgreSQL connection URL.');
}

export function readJwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret || Buffer.byteLength(secret.trim(), 'utf8') < 32) {
    throw new Error('JWT_SECRET must contain at least 32 bytes for authentication.');
  }
  if (process.env.NODE_ENV === 'production' && (new Set(secret.trim()).size < 12
    || /^(change[-_ ]?me|replace[-_ ]?me|your[-_ ]|example|placeholder|development|password|(?:default|test|dev|local|secret)[-_ .])/i.test(secret.trim()))) {
    throw new Error('JWT_SECRET must be a randomly generated production secret.');
  }
  return secret;
}

export function readEnv() {
  loadEnvironment();
  const result = envSchema.safeParse(process.env);
  if (!result.success) throw new Error(`Invalid environment settings: ${result.error.issues.map(issue => issue.path.join('.')).join(', ')}`);
  const settings = result.data;
  const defaultTotal = Math.min(100, settings.AI_REQUESTS_PER_DAY);
  const commentary = settings.AI_COMMENTARY_REQUESTS_PER_DAY ?? Math.floor(defaultTotal * 0.4);
  const summary = settings.AI_SUMMARY_REQUESTS_PER_DAY ?? Math.floor(defaultTotal * 0.1);
  const ask = settings.AI_ASK_REQUESTS_PER_DAY ?? Math.ceil(defaultTotal * 0.25);
  const moderation = settings.AI_MODERATION_REQUESTS_PER_DAY
    ?? defaultTotal - Math.floor(defaultTotal * 0.4) - Math.floor(defaultTotal * 0.1) - Math.ceil(defaultTotal * 0.25);
  if (commentary + summary + ask + moderation > settings.AI_REQUESTS_PER_DAY) {
    throw new Error('AI feature request limits must fit within AI_REQUESTS_PER_DAY.');
  }
  return { ...settings, aiFeatureLimits: { commentary, summary, ask, moderation } };
}
