<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import Dialog from '../ui/Dialog.vue'
import GameIcon from '../ui/GameIcon.vue'
import PanelSections from '../game/PanelSections.vue'
import TabBar from '../ui/TabBar.vue'
import EditableList from '../ui/EditableList.vue'
import EditToggle from '../ui/EditToggle.vue'
import PortraitFigure from '../game/PortraitFigure.vue'
import PlacePicker from '../world/PlacePicker.vue'
import ScheduleEditor from '../world/ScheduleEditor.vue'
import type { PlaceLike } from '@engine/world/places'
import { locationName, personRoutine } from '@engine/pipeline/session'
import { presentNpcIds } from '@engine/pipeline/context'
import { personTabs } from '@engine/pipeline/panels'
import { useGame } from '@/stores/game'
import { useUi } from '@/stores/ui'
import { activeFacts, personActive } from '@engine/modules/core/people'
import { DEFAULT_DAY_PARTS, formatMemoryDay, formatMemoryTime, weekdayNames } from '@engine/world/calendar'
import type { GameTime } from '@engine/core/types'
import type { NpcFact, ScheduleSlot } from '@engine/core/state'

// 人物（主角以外；主角有自己的主角頁）：形象圖與敘事記下的資料。數值以外的一切交給敘事。
const props = defineProps<{ id?: string }>()
const emit = defineEmits<{ close: [] }>()
const game = useGame()
const ui = useUi()
const sel = ref(props.id ?? '')

// 狀態物件本身不換（引擎直接改它），淺複製一份，tick 變了下游的 computed 才會重算
const st = computed(() => (game.view ? { ...game.view.state } : undefined))
const people = computed(() => {
  const s = st.value
  if (!s) return []
  return Object.values(s.npcs).filter((n) => !isRemoved(n.id)).map((n) => ({ id: n.id, label: game.personName(n.id) }))
})
// 移除過的人不在清單裡，收在下面的「已移除」
const isRemoved = (id: string) => {
  const v = game.view
  return !!v && !!v.state.npcs[id] && !personActive({ state: v.state, world: v.world }, id)
}
const removedList = computed(() => Object.values(st.value?.npcs ?? {}).filter((n) => isRemoved(n.id)).map((n) => ({ id: n.id, label: game.personName(n.id) })))
// 沒指定看誰：先看在場的，再來是認識的第一個
if (!sel.value) sel.value = (game.session ? presentNpcIds(game.session)[0] : undefined) ?? people.value[0]?.id ?? ''
const info = computed(() => {
  const s = st.value
  if (!s) return null
  const n = s.npcs[sel.value]
  const def = game.view!.world.characters[sel.value]
  if (!n && !def) return null
  return {
    name: n?.name ?? def!.name,
    age: n?.age ?? def!.age,
    sub: n?.origin === 'narrative' ? '在故事中登場' : '世界書角色',
    description: n?.description || def?.description || '',
    facts: n?.facts ?? [],
    tags: def?.tags ?? [],
    seen: n?.lastSeenTurn,
    seenTime: n?.lastSeenTime,
  }
})
const byImportance = (a: NpcFact, b: NpcFact) => b.importance - a.importance || b.turn - a.turn
const activeList = computed(() => (info.value ? [...activeFacts({ facts: info.value.facts })].sort(byImportance) : []))
const pastList = computed(() => (info.value?.facts ?? []).filter((f) => f.supersededBy).sort((a, b) => b.turn - a.turn))
const calendar = computed(() => game.view?.world.calendar)
// 一起出現過的回合紀要
const aliases = computed(() => {
  void game.view
  return game.personAliases(sel.value)
})
const records = computed(() => (st.value?.records ?? []).filter((r) => r.characters.some((c) => c.id === sel.value)).slice(-6).reverse())

// 模組的人物頁（ADR 0030，scope person）：接在既有內容之後，每個面板一個小標題
const ptabs = computed(() => {
  const s = game.session
  void game.view
  return s ? personTabs(s, sel.value) : []
})
const ptab = ref('')
const pcur = computed(() => ptabs.value.find((t) => t.tab.id === ptab.value) ?? ptabs.value[0])

// ---- 作息（ADR 0077、0078）----

const routine = computed(() => {
  const s = game.session
  void game.view
  return s && info.value ? personRoutine(s, sel.value) : { schedule: [] as ScheduleSlot[] }
})
const dayNames = computed(() => weekdayNames(calendar.value))
const dayParts = computed(() => game.view?.world.dayParts ?? DEFAULT_DAY_PARTS)
const placeName = (id: string) => (game.session ? locationName(game.session, id) : id)
// 可以選的地點：地圖上的，加上作息裡已經寫著的
const places = computed(() => {
  const defs = game.session?.world.locations ?? {}
  const list: PlaceLike[] = game.map.map((n) => ({ id: n.id, name: n.name, parentId: n.parentId, tags: n.tags, aliases: defs[n.id]?.aliases }))
  const known = new Set(list.map((p) => p.id))
  for (const id of [routine.value.locationId, ...routine.value.schedule.map((x) => x.locationId)]) {
    if (id && !known.has(id)) {
      known.add(id)
      list.push({ id, name: placeName(id) })
    }
  }
  return list
})
const slotWhen = (x: ScheduleSlot) => {
  const days = x.days?.map((d) => dayNames.value[d]).join('、') || '每天'
  const parts = x.parts?.map((id) => dayParts.value.find((p) => p.id === id)?.name ?? id).join('、') || '整天'
  return `${days} · ${parts}`
}

// ---- 直接改（ADR 0046）：能不能改、為什麼不能一律由引擎回傳 ----

const removed = computed(() => isRemoved(sel.value))
const canEdit = computed(() => !removed.value && !!info.value)
const editing = ref(false)
const removing = ref(false)
const formError = ref('')
const removeError = ref('')

/** 表單的來源：畫面上看到的值 */
const source = computed(() => ({
  name: info.value?.name ?? '',
  age: String(info.value?.age ?? ''),
  description: info.value?.description ?? '',
  aliases: aliases.value.join('、'),
  home: routine.value.locationId ?? '',
  // 存成字串，和其他欄位一樣比較有沒有改
  schedule: JSON.stringify(routine.value.schedule),
}))
type Field = 'name' | 'age' | 'description' | 'aliases' | 'home' | 'schedule'
const FIELDS: Field[] = ['name', 'age', 'description', 'aliases', 'home', 'schedule']
const form = reactive({ ...source.value })
let base = { ...source.value }
function resetForm() {
  Object.assign(form, source.value)
  base = { ...source.value }
}
// 資料變了（剛存完、這一輪剛結束）：玩家沒動過的欄位跟著換
watch(source, (next) => {
  for (const k of FIELDS) {
    if (String(form[k]) === base[k]) form[k] = next[k]
    base[k] = next[k]
  }
})
watch(sel, () => {
  editing.value = false
  removing.value = false
})
watch(editing, () => {
  resetForm()
  removing.value = false
  formError.value = ''
  removeError.value = ''
})

function saveForm() {
  const changed: Record<string, unknown> = {}
  for (const k of FIELDS) {
    const v = String(form[k] ?? '')
    if (v === base[k] || k === 'home' || k === 'schedule') continue
    changed[k] = k === 'aliases' ? v.split(/[、,，\n]/).map((x) => x.trim()).filter(Boolean) : v
  }
  // 作息整份取代，和常駐地點一起送
  if (form.home !== base.home || form.schedule !== base.schedule) Object.assign(changed, { schedule: JSON.parse(form.schedule), locationId: form.home })
  const why = game.instant({ type: 'edit_person', params: { npcId: sel.value, ...changed } })
  formError.value = why ?? ''
  if (why === null) resetForm()
}
const saveNote = (factId: string | undefined, text: string) => game.instant({ type: 'edit_note', params: { npcId: sel.value, ...(factId === undefined ? {} : { factId }), text } })
/** 主角知不知道這一條（ADR 0080） */
function setSecret(f: NpcFact, secret: boolean) {
  const why = game.instant({ type: 'edit_note', params: { npcId: sel.value, factId: f.id, text: f.text, secret } })
  if (why) ui.notify(why)
}
const deleteNote = (factId: string) => game.instant({ type: 'delete_note', params: { npcId: sel.value, factId } })
function removePerson() {
  const why = game.instant({ type: 'remove_person', params: { npcId: sel.value } })
  removeError.value = why ?? ''
  if (why === null) sel.value = people.value[0]?.id ?? ''
}
function restorePerson(npcId: string) {
  const why = game.instant({ type: 'restore_person', params: { npcId } })
  if (why !== null) ui.notify(why)
}
</script>

<template>
  <Dialog title="人物" icon="users" width="820px" @close="emit('close')">
    <div class="layout">
      <div class="side">
        <ul class="people">
          <li v-for="p in people" :key="p.id" :class="{ active: sel === p.id }" @click="sel = p.id">{{ p.label }}</li>
        </ul>
        <details v-if="removedList.length" class="removed small" data-testid="removed-people">
          <summary>已移除（{{ removedList.length }}）</summary>
          <ul>
            <li v-for="p in removedList" :key="p.id">
              <button class="link" @click="sel = p.id">{{ p.label }}</button>
              <button class="ghost small" :disabled="game.busy" @click="restorePerson(p.id)">恢復</button>
            </li>
          </ul>
        </details>
      </div>
      <div v-if="info" class="detail">
        <PortraitFigure :key="sel" :id="sel" :name="info.name" />
        <div class="text">
          <div class="title">
            <h3>{{ info.name }} <span class="muted small">{{ info.age }} 歲 · {{ info.sub }}</span></h3>
            <EditToggle v-if="canEdit" v-model="editing" />
          </div>
          <p v-if="removed" class="small warn-text" data-testid="person-removed">這個人已經移除了。<button class="ghost small" :disabled="game.busy" @click="restorePerson(sel)">恢復</button></p>
          <form v-if="editing && canEdit" class="pform" data-testid="person-form" novalidate @submit.prevent="saveForm">
            <p class="small muted">改了立刻生效，不花一輪；重生成、回到這一輪之前都還在。之後的正文寫到新的發展時，AI 會接著更新。</p>
            <div class="pair">
              <label class="lab">名字<input v-model="form.name" maxlength="40" /></label>
              <label class="lab">年齡<input v-model="form.age" type="number" min="18" /></label>
            </div>
            <label class="lab">描述<textarea v-model="form.description" rows="4" maxlength="600" /></label>
            <label class="lab">其他稱呼（頓號或逗號分開）<input v-model="form.aliases" /></label>
            <div class="lab" data-testid="routine-edit">
              <div class="lab" data-testid="routine-home">常駐地點（作息沒寫到的時間在這裡）<PlacePicker :model-value="form.home || undefined" :places="places" label="常駐地點" empty="不固定" @update:model-value="form.home = $event ?? ''" /></div>
              <span>作息（都不勾＝每天、整天；由上到下第一段符合的算數）</span>
              <ScheduleEditor :model-value="JSON.parse(form.schedule)" :places="places" :day-names="dayNames" :day-parts="dayParts" :first="form.home" @update:model-value="form.schedule = JSON.stringify($event)" />
            </div>
            <div class="row">
              <button class="small primary" type="submit" :disabled="game.busy">儲存</button>
              <span v-if="formError" class="small warn-text" data-testid="person-error">{{ formError }}</span>
            </div>
          </form>
          <p v-if="!editing && aliases.length" class="small muted aliases" data-testid="person-aliases">又叫：{{ aliases.join('、') }}</p>
          <div v-if="info.tags.length" class="row"><span v-for="t in info.tags" :key="t" class="chip small">{{ t }}</span></div>
          <p v-if="!editing" class="desc">{{ info.description || '（還沒有描述）' }}</p>
          <p v-if="info.seenTime !== undefined || info.seen !== undefined" class="small muted seen" data-testid="npc-seen">最後出現：{{ info.seenTime !== undefined ? formatMemoryTime(calendar, info.seenTime) : `第 ${info.seen} 輪` }}</p>
          <section v-if="!(editing && canEdit)" data-testid="person-routine">
            <h4>作息</h4>
            <p class="small routine">現在平常在：{{ routine.now ? placeName(routine.now) : '不固定' }}<br />常駐地點：{{ routine.locationId ? placeName(routine.locationId) : '不固定' }}</p>
            <ul v-if="routine.schedule.length" class="notes small">
              <li v-for="(x, i) in routine.schedule" :key="i">{{ slotWhen(x) }}：{{ placeName(x.locationId) }}</li>
            </ul>
            <p v-else class="small muted">沒有固定作息</p>
          </section>
          <template v-if="activeList.length || pastList.length || editing">
            <h4>記得的事</h4>
            <EditableList class="facts small" data-testid="npc-facts" :items="activeList" :editing="editing" :busy="game.busy" :save="saveNote" :remove="deleteNote" item-testid="npc-fact">
              <template #default="{ item }">
                <span class="imp" :class="`imp${item.importance >= 5 ? 2 : item.importance === 4 ? 1 : 0}`" aria-hidden="true"></span>
                <span class="ftext"><span v-if="item.secret && !editing" class="chip tag secret" data-testid="note-secret">主角不知道</span>{{ item.text }}<span v-if="item.time !== undefined" class="muted"> {{ formatMemoryDay(calendar, item.time) }}</span><span v-if="item.mergedFrom?.length" class="muted">（整理過）</span>
                  <label v-if="editing" class="check secret-edit"><input type="checkbox" :checked="!!item.secret" :disabled="game.busy" data-testid="note-secret-edit" @change="setSecret(item, ($event.target as HTMLInputElement).checked)" />主角不知道</label></span>
              </template>
            </EditableList>
            <details v-if="pastList.length" class="past small" data-testid="npc-facts-past">
              <summary>已經不成立的（{{ pastList.length }}）</summary>
              <ul class="facts">
                <li v-for="f in pastList" :key="f.id" class="old">
                  <span class="imp imp0" aria-hidden="true"></span>
                  <span class="ftext">{{ f.text }}<span v-if="f.time !== undefined"> {{ formatMemoryDay(calendar, f.time) }}</span></span>
                </li>
              </ul>
            </details>
          </template>
          <template v-if="records.length">
            <h4>最近的交集</h4>
            <ul class="notes small"><li v-for="r in records" :key="r.id">第 {{ r.turn }} 輪：{{ r.narrativeLine || r.text }}</li></ul>
          </template>
          <TabBar v-if="ptabs.length > 1" :tabs="ptabs.map((t) => ({ ...t.tab, badge: t.badge }))" :model-value="pcur?.tab.id ?? ''" testid="person-tabs" @update:model-value="ptab = $event" />
          <section v-for="p in pcur?.panels ?? []" :key="p.id" class="ppanel" data-testid="person-panel" :data-id="p.id">
            <h4>{{ p.title }}</h4>
            <PanelSections :sections="p.sections" :editing="editing" />
          </section>
          <div v-if="editing && canEdit" class="danger-zone">
            <button v-if="!removing" class="ghost small danger" data-testid="person-remove" :disabled="game.busy" @click="removing = true; removeError = ''"><GameIcon name="userX" :size="14" />移除這個人</button>
            <template v-else>
              <p class="small">之後的故事不再有他。合約、欠款、紀要都留著，隨時可以恢復。</p>
              <div class="row">
                <button class="small danger" data-testid="person-remove-confirm" :disabled="game.busy" @click="removePerson">確定移除</button>
                <button class="small ghost" @click="removing = false">取消</button>
              </div>
              <p v-if="removeError" class="small warn-text" data-testid="person-remove-error">{{ removeError }}</p>
            </template>
          </div>
        </div>
      </div>
      <p v-else class="muted">{{ sel ? '這個人還沒有資料。' : '還沒認識任何人。' }}</p>
    </div>
  </Dialog>
</template>

<style scoped>
.layout { display: grid; grid-template-columns: 150px minmax(0, 1fr); gap: 14px; }
.side { border-right: 1px solid var(--border); min-width: 0; }
.people { list-style: none; margin: 0; padding: 0; }
.removed { margin-top: 10px; color: var(--muted); }
.removed summary { cursor: pointer; }
.removed ul { list-style: none; margin: 4px 0 0; padding: 0 6px 0 0; }
.removed li { display: flex; gap: 4px; align-items: center; justify-content: space-between; margin: 2px 0; }
.link { border: none; background: none; padding: 0 4px; white-space: normal; text-align: left; color: var(--muted); }
.title { display: flex; align-items: baseline; gap: 8px; justify-content: space-between; }
.pform { display: grid; gap: 8px; margin-bottom: 10px; }
.pform p { margin: 0; }
.pair { display: grid; grid-template-columns: minmax(0, 1fr) 90px; gap: 8px; }
.pair input { width: 100%; }
.danger-zone { margin-top: 18px; padding-top: 10px; border-top: 1px solid var(--border); }
.people li { padding: 6px 8px; cursor: pointer; border-radius: 6px; }
.people li:hover { background: #ffffff08; }
.people li.active { color: var(--accent); background: #ff5fa21c; }
.detail { display: grid; grid-template-columns: 220px minmax(0, 1fr); gap: 16px; }
.text h3 { margin: 0 0 8px; }
.aliases { margin: 0 0 6px; }
.text h4 { margin: 14px 0 4px; color: var(--accent-2); font-size: var(--fs-sm); }
.desc { white-space: pre-wrap; line-height: 1.8; }
.seen { margin: 0 0 6px; }
.routine { margin: 0 0 4px; line-height: 1.7; }
[data-testid="person-routine"] { margin-bottom: 12px; }
.facts { list-style: none; margin: 0; padding: 0; line-height: 1.7; }
.facts li { display: flex; gap: 6px; align-items: baseline; }
.facts .ftext { min-width: 0; overflow-wrap: anywhere; white-space: pre-wrap; }
.facts .imp { flex: none; display: inline-flex; gap: 2px; width: 14px; }
.facts .imp1::before, .facts .imp2::before, .facts .imp2::after { content: ''; width: 5px; height: 5px; border-radius: 50%; background: var(--accent); }
.facts .ftext > span { margin-left: 0.4em; }
.facts .ftext > .secret { margin: 0 0.4em 0 0; }
.facts .secret-edit { display: flex; width: fit-content; margin: 0; color: var(--muted); }
.facts .old { color: var(--muted); text-decoration: line-through; }
.past { margin-top: 6px; }
.past summary { cursor: pointer; color: var(--muted); }
.notes { margin: 0; padding-left: 1.2em; line-height: 1.7; }
@media (max-width: 720px) {
  .layout, .detail { grid-template-columns: 1fr; }
  .side { border: none; }
  .people { display: flex; flex-wrap: wrap; }
}
</style>
