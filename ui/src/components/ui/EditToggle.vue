<script setup lang="ts">
import GameIcon from './GameIcon.vue'

// 不顯眼的「編輯」入口（ADR 0046）：按了變「完成」
const editing = defineModel<boolean>({ required: true })
</script>

<template>
  <button class="ghost small edit-toggle" data-testid="edit-toggle" :aria-pressed="editing" @click="editing = !editing">
    <GameIcon :name="editing ? 'check' : 'edit'" :size="12" />{{ editing ? '完成' : '編輯' }}
  </button>
</template>

<style scoped>
.edit-toggle { border: none; padding: 0 4px; font-size: var(--fs-xs); font-weight: 400; color: var(--muted); }
</style>
