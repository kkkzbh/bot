<script setup lang="ts">
/**
 * 放射状的星芒标志：用于侧栏标题、空对话的问候语和"正在处理"提示。
 *
 * 颜色取自当前文字颜色，由外层用 `color` 控制。
 */

/** 每条光芒的旋转角度和长度，长短交错，看起来像手绘的星芒。 */
const RAYS: ReadonlyArray<{ readonly angle: number; readonly length: number }> = [
    { angle: 0, length: 10 },
    { angle: 30, length: 8 },
    { angle: 60, length: 9.5 },
    { angle: 90, length: 7.5 },
    { angle: 120, length: 10 },
    { angle: 150, length: 8.5 },
    { angle: 180, length: 9.5 },
    { angle: 210, length: 7.5 },
    { angle: 240, length: 10 },
    { angle: 270, length: 8 },
    { angle: 300, length: 9 },
    { angle: 330, length: 8 },
];
</script>

<template>
    <svg class="spark" viewBox="0 0 24 24" aria-hidden="true">
        <line
            v-for="ray in RAYS"
            :key="ray.angle"
            x1="12"
            y1="12"
            x2="12"
            :y2="12 - ray.length"
            :transform="`rotate(${ray.angle} 12 12)`"
            stroke="currentColor"
            stroke-width="2.2"
            stroke-linecap="round"
        />
    </svg>
</template>
