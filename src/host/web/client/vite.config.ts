/**
 * 网页的 Vite 配置。
 *
 * 构建产物输出到 `.runtime/core/dist/host/web`，由 qqbot-core 在 `/agent/` 下提供；可用
 * `QQBOT_CORE_WEB_OUT_DIR` 改输出目录。开发服务器监听 5143，接口请求转发到本机的 5142。
 */
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

/** 仓库根目录。 */
const projectRoot = resolve(import.meta.dirname, '../../../..');

export default defineConfig({
    root: import.meta.dirname,
    base: '/agent/',
    plugins: [vue()],
    build: {
        outDir:
            process.env.QQBOT_CORE_WEB_OUT_DIR ||
            resolve(projectRoot, '.runtime/core/dist/host/web'),
        emptyOutDir: true,
    },
    server: {
        port: 5143,
        proxy: { '/api/agent': 'http://127.0.0.1:5142' },
    },
});
