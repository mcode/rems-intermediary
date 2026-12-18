import { fileURLToPath } from 'node:url';
import { defineConfig, mergeConfig } from 'vite';
import config from './vite.config';

export default defineConfig(mergeConfig(config, {
  resolve: {
    alias: { '#env': fileURLToPath(new URL('./runtime-env.mjs', import.meta.url)) },
  },
  plugins: [{
    name: 'intermediary-runtime-config',
    transformIndexHtml() {
      return [{ tag: 'script', attrs: { src: '/runtime-config.js' }, injectTo: 'head-prepend' }];
    },
  }],
}));
