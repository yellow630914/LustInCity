<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { formatDay, formatWorldTime } from '@engine/world/calendar'
import { presentNpcIds } from '@engine/pipeline/context'
import { activeFactRecords, factsStateOf } from '@engine/modules/core'
import { personActive } from '@engine/modules/core/people'
import EditableList from '@/components/ui/EditableList.vue'
import EditToggle from '@/components/ui/EditToggle.vue'
import { statusTabs } from '@engine/pipeline/panels'
import { ICON_PATHS, type IconName } from '@/components/ui/iconPaths'
import GameIcon from '@/components/ui/GameIcon.vue'
import TabBar from '@/components/ui/TabBar.vue'
import PanelSections from './PanelSections.vue'
import AppGrid from './AppGrid.vue'
import { useGame } from '@/stores/game'
import { useUi } from '@/stores/ui'
import Avatar from './Avatar.vue'

// 狀態欄（03 章 §7）：由介面渲染，不由 AI 輸出。目前只有引擎已經有的欄位：時間、地點、在場人物、最近紀要、已知事實
const game = useGame()
const ui = useUi()

const v = computed(() => game.view!)
const st = computed(() => ({ ...v.value.state }))
const loc = computed(() => v.value.world.locations[st.value.locationId])
const present = computed(() => {
  const s = game.session
  if (!s) return []
  void game.view
  return presentNpcIds(s).map((id) => ({ id, name: game.personName(id) }))
})
// 各模組的狀態欄群組（03 章：Schema 驅動，模組在引擎端定義，這裡只負責畫）
const tabs = computed(() => {
  const s = game.session
  void game.view
  return s ? statusTabs(s) : []
})
// 記住的頁不在目前的分頁裡（沒有內容了）時，顯示第一頁
const current = computed(() => tabs.value.find((t) => t.tab.id === ui.statusTab) ?? tabs.value[0])
// 這一頁的遊戲面板：被群組標題指到的不重複放按鈕
const entryPanels = computed(() => {
  const c = current.value
  if (!c || c.tab.layout === 'apps') return []
  const linked = new Set(c.groups.map((g) => g.panel).filter(Boolean))
  return c.panels.filter((p) => !linked.has(p.id))
})
// 主角的人物頁面板：和同一頁已有的群組同名時，群組已經涵蓋了，詳情留給點主角打開的人物對話框
const personPanels = computed(() => {
  const c = current.value
  if (!c) return []
  const titles = new Set(c.groups.map((g) => g.title))
  return c.person.filter((p) => !titles.has(p.title))
})
const panelIcon = (n?: string): IconName => (n && n in ICON_PATHS ? (n as IconName) : 'clipboard')
const isOpen = (id: string) => ui.openGroups.includes(id)
const whereTitle = computed(() => {
  void game.view
  const a = game.placeAliases(st.value.locationId)
  return a.length ? `又叫：${a.join('、')}` : undefined
})
// 已經不成立的事實（只看 supersededBy，不在介面判斷）；依記下的輪次新到舊
const factItems = computed(() => {
  void game.view
  return [...factsStateOf(v.value.state).items]
})
const past = computed(() =>
  factItems.value
    .map((f, i) => ({ f, i }))
    .filter((x) => x.f.supersededBy)
    .sort((a, b) => b.f.turn - a.f.turn || b.i - a.i)
    .map((x) => x.f),
)
// 現在成立的，新的在上
const factList = computed(() => activeFactRecords({ items: factItems.value }).reverse())
// 直接改事實（ADR 0046）：能不能改由引擎說了算
const editingFacts = ref(false)
watch(() => game.gameId, () => (editingFacts.value = false))
const saveFact = (factId: string | undefined, text: string) => game.instant({ type: 'edit_fact', params: { ...(factId === undefined ? {} : { factId }), text } })
const deleteFact = (factId: string) => game.instant({ type: 'delete_fact', params: { factId } })
const mergedInto = (f: { supersededBy?: string; expired?: true }) => (f.expired ? undefined : factItems.value.find((x) => x.id === f.supersededBy)?.text)
const pastDay = (t: (typeof past.value)[number]['time']) => (t ? formatDay(v.value.world.calendar, t) : '')
const latest = computed(() => st.value.records.at(-1))
const known = computed(() => Object.values(st.value.npcs).filter((n) => personActive({ state: v.value.state, world: v.value.world }, n.id) && !present.value.some((p) => p.id === n.id)))
const usageText = computed(() => {
  const all = Object.values(game.usage)
  if (!all.length) return ''
  const sum = all.reduce((a, u) => ({ input: a.input + u.input, output: a.output + u.output, cached: a.cached + u.cached }), { input: 0, output: 0, cached: 0 })
  const k = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))
  return `輸入 ${k(sum.input)}（快取 ${k(sum.cached)}）· 輸出 ${k(sum.output)}`
})

function jump(turn: number) {
  document.getElementById(`turn-${turn}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}
</script>

<template>
  <aside class="status">
    <section class="card who" @click="ui.open('character', { id: 'pc' })">
      <Avatar id="pc" :name="st.protagonist.name" :size="52" />
      <div>
        <h3>{{ st.protagonist.name }}</h3>
        <p class="small muted">{{ st.protagonist.age }} 歲 · {{ st.protagonist.pronouns }}</p>
      </div>
    </section>

    <section class="card">
      <p class="when"><GameIcon name="clock" :size="15" />{{ formatWorldTime(v.world.calendar, st.time) }}</p>
      <button class="where ghost" :title="whereTitle ?? '打開地圖'" data-testid="where-map" @click="ui.open('map')"><GameIcon name="pin" :size="15" />{{ game.placeName(st.locationId) }}</button>
      <p v-if="loc?.description" class="small muted desc">{{ loc.description }}</p>
    </section>

    <TabBar v-if="tabs.length > 1" :tabs="tabs.map((t) => ({ ...t.tab, badge: t.badge }))" :model-value="current?.tab.id ?? ''" testid="status-tabs" @update:model-value="ui.setStatusTab" />
    <template v-if="current">
    <section v-for="g in current.groups" :key="g.id" class="card group" data-testid="status-group" :data-id="g.id">
      <h4>
        <button v-if="g.collapsed" class="ghost fold" :aria-expanded="isOpen(g.id)" :aria-label="`${isOpen(g.id) ? '收起' : '展開'}${g.title}`" data-testid="status-group-toggle" @click="ui.toggleGroup(g.id, !isOpen(g.id))">{{ isOpen(g.id) ? '▾' : '▸' }}</button>
        <GameIcon :name="(g.icon as IconName) ?? 'sliders'" :size="14" />
        <button v-if="g.panel" class="ghost gtitle" :title="`打開「${g.title}」`" data-testid="status-group-open" @click="ui.open('panel', { id: g.panel })">{{ g.title }}</button>
        <span v-else class="gtitle">{{ g.title }}</span>
      </h4>
      <template v-if="!g.collapsed || isOpen(g.id)">
        <div v-for="(it, i) in g.items" :key="i" class="item small" :title="it.hint">
          <span v-if="it.label" class="label muted">{{ it.label }}</span>
          <span v-if="it.kind === 'meter'" class="meter"><span :style="{ width: `${Math.max(0, Math.min(100, ((it.value ?? 0) / (it.max || 100)) * 100))}%` }" /></span>
          <span v-if="it.kind === 'meter'" class="num">{{ it.value }}<template v-if="it.max">/{{ it.max }}</template><span v-if="it.note" class="muted note-inline">{{ it.note }}</span></span>
          <span v-else-if="it.kind === 'tags'" class="tags"><span v-for="t in it.tags ?? []" :key="t" class="chip">{{ t }}</span></span>
          <span v-else class="text">{{ it.text }}</span>
        </div>
      </template>
    </section>
    <section v-for="p in personPanels" :key="p.id" class="card ppanel" data-testid="status-person-panel" :data-id="p.id">
      <h4><GameIcon :name="panelIcon(p.icon)" :size="14" />{{ p.title }}</h4>
      <PanelSections :sections="p.sections" />
    </section>
    <AppGrid v-if="current.tab.layout === 'apps' && current.panels.length" :key="current.tab.id" :title="current.tab.title" :panels="current.panels" />
    <section v-if="entryPanels.length" class="card entries">
      <button v-for="p in entryPanels" :key="p.id" class="ghost entry" data-testid="status-panel-open" :data-id="p.id" @click="ui.open('panel', { id: p.id })"><GameIcon :name="panelIcon(p.icon)" :size="15" />{{ p.title }}<span v-if="p.badge" class="pbadge" data-testid="panel-badge">{{ p.badge > 99 ? '99+' : p.badge }}</span></button>
    </section>
    </template>

    <section class="card">
      <h4><GameIcon name="users" :size="14" />在場</h4>
      <p v-if="!present.length" class="small muted">沒有其他人。</p>
      <button v-for="p in present" :key="p.id" class="person ghost" @click="ui.open('character', { id: p.id })">
        <Avatar :id="p.id" :name="p.name" :size="30" />{{ p.name }}
      </button>
      <details v-if="known.length" class="small">
        <summary>認識的人（{{ known.length }}）</summary>
        <button v-for="n in known" :key="n.id" class="person ghost" @click="ui.open('character', { id: n.id })">
          <Avatar :id="n.id" :name="n.name" :size="24" />{{ game.personName(n.id) }}
        </button>
      </details>
    </section>

    <section class="card">
      <h4><GameIcon name="scroll" :size="14" />最近紀要</h4>
      <template v-if="latest">
        <p class="small muted rec-head" @click="jump(latest.turn)">
          第 {{ latest.turn }} 輪 · {{ formatWorldTime(v.world.calendar, latest.time) }} · {{ game.placeName(latest.location) }}
        </p>
        <p class="tags">
          <span v-for="c in latest.characters" :key="c.id" class="chip" :title="game.personName(c.id)" @click="ui.open('character', { id: c.id })">#{{ c.name }}</span>
        </p>
        <p class="rec">{{ latest.narrativeLine || latest.facts.join('；') || '—' }}</p>
        <button v-if="st.records.length > 1" class="ghost small" @click="ui.open('records')">▸ 更早的紀要（{{ st.records.length - 1 }}）</button>
      </template>
      <p v-else class="small muted">還沒有紀要。</p>
    </section>

    <section class="card">
      <details :key="game.gameId">
        <summary><GameIcon name="notebook" :size="14" /> 已知事實（{{ factList.length }}）</summary>
        <div class="edit-bar"><EditToggle v-model="editingFacts" /></div>
        <EditableList class="facts small" data-testid="known-facts" :items="factList" :editing="editingFacts" :busy="game.busy" :save="saveFact" :remove="deleteFact" item-testid="known-fact">
          <template #default="{ item }"><span>{{ item.text }}<span v-if="item.mergedFrom?.length" class="muted">（整理過）</span></span></template>
        </EditableList>
        <details v-if="past.length" class="past small" data-testid="facts-past">
          <summary>已經不成立的（{{ past.length }}）</summary>
          <ul class="facts">
            <li v-for="f in past" :key="f.id" data-testid="fact-past" :title="mergedInto(f)">
              <s class="muted">{{ f.text }}</s>
              <span class="muted note">{{ f.expired ? '已過期' : '已合併' }}<template v-if="f.time">・{{ pastDay(f.time) }}</template></span>
            </li>
          </ul>
        </details>
      </details>
    </section>

    <p v-if="usageText" class="small muted usage" title="自上次開新遊戲起、這個瀏覽器的 token 用量（重新整理與讀檔不歸零）">{{ usageText }}</p>
  </aside>
</template>

<style scoped>
.pbadge { min-width: 16px; padding: 0 4px; border-radius: 8px; background: var(--accent); color: var(--bg, #000); font-size: 11px; line-height: 16px; text-align: center; font-weight: 700; }
.entries { display: flex; flex-wrap: wrap; gap: 6px; }
.entry { display: inline-flex; align-items: center; gap: 5px; }
.status { display: grid; min-width: 0; gap: 10px; align-content: start; }
.group .item { display: flex; align-items: center; gap: 8px; margin: 4px 0; }
.group .label { min-width: 3em; }
.group .meter { flex: 1; height: 6px; border-radius: 3px; background: #ffffff14; overflow: hidden; }
.group .meter > span { display: block; height: 100%; background: linear-gradient(90deg, var(--accent-2), var(--accent)); }
.group .num { font-variant-numeric: tabular-nums; }
.group .text { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.group h4 { gap: 4px; }
.group .fold { border: none; padding: 0 4px; min-width: 1.4em; line-height: 1; }
.group .gtitle { color: inherit; font-size: inherit; font-weight: inherit; }
button.gtitle { border: none; padding: 0; background: transparent; text-decoration: underline dotted; text-underline-offset: 3px; }
.note-inline { white-space: nowrap; margin-left: 4px; }
.card { background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 10px 12px; }
.card h4 { margin: 0 0 6px; color: var(--title); font-size: var(--fs-sm); display: flex; align-items: center; gap: 5px; }
.who { display: flex; gap: 10px; align-items: center; cursor: pointer; }
.who h3 { margin: 0; }
.who p { margin: 0; }
.when, .where { margin: 0; display: flex; gap: 6px; align-items: center; }
.where { color: var(--accent-2); font-weight: 700; border: none; padding: 0; width: 100%; justify-content: flex-start; text-align: left; font-size: inherit; cursor: pointer; }
.where:hover:not(:disabled) { color: var(--title); }
.desc { display: -webkit-box; -webkit-line-clamp: 3; line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.person { display: flex; width: 100%; gap: 8px; border: none; padding: 3px 2px; justify-content: flex-start; }
.rec-head { cursor: pointer; margin: 0; }
.tags { display: flex; flex-wrap: wrap; gap: 4px; margin: 4px 0; }
.tags .chip { cursor: pointer; color: var(--accent); }
.rec { margin: 0 0 6px; }
.facts { padding-left: 1.2em; margin: 6px 0 0; }
summary { cursor: pointer; color: var(--muted); }
li { word-break: break-word; overflow-wrap: anywhere; }
.edit-bar { display: flex; justify-content: flex-end; }
.facts.elist { margin-top: 0; }
.past { margin-top: 6px; }
.note { margin-left: 6px; font-size: var(--fs-sm); }
.usage { text-align: center; }
</style>
