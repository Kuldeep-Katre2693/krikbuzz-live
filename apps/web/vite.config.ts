import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
  const { PORT = '3000' } = loadEnv(mode, repoRoot, 'PORT');

  return {
    plugins: [react()],
    server: {
      proxy: {
        '/api': `http://127.0.0.1:${PORT}`,
        '/ws': { target: `ws://127.0.0.1:${PORT}`, ws: true },
      },
    },
  };
});
