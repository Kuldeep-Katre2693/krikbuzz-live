import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
  const { PORT = '3000' } = loadEnv(mode, repoRoot, 'PORT');

  return {
    plugins: [react(), {
      name: 'krikbuzz-offline-shell',
      apply: 'build',
      generateBundle: {
        order: 'post',
        handler(_options, bundle) {
          const publicFiles = ['manifest.webmanifest', 'favicon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-512.png'];
          const hash = createHash('sha256');
          const worker = readFileSync(new URL('./sw.js', import.meta.url), 'utf8');
          hash.update(worker);
          for (const file of publicFiles) hash.update(readFileSync(new URL(`./public/${file}`, import.meta.url)));
          const buildFiles = Object.keys(bundle).filter(file => !file.endsWith('.map')).sort();
          if (!buildFiles.includes('index.html')) this.error('The offline shell requires the compiled index.html.');
          for (const file of buildFiles) {
            const output = bundle[file]!;
            hash.update(file).update(output.type === 'chunk' ? output.code : output.source);
          }
          const assets = [...buildFiles, ...publicFiles].map(file => `/${file}`);
          this.emitFile({ type: 'asset', fileName: 'sw.js', source: worker
            .replace('__VERSION__', hash.digest('hex').slice(0, 16))
            .replace('const assets = __ASSETS__;', `const assets = ${JSON.stringify(assets)};`) });
        },
      },
    }],
    server: {
      proxy: {
        '/api': `http://127.0.0.1:${PORT}`,
        '/ws': { target: `ws://127.0.0.1:${PORT}`, ws: true },
      },
    },
  };
});
