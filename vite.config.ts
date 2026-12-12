import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf-8'),
) as { version?: string };

export default defineConfig({
  plugins: [react()],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version || '3.0.0'),
  },
  root: 'src',
  base: './',
  build: {
    outDir: path.resolve(__dirname, 'dist'), // ABSOLUTE PATH
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, 'src/index.html'),
        mini: path.resolve(__dirname, 'src/mini.html'),
      },
    },
  },
  server: {
    port: 5173,
    strictPort: true,
  },
});