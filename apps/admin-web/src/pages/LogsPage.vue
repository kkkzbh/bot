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
  height: max(360px, calc(100dvh - 184px));
  min-height: 0;
}
</style>
