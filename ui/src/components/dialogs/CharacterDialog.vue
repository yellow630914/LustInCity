<script setup lang="ts">
import { computed, ref, watchEffect } from 'vue'
import Dialog from '../ui/Dialog.vue'
import GameIcon from '../ui/GameIcon.vue'
import PanelSections from '../game/PanelSections.vue'
import TabBar from '../ui/TabBar.vue'
import { personTabs } from '@engine/pipeline/panels'
import { portraitKey, useGallery } from '@/stores/gallery'
import { useGame } from '@/stores/game'
import { useImageSettings } from '@/stores/image'
import { useUi } from '@/stores/ui'
import { activeFacts } from '@engine/modules/core/people'
import { formatDay, formatWorldTime } from '@engine/world/calendar'
import type { GameTime } from '@engine/core/types'
import type { NpcFact } from '@engine/core/state'

// 人物：形象圖（生成、上傳、刪除）與敘事記下的資料。數值以外的一切交給敘事。
const props = withDefaults(defineProps<{ id?: string }>(), { id: 'pc' })
const emit = defineEmits<{ close: [] }>()
const game = useGame()
const gallery = useGallery()
const image = useImageSettings()
const ui = useUi()
const sel = ref(props.id)

// 狀態物件本身不換（引擎直接改它），淺複製一份，tick 變了下游的 computed 才會重算
const st = computed(() => (game.view ? { ...game.view.state } : undefined))
const people = computed(() => {
  const s = st.value
  if (!s) return []
  return [{ id: 'pc', name: s.protagonist.name }, ...Object.values(s.npcs).map((n) => ({ id: n.id, name: n.name }))].map((p) => ({ ...p, label: p.id === 'pc' ? p.name : game.personName(p.id) }))
})
const info = computed(() => {
  const s = st.value
  if (!s) return null
  if (sel.value === 'pc') {
    const p = s.protagonist
    return { name: p.name, age: p.age, sub: `主角 · ${p.pronouns}`, description: p.description, facts: [] as NpcFact[], tags: [] as string[], seen: undefined as number | undefined, seenTime: undefined as GameTime | undefined }
  }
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

const key = computed(() => portraitKey(game.gameId, sel.value))
watchEffect(() => void gallery.load(key.value))
const url = computed(() => gallery.urls[key.value])
const job = computed(() => gallery.jobs[key.value])
const canDraw = computed(() => image.ready())

function upload() {
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = 'image/*'
  input.onchange = () => {
    const f = input.files?.[0]
    if (f) void gallery.upload(key.value, f)
  }
  input.click()
}
</script>

<template>
  <Dialog title="人物" icon="users" width="820px" @close="emit('close')">
    <div class="layout">
      <ul class="people">
        <li v-for="p in people" :key="p.id" :class="{ active: sel === p.id }" @click="sel = p.id">{{ p.label }}</li>
      </ul>
      <div v-if="info" class="detail">
        <figure class="portrait">
          <img v-if="url" :src="url" :alt="info.name" @click="ui.open('image', { src: url, title: info.name, meta: gallery.records[key] })" />
          <div v-else class="empty">{{ info.name.slice(0, 1) }}</div>
          <figcaption v-if="job" class="small" :class="job.stage === 'error' ? 'warn-text' : 'muted'">
            <template v-if="job.stage === 'error'">失敗：{{ job.error }} <button class="ghost small" @click="gallery.clearError(key)">關閉</button></template>
            <template v-else>{{ job.stage === 'tags' ? '整理提示詞中…' : '生成中…' }} <button class="ghost small" @click="gallery.cancel(key)">取消</button></template>
          </figcaption>
          <div class="row">
            <button class="small" :disabled="!canDraw || (!!job && job.stage !== 'error')" :title="canDraw ? '依描述生成形象圖' : '插圖生成還沒設定好（設定 → 插圖生成）'" @click="game.drawPortrait(sel)"><GameIcon name="image" :size="14" />{{ url ? '重畫' : '生成' }}</button>
            <button class="ghost small" @click="upload"><GameIcon name="upload" :size="14" />上傳</button>
            <button v-if="url" class="ghost small danger" @click="gallery.remove(key)"><GameIcon name="trash" :size="14" /></button>
          </div>
        </figure>
        <div class="text">
          <h3>{{ info.name }} <span class="muted small">{{ info.age }} 歲 · {{ info.sub }}</span></h3>
          <p v-if="aliases.length" class="small muted aliases" data-testid="person-aliases">又叫：{{ aliases.join('、') }}</p>
          <div v-if="info.tags.length" class="row"><span v-for="t in info.tags" :key="t" class="chip small">{{ t }}</span></div>
          <p class="desc">{{ info.description || '（還沒有描述）' }}</p>
          <p v-if="info.seenTime !== undefined || info.seen !== undefined" class="small muted seen" data-testid="npc-seen">最後出現：{{ info.seenTime !== undefined ? formatWorldTime(calendar, info.seenTime) : `第 ${info.seen} 輪` }}</p>
          <template v-if="activeList.length || pastList.length">
            <h4>記得的事</h4>
            <ul class="facts small" data-testid="npc-facts">
              <li v-for="f in activeList" :key="f.id" data-testid="npc-fact">
                <span class="imp" :class="`imp${f.importance >= 5 ? 2 : f.importance === 4 ? 1 : 0}`" aria-hidden="true"></span>
                <span class="ftext">{{ f.text }}<span v-if="f.time !== undefined" class="muted"> {{ formatDay(calendar, f.time) }}</span><span v-if="f.mergedFrom?.length" class="muted">（整理過）</span></span>
              </li>
            </ul>
            <details v-if="pastList.length" class="past small" data-testid="npc-facts-past">
              <summary>已經不成立的（{{ pastList.length }}）</summary>
              <ul class="facts">
                <li v-for="f in pastList" :key="f.id" class="old">
                  <span class="imp imp0" aria-hidden="true"></span>
                  <span class="ftext">{{ f.text }}<span v-if="f.time !== undefined"> {{ formatDay(calendar, f.time) }}</span></span>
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
            <PanelSections :sections="p.sections" />
          </section>
        </div>
      </div>
      <p v-else class="muted">這個人還沒有資料。</p>
    </div>
  </Dialog>
</template>

<style scoped>
.layout { display: grid; grid-template-columns: 150px minmax(0, 1fr); gap: 14px; }
.people { list-style: none; margin: 0; padding: 0; border-right: 1px solid var(--border); }
.people li { padding: 6px 8px; cursor: pointer; border-radius: 6px; }
.people li:hover { background: #ffffff08; }
.people li.active { color: var(--accent); background: #ff5fa21c; }
.detail { display: grid; grid-template-columns: 220px minmax(0, 1fr); gap: 16px; }
.portrait { margin: 0; display: grid; gap: 6px; align-content: start; }
.portrait img, .portrait .empty { width: 220px; aspect-ratio: 2 / 3; object-fit: cover; border-radius: 10px; border: 1px solid var(--border); cursor: zoom-in; }
.portrait .empty { display: grid; place-items: center; font-size: 64px; color: var(--muted); background: #ffffff06; cursor: default; }
.text h3 { margin: 0 0 8px; }
.aliases { margin: 0 0 6px; }
.text h4 { margin: 14px 0 4px; color: var(--accent-2); font-size: var(--fs-sm); }
.desc { white-space: pre-wrap; line-height: 1.8; }
.seen { margin: 0 0 6px; }
.facts { list-style: none; margin: 0; padding: 0; line-height: 1.7; }
.facts li { display: flex; gap: 6px; align-items: baseline; }
.facts .ftext { min-width: 0; overflow-wrap: anywhere; white-space: pre-wrap; }
.facts .imp { flex: none; display: inline-flex; gap: 2px; width: 14px; }
.facts .imp1::before, .facts .imp2::before, .facts .imp2::after { content: ''; width: 5px; height: 5px; border-radius: 50%; background: var(--accent); }
.facts .ftext > span { margin-left: 0.4em; }
.facts .old { color: var(--muted); text-decoration: line-through; }
.past { margin-top: 6px; }
.past summary { cursor: pointer; color: var(--muted); }
.notes { margin: 0; padding-left: 1.2em; line-height: 1.7; }
@media (max-width: 720px) {
  .layout, .detail { grid-template-columns: 1fr; }
  .people { display: flex; flex-wrap: wrap; border: none; }
}
</style>
