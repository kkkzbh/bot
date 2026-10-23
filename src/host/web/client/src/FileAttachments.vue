<script setup lang="ts">
/**
 * 一组附件：图片显示缩略图，点开看原图；其他文件显示文件卡片，PDF 可以在新窗口预览，所有
 * 文件都能下载。
 */
import { computed } from 'vue';
import {
    Download,
    File,
    FileArchive,
    FileAudio,
    FileCode,
    FileSpreadsheet,
    FileText,
    FileVideo,
    Presentation,
} from '@lucide/vue';
import { fileUrl, formatBytes, type FileRecord } from './api';

/**
 * - `files`：要显示的文件。
 * - `caption`：一行说明，显示在附件下方；没有时为空字符串。
 */
const props = withDefaults(defineProps<{ files: readonly FileRecord[]; caption?: string }>(), {
    caption: '',
});

/** 可以在页面上直接显示的图片。 */
const images = computed(() => props.files.filter(isImage));
/** 其他文件。 */
const others = computed(() => props.files.filter((file) => !isImage(file)));

/**
 * 判断文件是不是能在页面上显示的图片。SVG 可能带脚本，按普通文件处理。
 *
 * @param file - 文件。
 * @returns 是 PNG、JPEG、GIF、WebP 或 BMP 时为 true。
 */
function isImage(file: FileRecord): boolean {
    return file.mime.startsWith('image/') && file.mime !== 'image/svg+xml';
}

/**
 * 文件类型对应的图标。
 *
 * @param file - 文件。
 * @returns 图标组件。
 */
function iconOf(file: FileRecord) {
    const { mime, name } = file;
    if (
        mime === 'application/pdf' ||
        mime.includes('wordprocessing') ||
        mime === 'application/msword'
    ) {
        return FileText;
    }
    if (
        mime.includes('spreadsheet') ||
        mime === 'text/csv' ||
        mime === 'application/vnd.ms-excel'
    ) {
        return FileSpreadsheet;
    }
    if (mime.includes('presentation') || mime === 'application/vnd.ms-powerpoint') {
        return Presentation;
    }
    if (mime.startsWith('audio/')) {
        return FileAudio;
    }
    if (mime.startsWith('video/')) {
        return FileVideo;
    }
    if (mime.includes('zip') || mime.includes('gzip')) {
        return FileArchive;
    }
    if (mime.startsWith('text/') || /\.(json|ya?ml|ts|js|py|html?)$/i.test(name)) {
        return FileCode;
    }
    return File;
}

/**
 * 文件类型的简短说明。
 *
 * @param file - 文件。
 * @returns 例如 `PDF`、`Word 文档`；认不出时取扩展名。
 */
function kindOf(file: FileRecord): string {
    const { mime, name } = file;
    if (mime === 'application/pdf') {
        return 'PDF';
    }
    if (mime.includes('wordprocessing') || mime === 'application/msword') {
        return 'Word 文档';
    }
    if (mime.includes('spreadsheet') || mime === 'application/vnd.ms-excel') {
        return 'Excel 表格';
    }
    if (mime.includes('presentation') || mime === 'application/vnd.ms-powerpoint') {
        return '演示文稿';
    }
    const extension = /\.([a-z0-9]{1,8})$/i.exec(name)?.[1];
    return extension ? extension.toUpperCase() : '文件';
}

/**
 * 能在浏览器里直接打开的文件：PDF 和纯文本。
 *
 * @param file - 文件。
 * @returns 可以预览时为 true。
 */
function canPreview(file: FileRecord): boolean {
    return file.mime === 'application/pdf' || file.mime === 'text/plain';
}
</script>

<template>
    <div class="attachments">
        <div v-if="images.length > 0" class="attachment-images" :data-count="images.length">
            <a
                v-for="file in images"
                :key="file.id"
                class="attachment-image"
                :href="fileUrl(file.id)"
                target="_blank"
                rel="noopener"
                :title="file.name"
            >
                <img :src="fileUrl(file.id)" :alt="file.name" loading="lazy" />
            </a>
        </div>
        <div v-for="file in others" :key="file.id" class="file-card">
            <component :is="iconOf(file)" class="file-icon" :size="22" :stroke-width="1.6" />
            <div class="file-meta">
                <a
                    v-if="canPreview(file)"
                    class="file-name"
                    :href="fileUrl(file.id)"
                    target="_blank"
                    rel="noopener"
                    >{{ file.name }}</a
                >
                <span v-else class="file-name">{{ file.name }}</span>
                <span class="file-detail">{{ kindOf(file) }} · {{ formatBytes(file.size) }}</span>
            </div>
            <a
                class="icon-button file-download"
                :href="fileUrl(file.id, true)"
                :download="file.name"
                title="下载"
                aria-label="下载"
            >
                <Download :size="16" :stroke-width="1.8" />
            </a>
        </div>
        <p v-if="caption" class="attachment-caption">{{ caption }}</p>
    </div>
</template>
