import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';
import { z } from 'zod';

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
});

export function readEnv() {
  config({ path: fileURLToPath(new URL('../../../../.env', import.meta.url)), quiet: true });
  return envSchema.parse(process.env);
}
