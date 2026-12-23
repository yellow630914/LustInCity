<script setup lang="ts">
import type { AppAt, AppButton, AppRow } from '@engine/kernel/device'
import Avatar from '@/components/game/Avatar.vue'

defineProps<{ title?: string; note?: string; rows: AppRow[] }>()
const emit = defineEmits<{ go: [at: AppAt]; press: [button: AppButton] }>()
</script>

<template>
  <section>
    <h4 v-if="title">{{ title }}</h4>
    <p v-if="note" class="muted small note">{{ note }}</p>
    <div v-for="r in rows" :key="r.id" class="row" :class="{ muted: r.muted }" data-testid="device-row" :data-id="r.id">
      <component :is="r.open ? 'button' : 'div'" class="main" :class="{ ghost: r.open }" @click="r.open && emit('go', r.open)">
        <Avatar v-if="r.face" :id="r.face" :name="r.title" :size="38" />
        <span class="grow"><b>{{ r.title }}</b><span v-if="r.text" class="small muted">{{ r.text }}</span></span>
        <span v-if="r.side" class="small muted side">{{ r.side }}</span>
        <em v-if="r.badge" class="badge" data-testid="device-row-badge">{{ r.badge > 99 ? '99+' : r.badge }}</em>
      </component>
      <button v-if="r.button" class="small" :class="{ off: r.button.disabled }" :aria-disabled="r.button.disabled ? 'true' : undefined" @click="emit('press', r.button)">{{ r.button.label }}</button>
    </div>
  </section>
</template>

<style scoped>
h4 { margin: 8px 0 2px; font-size: var(--fs-sm); color: var(--title); }
.note { margin: 0 0 4px; }
.row { display: flex; align-items: center; gap: 6px; border-bottom: 1px solid #ffffff0f; }
.row.muted { opacity: 0.6; }
.main { display: flex; flex: 1; min-width: 0; align-items: center; gap: 10px; padding: 10px 2px; border: none; border-radius: 0; text-align: left; white-space: normal; justify-content: flex-start; }
.grow { flex: 1; min-width: 0; }
.grow > * { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.side { flex: none; max-width: 9em; text-align: right; }
.badge { min-width: 17px; height: 17px; padding: 0 4px; border-radius: 9px; background: var(--accent); color: var(--bg); font-size: 11px; line-height: 17px; text-align: center; font-weight: 700; font-style: normal; }
.off { opacity: 0.45; }
</style>
