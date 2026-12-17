import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: './',
  envPrefix: [],
  resolve: {
    alias: { '#env': fileURLToPath(new URL('./browser-env.mjs', import.meta.url)) },
  },
  plugins: [react(), {
    name: 'intermediary-runtime-config',
    transformIndexHtml() {
      return [{ tag: 'script', attrs: { src: '/runtime-config.js' }, injectTo: 'head-prepend' }];
    },
  }],
});
