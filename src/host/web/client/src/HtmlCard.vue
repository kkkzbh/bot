<script setup lang="ts">
/**
 * 智能体发出的 HTML 卡片，在沙箱 iframe 里显示。
 *
 * - iframe 只开 `allow-scripts`，不开 `allow-same-origin`：卡片运行在独立的不透明来源里，读不到
 *   页面的 Cookie、存储和接口；
 * - 卡片里注入 CSP，禁止一切网络访问，图片和字体只能用 data: 地址；
 * - 卡片通过 postMessage 报告内容高度，iframe 跟着调整，最高 720 像素，超出时卡片内部滚动；
 * - 可以在新窗口里打开，用 blob 地址，同样带着 CSP。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { ExternalLink } from '@lucide/vue';

/** `title`：卡片标题；`html`：HTML 源码。 */
const props = defineProps<{ title: string; html: string }>();

/** 卡片的最小、最大高度（像素）。 */
const MIN_HEIGHT = 48;
const MAX_HEIGHT = 720;

/** iframe 元素，用来识别哪条消息来自这张卡片。 */
const frame = ref<HTMLIFrameElement | null>(null);
/** 当前高度。 */
const height = ref(160);

/** 注入卡片的 CSP 和报告高度的脚本。 */
const HEAD = [
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; media-src data: blob:; font-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">`,
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<style>html,body{margin:0}body{padding:12px 14px;font:14px/1.55 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;color:#1d1f24;background:#fff}@media (prefers-color-scheme: dark){body{color:#eceef2;background:#202125}}</style>',
    '<script>(()=>{const post=()=>parent.postMessage({qqbotCardHeight:Math.ceil(document.documentElement.scrollHeight)},"*");addEventListener("load",post);new ResizeObserver(post).observe(document.documentElement);post();})()<\/script>',
].join('');

/**
 * 把注入内容放进卡片：已有 `<head>` 时放在它的开头，否则放在最前面。
 */
const cardDocument = computed(() => {
    const match = /<head[^>]*>/i.exec(props.html);
    if (match) {
        const at = match.index + match[0].length;
        return props.html.slice(0, at) + HEAD + props.html.slice(at);
    }
    return `<!doctype html><html><head>${HEAD}</head><body>${props.html}</body></html>`;
});

/**
 * 接收卡片报告的高度。只认来自这张卡片 iframe 的消息。
 *
 * @param event - postMessage 事件。
 */
function onMessage(event: MessageEvent): void {
    if (event.source !== frame.value?.contentWindow) {
        return;
    }
    const reported = Number((event.data as { qqbotCardHeight?: unknown })?.qqbotCardHeight);
    if (Number.isFinite(reported)) {
        height.value = Math.min(Math.max(reported, MIN_HEIGHT), MAX_HEIGHT);
    }
}

/**
 * 在新窗口里打开卡片。新窗口是一个空白页，卡片仍然放在同样的沙箱 iframe 里；不能直接打开
 * blob 地址，那样卡片会和本站同源，脚本能读到页面的数据。
 */
function openWindow(): void {
    const opened = window.open('', '_blank');
    if (!opened) {
        return;
    }
    opened.opener = null;
    const page = opened.document;
    page.title = props.title;
    page.body.style.margin = '0';
    const iframe = page.createElement('iframe');
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.setAttribute('referrerpolicy', 'no-referrer');
    iframe.style.cssText = 'border:0;width:100vw;height:100vh;display:block';
    iframe.srcdoc = cardDocument.value;
    page.body.append(iframe);
}

onMounted(() => window.addEventListener('message', onMessage));
onBeforeUnmount(() => window.removeEventListener('message', onMessage));
</script>

<template>
    <figure class="html-card">
        <figcaption>
            <span class="html-card-title">{{ title }}</span>
            <button
                type="button"
                class="icon-button"
                title="在新窗口打开"
                aria-label="在新窗口打开"
                @click="openWindow"
            >
                <ExternalLink :size="15" :stroke-width="1.8" />
            </button>
        </figcaption>
        <iframe
            ref="frame"
            :title="title"
            sandbox="allow-scripts"
            referrerpolicy="no-referrer"
            :srcdoc="cardDocument"
            :style="{ height: `${height}px` }"
        />
    </figure>
</template>
