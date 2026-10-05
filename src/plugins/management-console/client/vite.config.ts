import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
const projectRoot = resolve(import.meta.dirname, '../../../..');
export default defineConfig({
  root: import.meta.dirname,
  plugins: [vue()],
  resolve: { alias: {
    '@': resolve(import.meta.dirname, 'src'),
    '@contracts': resolve(projectRoot, 'src/admin/contracts/index.ts'),
  } },
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    outDir: process.env.QQBOT_CONSOLE_CLIENT_OUT_DIR || resolve(projectRoot, 'dist/plugins/management-console/client'),
    emptyOutDir: true,
    lib: { entry: resolve(import.meta.dirname, 'src/main.ts'), formats: ['es'], fileName: () => 'index.js', cssFileName: 'style' },
    rolldownOptions: { external: ['vue', 'vue-router', '@koishijs/client'], output: { codeSplitting: false } },
  },
});
