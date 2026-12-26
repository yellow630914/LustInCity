<script setup lang="ts">
import { useId } from 'vue'
import { PREF_MAX, type DirectorLevel } from '@engine/modules/common/director/types'

// 故事偏好的三個欄位（設定的「這一局」與開局畫面共用）；改完一欄送一次
export interface StoryPrefs {
  level: DirectorLevel
  wish: string
  avoid: string
  /** 雙視角（ADR 0080）；以前存的沒有 */
  dual?: boolean
}
defineProps<{ value: StoryPrefs }>()
const emit = defineEmits<{ change: [patch: Partial<StoryPrefs>] }>()
const LEVELS: { id: DirectorLevel; label: string }[] = [
  { id: 'off', label: '關' },
  { id: 'light', label: '少' },
  { id: 'normal', label: '一般' },
]
// 設定對話框可能開在開局畫面上面：兩組單選不能同名
const group = useId()
const text = (e: Event) => (e.target as HTMLTextAreaElement).value
</script>

<template>
  <div class="prefs" data-testid="story-prefs">
    <fieldset>
      <legend class="small">故事的推力</legend>
      <label v-for="l in LEVELS" :key="l.id" class="check"><input type="radio" :name="group" :value="l.id" :checked="value.level === l.id" @change="emit('change', { level: l.id })" />{{ l.label }}</label>
    </fieldset>
    <label class="lab">想看到的<textarea rows="2" :value="value.wish" :maxlength="PREF_MAX" data-testid="story-wish" @change="emit('change', { wish: text($event) })" /></label>
    <label class="lab">不想看到的<textarea rows="2" :value="value.avoid" :maxlength="PREF_MAX" data-testid="story-avoid" @change="emit('change', { avoid: text($event) })" /></label>
    <label class="check"><input type="checkbox" :checked="!!value.dual" data-testid="story-dual" @change="emit('change', { dual: ($event.target as HTMLInputElement).checked })" />雙視角</label>
    <p class="small muted">適合的時候，正文會插一段在場某個人的視角，寫主角看不到的想法。你會先看到秘密，主角不會知道。</p>
  </div>
</template>

<style scoped>
.prefs { display: grid; gap: 8px; }
fieldset { border: 0; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 4px 14px; }
legend { padding: 0 0 2px; }
textarea { width: 100%; resize: vertical; }
</style>
