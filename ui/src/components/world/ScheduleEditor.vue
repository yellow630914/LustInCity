<script setup lang="ts">
import GameIcon from '../ui/GameIcon.vue'
import PlacePicker from './PlacePicker.vue'
import type { PlaceLike } from '@engine/world/places'
import type { ScheduleSlot } from '@engine/core/state'

// 作息的編輯清單（世界書的角色頁與人物對話框共用）：星期、時段一個都沒勾＝每天、整天；由上到下第一段符合的算數。
const props = defineProps<{
  modelValue: ScheduleSlot[]
  places: readonly PlaceLike[]
  dayNames: string[]
  dayParts: readonly { id: string; name: string }[]
  /** 新的一段預設的地點 */
  first?: string
}>()
const emit = defineEmits<{ 'update:modelValue': [value: ScheduleSlot[]] }>()

const copy = () => JSON.parse(JSON.stringify(props.modelValue)) as ScheduleSlot[]
function change(fn: (list: ScheduleSlot[]) => void) {
  const list = copy()
  fn(list)
  emit('update:modelValue', list)
}
const add = () => change((l) => l.push({ locationId: props.first || props.places[0]?.id || '' }))
const remove = (i: number) => change((l) => l.splice(i, 1))
const move = (i: number, by: number) => change((l) => l.splice(i + by, 0, ...l.splice(i, 1)))
const setPlace = (i: number, id: string) => change((l) => (l[i]!.locationId = id))
function toggle<K extends 'days' | 'parts'>(i: number, key: K, v: NonNullable<ScheduleSlot[K]>[number]) {
  change((l) => {
    const now = (l[i]![key] ?? []) as (typeof v)[]
    const next = now.includes(v) ? now.filter((x) => x !== v) : [...now, v].sort()
    if (next.length) l[i]![key] = next as ScheduleSlot[K]
    else delete l[i]![key]
  })
}
</script>

<template>
  <div class="sched">
    <div v-for="(x, i) in modelValue" :key="i" class="item slot">
      <div class="row">
        <PlacePicker class="grow" :model-value="x.locationId" :places="places" :label="`作息第 ${i + 1} 段的地點`" @update:model-value="$event && setPlace(i, $event)" />
        <button type="button" class="ghost small" :title="`作息第 ${i + 1} 段往上移`" :disabled="i === 0" @click="move(i, -1)">↑</button>
        <button type="button" class="ghost small" :title="`作息第 ${i + 1} 段往下移`" :disabled="i === modelValue.length - 1" @click="move(i, 1)">↓</button>
        <button type="button" class="ghost small danger" :title="`刪除作息第 ${i + 1} 段`" @click="remove(i)"><GameIcon name="trash" :size="14" /></button>
      </div>
      <div class="row"><label v-for="(d, k) in dayNames" :key="d" class="check small"><input type="checkbox" :checked="x.days?.includes(k)" @change="toggle(i, 'days', k)" />{{ d }}</label></div>
      <div class="row"><label v-for="p in dayParts" :key="p.id" class="check small"><input type="checkbox" :checked="x.parts?.includes(p.id)" @change="toggle(i, 'parts', p.id)" />{{ p.name }}</label></div>
    </div>
    <div class="row"><button type="button" class="ghost small" @click="add"><GameIcon name="plus" :size="14" />加一段作息</button></div>
  </div>
</template>

<style scoped>
.row { align-items: flex-start; }
.sched { display: grid; gap: 8px; min-width: 0; }
.item { display: grid; gap: 6px; padding: 8px 10px; border: 1px solid var(--border); border-radius: var(--radius); background: #ffffff05; }
</style>
