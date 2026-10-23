<script setup lang="ts">
/**
 * 把智能体发出的文字按 Markdown 显示：标题、列表、表格、链接，以及带语法高亮和复制按钮的
 * 代码块。
 *
 * 渲染结果先经过 DOMPurify 净化再插入页面，模型写的 HTML 标签和脚本不会执行；链接在新窗口
 * 打开。代码块按标注的语言高亮，没有标注时自动判断。
 */
import DOMPurify from 'dompurify';
import hljs from 'highlight.js/lib/common';
import { Marked } from 'marked';
import { computed } from 'vue';

/** `text`：Markdown 原文。 */
const props = defineProps<{ text: string }>();

/**
 * 转义 HTML 特殊字符。
 *
 * @param text - 原文。
 * @returns 可以放进 HTML 的文本。
 */
function escapeHtml(text: string): string {
    return text
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;');
}

/** Markdown 渲染器：代码块带语言标签、复制按钮和高亮。 */
const markdown = new Marked({
    gfm: true,
    breaks: true,
    renderer: {
        code({ text, lang }) {
            const language = (lang ?? '').trim().split(/\s+/)[0] ?? '';
            const highlighted =
                language && hljs.getLanguage(language)
                    ? hljs.highlight(text, { language, ignoreIllegals: true })
                    : hljs.highlightAuto(text);
            const label = language || highlighted.language || '';
            return [
                '<div class="code-block">',
                `<div class="code-head"><span>${escapeHtml(label)}</span>`,
                '<button type="button" class="code-copy" data-copy>复制</button></div>',
                `<pre><code class="hljs">${highlighted.value}</code></pre>`,
                '</div>',
            ].join('');
        },
    },
});

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    if (node.tagName === 'A') {
        node.setAttribute('target', '_blank');
        node.setAttribute('rel', 'noopener noreferrer');
    }
});

/** 净化后的 HTML。 */
const html = computed(() =>
    DOMPurify.sanitize(markdown.parse(props.text, { async: false }) as string, {
        ADD_ATTR: ['target'],
    }),
);

/**
 * 点击代码块的复制按钮时复制代码，按钮文字短暂变成“已复制”。
 *
 * @param event - 点击事件，在整段文字上统一处理。
 */
async function onClick(event: MouseEvent): Promise<void> {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-copy]');
    if (!button) {
        return;
    }
    const code = button.closest('.code-block')?.querySelector('code')?.textContent ?? '';
    try {
        await navigator.clipboard.writeText(code);
        button.textContent = '已复制';
    } catch {
        button.textContent = '复制失败';
    }
    setTimeout(() => {
        button.textContent = '复制';
    }, 1500);
}
</script>

<template>
    <!-- eslint-disable-next-line vue/no-v-html -- 已经过 DOMPurify 净化 -->
    <div class="markdown" @click="onClick" v-html="html" />
</template>
