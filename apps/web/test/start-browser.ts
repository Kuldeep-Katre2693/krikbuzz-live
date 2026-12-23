import { fileURLToPath } from 'node:url';
import type { FullConfig } from '@playwright/test';
import { createServer } from 'vite';

export default async function startBrowser(config: FullConfig) {
  const project = config.projects[0]!;
  const port = Number(new URL(project.use.baseURL!).port);
  const apiPort = Number(process.env.WEB_E2E_API_PORT ?? 3089);
  const web = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    server: {
      host: '127.0.0.1', port, strictPort: true,
      proxy: {
        '/api': `http://127.0.0.1:${apiPort}`,
        '/ws': { target: `ws://127.0.0.1:${apiPort}`, ws: true },
      },
    },
  });
  let stopApi: (() => Promise<void>) | undefined;
  try {
    if (project.name === 'integration') {
      const { startBrowserApi } = await import('../../api/test/browser-server.ts');
      stopApi = await startBrowserApi(apiPort);
    }
    await web.listen();
  } catch (error) {
    await Promise.all([web.close(), stopApi?.()]);
    throw error;
  }
  return async () => { await Promise.all([web.close(), stopApi?.()]); };
}
