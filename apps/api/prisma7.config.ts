import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';
import { defineConfig } from 'prisma/config';

const production = process.env.NODE_ENV === 'production';
if (!production) config({ path: fileURLToPath(new URL('../../.env', import.meta.url)), quiet: true });

const databaseUrl = process.env.DATABASE_URL_UNPOOLED || (production ? undefined : process.env.DATABASE_URL);

export default defineConfig({
  schema: 'prisma/schema.prisma',
  ...(databaseUrl && { datasource: { url: databaseUrl } }),
});
