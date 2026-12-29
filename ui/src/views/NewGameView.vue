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
import { applyStart, pickList, startNumbers } from '@engine/world/start'
import SwitchList from '@/components/ui/SwitchList.vue'
import StoryPrefFields, { type StoryPrefs } from '@/components/ui/StoryPrefFields.vue'
import PlacePicker from '@/components/world/PlacePicker.vue'
import { useSettings } from '@/stores/settings'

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
const scenarios = options.filter((o) => o.scenario)
// 單選的組（option.group 是組的標題）：沒選過的照稱呼預設
const groups = [...new Set(options.flatMap((o) => (o.group ? [o.group] : [])))].map((title) => ({ title, members: options.filter((o) => o.group === title) }))
const picked = ref<Record<string, string>>({})
const groupValue = (g: (typeof groups)[number]) =>
  picked.value[g.title] ?? (g.members.find((o) => o.pronouns?.includes(pronouns.value)) ?? g.members.find((o) => !o.pronouns) ?? g.members[0]!).id
/** 選的劇本；空字串＝自己來 */
const scenario = ref('')
const checked = ref<Record<string, boolean>>({})
const picks = ref<Record<string, string[]>>(Object.fromEntries(options.filter((o) => o.picks).map((o) => [o.id, o.picks!.default ?? []])))
/** 劇本連帶勾選的項目（一層一層展開） */
const included = computed(() => {
  const on = new Set<string>()
  const add = (id: string) => {
    if (on.has(id)) return
    on.add(id)
    options.find((o) => o.id === id)?.includes?.forEach(add)
  }
  options.find((o) => o.id === scenario.value)?.includes?.forEach(add)
  return options.filter((o) => on.has(o.id))
})
/** 看得到的項目：自己來時列勾選項目（前提要先勾）；選了劇本只列它帶到、有東西要挑的 */
const visible = computed(() => {
  if (scenario.value) return included.value.filter((o) => o.picks)
  const on = new Set<string>()
  return options.filter((o) => {
    if (o.scenario || o.group || (o.needs && !on.has(o.needs))) return false
    if (checked.value[o.id]) on.add(o.id)
    return true
  })
})
const chosen = (id: string) => ({ id, ...(options.find((o) => o.id === id)?.picks ? { picks: picks.value[id] } : {}) })
const choices = computed(() => [
  ...groups.map((g) => ({ id: groupValue(g) })),
  ...(scenario.value
    ? [{ id: scenario.value }, ...visible.value.map((o) => chosen(o.id))]
    : visible.value.filter((o) => checked.value[o.id]).map((o) => chosen(o.id))),
])
const lists = Object.fromEntries(options.filter((o) => o.picks).map((o) => [o.id, pickList(w, o)]))
const textOf = (v: unknown) => (typeof v === 'string' ? v : '')

/** 目前勾法下的開局 */
const applied = computed(() => (start ? applyStart(w, choices.value) : start))
// 自己來才有的：改得了的數字（沒改過的照開局的）、故事從哪裡開始
const numbers = computed(() => (!scenario.value && applied.value ? startNumbers(applied.value) : []))
const typed = ref<Record<string, number | ''>>({})
const opening = ref('')
const extra = () => {
  if (scenario.value) return {}
  const edited = Object.fromEntries(numbers.value.flatMap((n) => (typeof typed.value[n.id] === 'number' ? [[n.id, typed.value[n.id] as number]] : [])))
  return { ...(Object.keys(edited).length ? { numbers: edited } : {}), ...(opening.value.trim() ? { opening: opening.value.trim() } : {}) }
}
/** 「這一局」的開關：改過的才記 */
const switches = game.defaultSwitches()
const switched = ref<Record<string, boolean>>({})
const prefs = ref<StoryPrefs>({ ...(useSettings().storyPrefs ?? { level: 'normal', wish: '', avoid: '' }) })
const backgroundOf = (s: typeof start) => (s ? descriptionOf(s.protagonist) : '')

// 部位一欄一個輸入框；世界資料寫好的（含描述裡有標籤的行）先填進去
const parts = ref<Partial<Record<BodyPartId, string>>>(start ? partsOf(start.protagonist) : {})
const background = ref(backgroundOf(start))
const locationTouched = ref(false)
function pickLocation(id?: string) {
  if (!id) return
  locationId.value = id
  locationTouched.value = true
}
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
    extra: extra(),
    switches: switched.value,
    prefs: prefs.value,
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
      <label v-for="g in groups" :key="g.title" class="lab">{{ g.title }}
        <select :value="groupValue(g)" data-testid="start-group" @change="picked[g.title] = ($event.target as HTMLSelectElement).value">
          <option v-for="o in g.members" :key="o.id" :value="o.id">{{ o.label }}</option>
        </select>
      </label>
      <div v-if="scenarios.length" class="cards" role="radiogroup" aria-label="劇本" data-testid="scenarios">
        <label class="card" :class="{ on: !scenario }" data-testid="scenario" data-id="">
          <input v-model="scenario" type="radio" value="" /><strong>自己來</strong><span class="muted small">自己決定身分與處境</span>
        </label>
        <label v-for="o in scenarios" :key="o.id" class="card" :class="{ on: scenario === o.id }" data-testid="scenario" :data-id="o.id">
          <input v-model="scenario" type="radio" :value="o.id" /><strong>{{ o.label }}</strong><span class="muted small">{{ o.scenario!.pitch }}</span>
        </label>
      </div>
      <div v-if="visible.length" class="options" data-testid="start-options">
        <div v-for="o in visible" :key="o.id" class="option" data-testid="start-option" :data-id="o.id">
          <label v-if="!scenario" class="check"><input v-model="checked[o.id]" type="checkbox" />{{ o.label }}<span v-if="o.hint" class="muted small">{{ o.hint }}</span></label>
          <fieldset v-if="o.picks && (scenario || checked[o.id]) && lists[o.id]?.length" class="picks">
            <legend class="small">{{ o.picks.title }}</legend>
            <label v-for="x in lists[o.id]" :key="x.id" class="pick small">
              <input v-model="picks[o.id]" type="checkbox" :value="x.id" />
              <span><strong>{{ x.name }}</strong> <span class="muted">{{ textOf(x.time) }}</span><br v-if="textOf(x.note)" /><span class="muted">{{ textOf(x.note) }}</span></span>
            </label>
          </fieldset>
        </div>
      </div>
      <div v-if="numbers.length" class="row">
        <label v-for="n in numbers" :key="n.id" class="lab">{{ n.label }}<input v-model.number="typed[n.id]" type="number" :min="n.min" :max="n.max" :placeholder="String(n.value)" :data-testid="`start-number-${n.id}`" /></label>
      </div>
      <label v-if="start && !scenario" class="lab">故事從哪裡開始（可以不寫）<input v-model="opening" maxlength="300" /></label>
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
      <details class="more" data-testid="more-start">
        <summary>更多（地點、時間{{ switches.length ? '、這一局' : '' }}）</summary>
        <div class="grid inner">
          <div class="lab">開局地點<PlacePicker :model-value="locationId" :places="locations" label="開局地點" @update:model-value="pickLocation" /></div>
          <div class="row">
            <label class="lab">第幾天<input v-model.number="day" type="number" min="1" class="num" /></label>
            <label class="lab">幾點<input v-model.number="hour" type="number" min="0" max="23" class="num" /></label>
          </div>
          <SwitchList :items="switches.map((x) => ({ ...x, on: switched[x.id] ?? x.on }))" @set="(id, on) => (switched[id] = on)" />
        </div>
      </details>
      <details class="more" data-testid="start-prefs">
        <summary>故事偏好（可以不改）</summary>
        <StoryPrefFields class="inner" :value="prefs" @change="(p: Partial<StoryPrefs>) => Object.assign(prefs, p)" />
      </details>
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
/* 窄畫面：同一列的欄位可以縮，輸入框不超出自己的格子 */
.row > .lab { min-width: 0; }
.row .grow > input, .row .grow > select { width: 100%; min-width: 0; }
textarea { width: 100%; resize: vertical; }
.options { display: grid; gap: 6px; }
.cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 8px; }
.card { display: flex; flex-direction: column; gap: 4px; padding: 8px 10px; border: 1px solid var(--border); border-radius: 10px; background: var(--panel); cursor: pointer; }
.card.on { border-color: var(--accent); box-shadow: var(--glow); }
.card input { position: absolute; opacity: 0; }
.card:focus-within { outline: 2px solid var(--accent-2); }
.option > .check { align-items: baseline; flex-wrap: wrap; }
fieldset.picks { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 6px 12px; margin: 6px 0 4px; padding: 6px 10px 10px; border: 1px solid var(--border); border-radius: 8px; min-width: 0; }
.pick { display: flex; gap: 6px; align-items: flex-start; cursor: pointer; }
.pick input { margin-top: 4px; }
.more summary { cursor: pointer; color: var(--muted); }
.inner { margin-top: 8px; }
</style>
