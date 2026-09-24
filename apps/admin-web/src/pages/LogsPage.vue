<script setup lang="ts">
import RuntimeLogPanel from '@/components/RuntimeLogPanel.vue';
</script>

<template>
  <div class="logs-page">
    <RuntimeLogPanel />
  </div>
</template>

<style scoped>
.logs-page {
  height: max(480px, calc(100dvh - 240px));
  min-height: 0;
}
</style>
