<script setup lang="ts">
import { computed, ref } from 'vue'
import { ROUTINE_DAYS_MAX, ROUTINE_STOPPED, type RoutineResult } from '@engine/pipeline/routine'
import Dialog from '@/components/ui/Dialog.vue'
import GameIcon from '@/components/ui/GameIcon.vue'
import { useGame } from '@/stores/game'
import { useSettings } from '@/stores/settings'
import { useUi } from '@/stores/ui'

// 照常過幾天：問幾天（撞在一起時先哪一類），過程一天一天顯示、可以停，最後列出停下的理由、沒去成的、錢的變化
const emit = defineEmits<{ close: [] }>()
const game = useGame()
const settings = useSettings()
const ui = useUi()

const days = ref(3)
const valid = computed(() => Number.isInteger(days.value) && days.value >= 1 && days.value <= ROUTINE_DAYS_MAX)
const clash = computed(() => {
  void game.view
  return valid.value && !running.value ? game.clashes(days.value) : { kinds: [], clashes: [] }
})
/** 沒選過、或上次選的不在這次撞到的裡面：先上課，再沒有就第一個 */
const DEFAULT_KIND = 'courses'
const first = computed({
  get() {
    const ids = clash.value.kinds.map((k) => k.id)
    if (!ids.length) return settings.routineFirst || DEFAULT_KIND
    return [settings.routineFirst, DEFAULT_KIND].find((id) => ids.includes(id)) ?? ids[0]!
  },
  set: (v: string) => void (settings.routineFirst = v),
})

const running = ref(false)
const day = ref(0)
const result = ref<RoutineResult | null>(null)
const failed = ref('')
const money = computed(() => game.moneyLines(result.value?.changes ?? []))
/** 沒去成的：同名的合起來 */
const missed = computed(() => {
  const n = new Map<string, number>()
  for (const x of result.value?.missed ?? []) n.set(x, (n.get(x) ?? 0) + 1)
  return [...n].map(([label, k]) => (k > 1 ? `${label} × ${k}` : label))
})

async function start() {
  if (!valid.value || game.busy) return
  if (!game.aiReady) return ui.notify('還沒設定 AI 服務')
  result.value = null
  failed.value = ''
  day.value = 0
  running.value = true
  const got = await game.routine(days.value, first.value, (n) => (day.value = n))
  running.value = false
  result.value = got.result ?? null
  failed.value = got.error ?? ''
}
</script>

<template>
  <Dialog title="照常過幾天" icon="clock" width="460px" @close="emit('close')">
    <div class="routine" data-testid="routine">
      <template v-if="running">
        <p class="progress" data-testid="routine-day"><span class="spinner" />第 {{ day }} 天（共 {{ days }} 天）</p>
        <button class="danger" @click="game.stop()"><GameIcon name="pause" :size="14" />停止</button>
      </template>
      <template v-else-if="result || failed">
        <p v-if="failed" class="warn-text" data-testid="routine-error">{{ failed }}</p>
        <template v-else-if="result">
          <p data-testid="routine-summary">過了 {{ result.days }} 天。</p>
          <p v-if="result.stopped" class="stop" data-testid="routine-stopped">{{ result.stopped === ROUTINE_STOPPED ? '你按了停止。' : result.stopped }}</p>
          <div v-if="missed.length" data-testid="routine-missed">
            <p class="small muted">沒去成的</p>
            <ul class="small"><li v-for="x in missed" :key="x">{{ x }}</li></ul>
          </div>
          <div v-if="money.length" data-testid="routine-money">
            <p class="small muted">錢的變化</p>
            <ul class="small"><li v-for="x in money" :key="x">{{ x }}</li></ul>
          </div>
        </template>
      </template>
      <form v-else class="form" @submit.prevent="start">
        <label class="lab">幾天（1–{{ ROUTINE_DAYS_MAX }}）<input v-model.number="days" type="number" min="1" :max="ROUTINE_DAYS_MAX" data-testid="routine-days" /></label>
        <fieldset v-if="clash.kinds.length" data-testid="routine-clash">
          <legend class="small">撞在一起時</legend>
          <label v-for="k in clash.kinds" :key="k.id" class="check"><input v-model="first" type="radio" name="first" :value="k.id" />先{{ k.name }}</label>
          <p class="small muted">例：{{ clash.clashes[0]!.steps.map((x) => x.label).join('、') }}（第 {{ clash.clashes[0]!.day }} 天）</p>
        </fieldset>
        <button class="primary" type="submit" :disabled="!valid || game.busy || !!game.pickHold" :title="game.pickHold || undefined">開始</button>
      </form>
    </div>
    <template v-if="result || failed" #footer><button class="primary" @click="emit('close')">好</button></template>
  </Dialog>
</template>

<style scoped>
.routine, .form { display: grid; gap: 10px; justify-items: start; }
fieldset { border: 1px solid var(--border); border-radius: 8px; padding: 6px 10px; display: grid; gap: 4px; min-width: 0; }
.progress { display: flex; gap: 8px; align-items: center; color: var(--accent); margin: 0; }
.spinner { width: 12px; height: 12px; border: 2px solid var(--accent); border-right-color: transparent; border-radius: 50%; animation: spin 0.8s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.stop { color: var(--warn); margin: 0; }
p { margin: 0; }
ul { margin: 2px 0 0; padding-left: 1.2em; }
</style>
