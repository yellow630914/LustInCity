<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import GameIcon from '@/components/ui/GameIcon.vue'
import PlacePicker from './PlacePicker.vue'
import PlaceTree from './PlaceTree.vue'
import { placeIndex } from '@engine/world/places'
import type { LocationDef } from '@engine/world/types'
import { useWorld } from '@/stores/world'
import { useGame } from '@/stores/game'
import { useUi } from '@/stores/ui'

// 世界書的「地點」頁：左邊是地點的樹與搜尋，右邊新增、修改一個地點。修改寫進「玩家修改」（ADR 0085）
const world = useWorld()
const game = useGame()
const ui = useUi()
const emit = defineEmits<{ dirty: [] }>()

const places = computed(() => Object.values(world.merged.locations))
const index = computed(() => placeIndex(places.value))
const people = computed(() => Object.values(world.merged.characters))
const nameOf = (id: string) => index.value.get(id)?.name ?? id
const marks = computed(() => Object.fromEntries(world.overrides.locations.map((l) => [l.id, world.isOwnLocation(l.id) ? '新增' : '改'])))

const draft = ref<LocationDef | null>(null)
const aliases = ref('')
const tags = ref('')
const level = ref<number | ''>('')
const error = ref('')
const editor = ref<HTMLElement>()
const root = ref<HTMLElement>()
/** 還沒存過的新地點 */
const fresh = computed(() => !!draft.value && !index.value.get(draft.value.id))
const inside = computed(() => (draft.value ? index.value.inside(draft.value.id) : []))
const self = computed(() => (draft.value ? index.value.within(draft.value.id) : new Set<string>()))
const me = computed(() => new Set(draft.value ? [draft.value.id] : []))
/** 別的地點寫了通往這裡（連結是雙向的，在那邊改） */
const from = computed(() => (draft.value ? places.value.flatMap((p) => (p.id === draft.value!.id ? [] : (p.links ?? []).filter((l) => l.to === draft.value!.id).map((l) => ({ id: p.id, minutes: l.minutes })))) : []))

function edit(l: LocationDef) {
  draft.value = JSON.parse(JSON.stringify(l)) as LocationDef
  aliases.value = (l.aliases ?? []).join('、')
  tags.value = (l.tags ?? []).join('、')
  level.value = l.level ?? ''
  error.value = ''
  // 手機：樹在上、編輯在下，點了之後捲過去
  if (window.matchMedia('(max-width: 720px)').matches) void nextTick(() => editor.value?.scrollIntoView({ block: 'start' }))
}
function pick(id: string) {
  const l = world.merged.locations[id]
  if (l) edit(l)
}
function add(parentId?: string) {
  edit({ id: world.newLocationId(), name: '', description: '', ...(parentId ? { parentId, links: [{ to: parentId, minutes: 1 }] } : {}) })
}
/** 換上層：原本通往舊上層的路改成通往新的 */
function setParent(id?: string) {
  const d = draft.value
  if (!d) return
  const old = d.parentId
  if (id) d.parentId = id
  else delete d.parentId
  const links = d.links ?? []
  const way = old ? links.find((l) => l.to === old) : undefined
  if (way && id && !links.some((l) => l.to === id)) way.to = id
  else if (id && !links.length) d.links = [{ to: id, minutes: 1 }]
}
const addLink = () => (draft.value!.links ??= []).push({ to: '', minutes: 10 })
function setVia(i: number, v: string) {
  const l = draft.value!.links![i]!
  if (v.trim()) l.via = v.trim().slice(0, 20)
  else delete l.via
}

const words = (s: string) => [...new Set(s.split(/[、,，\n]/).map((x) => x.trim()).filter(Boolean))]
function save() {
  if (!draft.value) return
  const raw: LocationDef = { ...draft.value, aliases: words(aliases.value), tags: words(tags.value) }
  if (level.value === '') delete raw.level
  else raw.level = level.value
  const why = world.saveLocation(raw)
  if (why) {
    error.value = why
    return
  }
  edit(world.merged.locations[raw.id]!)
  emit('dirty')
  ui.notify('已儲存地點')
}
function remove() {
  const d = draft.value
  if (!d) return
  if (inside.value.length) error.value = `裡面還有 ${inside.value.length} 個地點，先把它們移走或刪掉`
  else if (game.session?.state.locationId === d.id) error.value = '進行中的遊戲，主角就在這裡，先離開再刪'
  else if (confirm(`刪掉「${d.name}」？這是你自己加的，刪了就沒有了。`)) {
    world.resetLocation(d.id)
    draft.value = null
    emit('dirty')
  }
}
function restore() {
  const id = draft.value!.id
  world.resetLocation(id)
  emit('dirty')
  pick(id)
}
</script>

<template>
  <section ref="root" class="split">
    <div class="side">
      <div class="row"><span class="grow muted small">{{ places.length }} 個地點</span><button class="ghost small" title="新增地點" data-testid="place-new" @click="add()"><GameIcon name="plus" :size="14" />新增</button></div>
      <PlaceTree :places="places" :selected="draft?.id" :marks="marks" @pick="pick" />
    </div>

    <div ref="editor" class="editor">
      <div v-if="draft" :key="draft.id" class="grid" data-testid="place-form">
        <button class="ghost small back" @click="root?.scrollIntoView({ block: 'start' })"><GameIcon name="undo" :size="14" />回清單</button>
        <div class="row wrap">
          <label class="lab grow name-field">名稱<input v-model="draft.name" maxlength="40" /></label>
          <label class="lab">樓層<input v-model.number="level" type="number" step="1" class="num" placeholder="可不填" /></label>
        </div>
        <div class="lab">在哪裡面<PlacePicker :model-value="draft.parentId" :places="places" :exclude="self" label="在哪裡面" empty="最外層" @update:model-value="setParent" /></div>
        <label class="lab">描述<textarea v-model="draft.description" rows="5" /></label>
        <label class="lab">別名（正文裡的其他叫法，頓號或逗號分開）<input v-model="aliases" data-testid="loc-aliases" /></label>
        <label class="lab">標籤（這是什麼地方，頓號或逗號分開）<input v-model="tags" /></label>
        <label class="lab">誰的住處
          <select :value="draft.homeOf ?? ''" @change="draft.homeOf = ($event.target as HTMLSelectElement).value || undefined">
            <option value="">不是誰的家</option>
            <option v-if="draft.homeOf && !people.some((c) => c.id === draft!.homeOf)" :value="draft.homeOf">{{ draft.homeOf }}</option>
            <option v-for="c in people" :key="c.id" :value="c.id">{{ c.name }}</option>
          </select>
        </label>
        <div class="lab">通往（兩邊都能走，寫一邊就好；沒有路的話過去算 15 分鐘）
          <div v-for="(l, i) in draft.links ?? []" :key="i" class="link">
            <PlacePicker :model-value="l.to || undefined" :places="places" :exclude="me" :label="`通往第 ${i + 1} 個`" @update:model-value="l.to = $event ?? ''" />
            <div class="row">
              <input v-model.number="l.minutes" type="number" min="1" class="num" :aria-label="`通往第 ${i + 1} 個的分鐘`" />分
              <input :value="l.via ?? ''" class="grow via" maxlength="20" placeholder="怎麼去（可不填，例：電梯）" :aria-label="`通往第 ${i + 1} 個的交通方式`" @input="setVia(i, ($event.target as HTMLInputElement).value)" />
              <button type="button" class="ghost small danger" :title="`刪掉通往第 ${i + 1} 個`" @click="draft.links!.splice(i, 1)"><GameIcon name="trash" :size="14" /></button>
            </div>
          </div>
          <div class="row"><button type="button" class="ghost small" @click="addLink"><GameIcon name="plus" :size="14" />加一條路</button></div>
          <p v-if="from.length" class="muted small way">從這些地方也過得來：{{ from.slice(0, 20).map((x) => `${nameOf(x.id)}（${x.minutes} 分）`).join('、') }}{{ from.length > 20 ? `…共 ${from.length} 個` : '' }}</p>
        </div>
        <div v-if="!fresh" class="lab">裡面
          <div class="row wrap">
            <button v-for="p in inside.slice(0, 30)" :key="p.id" type="button" class="chip" @click="pick(p.id)">{{ p.name }}</button>
            <span v-if="inside.length > 30" class="muted small">…共 {{ inside.length }} 個</span>
            <button type="button" class="ghost small" data-testid="place-new-inside" @click="add(draft.id)"><GameIcon name="plus" :size="14" />在這裡面新增</button>
          </div>
        </div>
        <div class="row wrap">
          <span v-if="error" class="warn-text small" data-testid="place-error">{{ error }}</span>
          <span class="grow" />
          <button v-if="fresh" class="ghost" @click="draft = null">取消</button>
          <button v-else-if="world.isOwnLocation(draft.id)" class="ghost danger" data-testid="place-remove" @click="remove"><GameIcon name="trash" :size="14" />刪除</button>
          <button v-else-if="world.isOverridden('locations', draft.id)" class="ghost" data-testid="place-restore" @click="restore"><GameIcon name="undo" :size="14" />還原</button>
          <button class="primary" data-testid="place-save" @click="save"><GameIcon name="check" :size="14" />儲存</button>
        </div>
        <p class="muted small">離開這個畫面後，進行中的遊戲就用新的。</p>
      </div>
      <p v-else class="muted">選一個地點來檢視或修改，或新增。</p>
    </div>
  </section>
</template>

<style scoped>
.split { display: grid; grid-template-columns: 300px minmax(0, 1fr); gap: 14px; min-height: 420px; }
.side { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.editor { min-width: 0; }
.grid { gap: 10px; align-content: start; }
.grid textarea { width: 100%; resize: vertical; }
.wrap { flex-wrap: wrap; }
.num { width: 90px; }
.name-field { min-width: 10em; }
.name-field input { width: 100%; }
.link { display: grid; gap: 6px; padding: 8px; border: 1px solid var(--border); border-radius: var(--radius); }
.via { min-width: 0; }
.way { margin: 0; }
.chip { cursor: pointer; }
.back { display: none; justify-self: start; }
@media (max-width: 720px) {
  .split { grid-template-columns: minmax(0, 1fr); }
  .side { --tree-height: 45vh; }
  .back { display: inline-flex; }
}
</style>
