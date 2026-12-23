<script setup lang="ts">
// 「這一局」的開關：清單、名稱與說明都由引擎給
defineProps<{ items: { id: string; label: string; hint?: string; on: boolean }[] }>()
const emit = defineEmits<{ set: [id: string, on: boolean] }>()
</script>

<template>
  <div v-if="items.length" class="switches" data-testid="switches">
    <div v-for="x in items" :key="x.id" data-testid="switch" :data-id="x.id">
      <label class="check"><input type="checkbox" role="switch" :checked="x.on" @change="emit('set', x.id, ($event.target as HTMLInputElement).checked)" />{{ x.label }}</label>
      <p v-if="x.hint" class="small muted">{{ x.hint }}</p>
    </div>
  </div>
</template>

<style scoped>
.switches { display: grid; gap: 8px; }
p { margin: 2px 0 0; }
</style>
