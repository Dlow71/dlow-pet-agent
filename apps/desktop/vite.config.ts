import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const directory = dirname(fileURLToPath(import.meta.url));
const upstream = resolve(directory, '../../vendor/pi-web');

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { 'pi-web/components': resolve(upstream, 'entry.tsx'), '@': upstream } },
  clearScreen: false,
  server: { host: '127.0.0.1', port: 1420, strictPort: true },
  build: {
    target: 'es2022',
    rollupOptions: {
      input: {
        main: resolve(directory, 'index.html'),
        workbench: resolve(directory, 'pi-web.html'),
      },
    },
  },
});
