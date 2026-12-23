<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import GameIcon from '@/components/ui/GameIcon.vue'
import Hint from '@/components/ui/Hint.vue'
import { MINUTES_PER_DAY } from '@engine/core/types'
import { useWorld } from '@/stores/world'
import { useGame } from '@/stores/game'
import { useUi } from '@/stores/ui'
import { BODY_PARTS, type BodyPartId } from '@engine/core/state'
import { descriptionOf, partsOf } from '@engine/modules/core/people'
import { applyStart, pickList } from '@engine/world/start'

// 開新局：主角的名字、年齡、稱呼與外貌（分部位的文字欄，15 章），開局地點與時間
const world = useWorld()
const game = useGame()
const ui = useUi()
const w = world.world()
const start = w.start

const locations = Object.values(w.locations)
const name = ref(start?.protagonist.name ?? '')
const age = ref(start?.protagonist.age ?? 22)
const pronouns = ref(start?.protagonist.pronouns ?? '她')
const locationId = ref(start?.locationId ?? locations[0]?.id ?? '')
const day = ref(Math.floor((start?.time ?? 540) / MINUTES_PER_DAY) + 1)
const hour = ref(Math.floor(((start?.time ?? 540) % MINUTES_PER_DAY) / 60))

// 勾選項目（世界資料的 start.options）：勾了就把那一份疊在開局上；不認得任何一個項目是什麼
const options = start?.options ?? []
const checked = ref<Record<string, boolean>>({})
const picks = ref<Record<string, string[]>>(Object.fromEntries(options.filter((o) => o.picks).map((o) => [o.id, o.picks!.default ?? []])))
/** 看得到的項目：前提要先勾（依清單順序，前提的前提沒勾也一樣藏起來） */
const visible = computed(() => {
  const on = new Set<string>()
  return options.filter((o) => {
    if (o.needs && !on.has(o.needs)) return false
    if (checked.value[o.id]) on.add(o.id)
    return true
  })
})
const choices = computed(() => visible.value.filter((o) => checked.value[o.id]).map((o) => ({ id: o.id, ...(o.picks ? { picks: picks.value[o.id] } : {}) })))
const lists = Object.fromEntries(options.filter((o) => o.picks).map((o) => [o.id, pickList(w, o)]))
const textOf = (v: unknown) => (typeof v === 'string' ? v : '')

/** 目前勾法下的開局 */
const applied = computed(() => (options.length ? applyStart(w, choices.value) : start))
const backgroundOf = (s: typeof start) => (s ? descriptionOf(s.protagonist) : '')

// 部位一欄一個輸入框；世界資料寫好的（含描述裡有標籤的行）先填進去
const parts = ref<Partial<Record<BodyPartId, string>>>(start ? partsOf(start.protagonist) : {})
const background = ref(backgroundOf(start))
const locationTouched = ref(false)
// 背景、地點跟著勾的項目換；玩家改過、選過的不動
watch(applied, (next, prev) => {
  if (background.value === backgroundOf(prev)) background.value = backgroundOf(next)
  if (!locationTouched.value && next) locationId.value = next.locationId
})

const OUTSIDE = BODY_PARTS.filter((p) => p.group === 'overall')
const MORE = BODY_PARTS.filter((p) => p.group === 'part' && !p.intimate)
const INTIMATE = BODY_PARTS.filter((p) => p.intimate)

const error = ref('')
const autoStart = ref(game.aiReady)

function cancel() {
  ui.screen = game.session ? 'game' : 'home'
}

async function start_() {
  error.value = ''
  if (!name.value.trim()) {
    error.value = '請填主角的名字'
    return
  }
  const filled = Object.fromEntries(Object.entries(parts.value).filter(([, v]) => v?.trim()).map(([k, v]) => [k, v!.trim()]))
  const err = game.newGame({
    name: name.value.trim(),
    age: Number(age.value),
    pronouns: pronouns.value.trim() || '她',
    description: background.value,
    ...(Object.keys(filled).length ? { parts: filled } : {}),
    choices: choices.value,
    locationId: locationId.value,
    time: (Math.max(1, day.value) - 1) * MINUTES_PER_DAY + Math.min(23, Math.max(0, hour.value)) * 60,
  })
  if (err) {
    error.value = err
    return
  }
  ui.screen = 'game'
  if (autoStart.value && game.aiReady) await game.send('')
}
</script>

<template>
  <div class="page"><div class="page-inner narrow">
    <header class="page-head"><h2><GameIcon name="sparkles" :size="20" />新的故事</h2></header>
    <p class="muted small">{{ w.meta.name }}：{{ w.meta.description }}</p>
    <div class="grid">
      <div class="row">
        <label class="lab grow">名字<input v-model="name" /></label>
        <label class="lab">年齡<input v-model.number="age" type="number" min="18" max="99" class="num" /></label>
        <label class="lab">稱呼<select v-model="pronouns"><option>她</option><option>他</option><option>祂</option></select></label>
      </div>
      <div v-if="options.length" class="options" data-testid="start-options">
        <div v-for="o in visible" :key="o.id" class="option" data-testid="start-option" :data-id="o.id">
          <label class="check"><input v-model="checked[o.id]" type="checkbox" />{{ o.label }}<span v-if="o.hint" class="muted small">{{ o.hint }}</span></label>
          <fieldset v-if="o.picks && checked[o.id] && lists[o.id]?.length" class="picks">
            <legend class="small">{{ o.picks.title }}</legend>
            <label v-for="x in lists[o.id]" :key="x.id" class="pick small">
              <input v-model="picks[o.id]" type="checkbox" :value="x.id" />
              <span><strong>{{ x.name }}</strong> <span class="muted">{{ textOf(x.time) }}</span><br v-if="textOf(x.note)" /><span class="muted">{{ textOf(x.note) }}</span></span>
            </label>
          </fieldset>
        </div>
      </div>
      <label v-for="p in OUTSIDE" :key="p.id" class="lab">{{ p.name }}<input v-model="parts[p.id]" :placeholder="p.hint" maxlength="300" /></label>
      <details class="more" data-testid="more-parts">
        <summary>更多部位</summary>
        <div class="grid inner">
          <label v-for="p in MORE" :key="p.id" class="lab">{{ p.name }}<input v-model="parts[p.id]" :placeholder="p.hint" maxlength="300" /></label>
          <details class="more" data-testid="intimate-parts">
            <summary>私密（{{ INTIMATE.length }} 欄）</summary>
            <div class="grid inner">
              <label v-for="p in INTIMATE" :key="p.id" class="lab">{{ p.name }}<input v-model="parts[p.id]" :placeholder="p.hint" maxlength="300" /></label>
            </div>
          </details>
        </div>
      </details>
      <label class="lab">背景與其他<textarea v-model="background" rows="5" placeholder="來歷、處境、個性、為什麼會在這座城市" /></label>
      <div class="row">
        <label class="lab grow">開局地點<select v-model="locationId" @change="locationTouched = true"><option v-for="l in locations" :key="l.id" :value="l.id">{{ l.name }}</option></select></label>
        <label class="lab">第幾天<input v-model.number="day" type="number" min="1" class="num" /></label>
        <label class="lab">幾點<input v-model.number="hour" type="number" min="0" max="23" class="num" /></label>
      </div>
      <label class="check small"><input v-model="autoStart" type="checkbox" :disabled="!game.aiReady" />開局後直接寫出第一段
        <Hint :text="game.aiReady ? '不勾的話，進入遊戲後自己輸入第一個行動。' : '還沒設定 AI 服務，進入遊戲後再設定。'" />
      </label>
    </div>
    <footer class="page-foot">
      <span v-if="error" class="warn-text small grow">{{ error }}</span>
      <button class="ghost" @click="cancel()">取消</button>
      <button class="primary" @click="start_"><GameIcon name="play" :size="15" />開始</button>
    </footer>
  </div></div>
</template>

<style scoped>
.grid { gap: 10px; }
.num { width: 80px; }
textarea { width: 100%; resize: vertical; }
.options { display: grid; gap: 6px; }
.option > .check { align-items: baseline; flex-wrap: wrap; }
fieldset.picks { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 6px 12px; margin: 6px 0 4px; padding: 6px 10px 10px; border: 1px solid var(--border); border-radius: 8px; min-width: 0; }
.pick { display: flex; gap: 6px; align-items: flex-start; cursor: pointer; }
.pick input { margin-top: 4px; }
.more summary { cursor: pointer; color: var(--muted); }
.inner { margin-top: 8px; }
</style>
