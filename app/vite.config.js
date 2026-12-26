import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: '/stylus-shield/',
  plugins: [react()],
  server: { fs: { allow: ['./', fileURLToPath(new URL('../sdk/src/', import.meta.url))] } },
});
