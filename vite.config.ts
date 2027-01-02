import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';

/** 构建时输出 version.json（取 package.json 的 version），供页面版本自检使用 */
function emitVersionJson(): Plugin {
  return {
    name: 'emit-version-json',
    generateBundle() {
      const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf-8'));
      this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ version: pkg.version, apkUrl: 'https://stone2010.github.io/chat/Chat.apk' }) });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), emitVersionJson()],
  build: {
    target: 'es2020',
    chunkSizeWarningLimit: 1200,
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
  },
});
