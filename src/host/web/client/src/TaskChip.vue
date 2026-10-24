<script setup lang="ts">
/**
 * 任务条：一行显示一个任务的某件事（派出、某一轮结束），带上任务当前的状态，点击打开任务页。
 *
 * 对话页、活动页里凡是提到任务的地方都用它，任务的完整内容只在任务页展示。读起来是
 * “派出任务「标题」”或“任务「标题」第 1 轮完成 · 用时 2 分 30 秒”。
 */
import { ListChecks } from '@lucide/vue';
import { TASK_STATUS_LABELS, taskHref, type TaskRecord } from './api';

/**
 * - `taskId`：任务编号。
 * - `task`：任务记录，用来显示标题和当前状态；还没加载到时为 null，只显示编号。
 * - `prefix`：标题前的动作，例如 `派出任务`；默认 `任务`。
 * - `label`：标题后的事，例如 `第 1 轮完成`；可省略。
 * - `detail`：补充说明，例如用时和文件数；可省略。
 * - `hideStatus`：不显示任务当前的状态，例如这件事本身就是某一轮的结果。
 */
withDefaults(
    defineProps<{
        taskId: string;
        task: TaskRecord | null;
        prefix?: string;
        label?: string;
        detail?: string;
        hideStatus?: boolean;
    }>(),
    { prefix: '任务', label: '', detail: '' },
);
</script>

<template>
    <a class="task-chip" :href="taskHref(taskId)">
        <ListChecks class="task-chip-icon" :size="14" :stroke-width="1.9" />
        <span class="task-chip-text">
            {{ prefix }}<span class="task-chip-title">「{{ task?.title ?? taskId }}」</span
            >{{ label }}
        </span>
        <span v-if="detail" class="task-chip-detail">{{ detail }}</span>
        <span v-if="task && !hideStatus" class="status" :data-status="task.status">{{
            TASK_STATUS_LABELS[task.status]
        }}</span>
    </a>
</template>
