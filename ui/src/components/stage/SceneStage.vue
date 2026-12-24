<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type { SceneStat } from '@engine/kernel/device'
import SideFeed from './SideFeed.vue'
import CountNum from './CountNum.vue'
import Prose from '@/components/game/Prose.vue'
import GameTools from '@/components/game/GameTools.vue'
import PendingEntry from '@/components/game/PendingEntry.vue'
import TurnNotes from '@/components/game/TurnNotes.vue'
import TurnActions from '@/components/game/TurnActions.vue'
import ChangesPanel from '@/components/game/ChangesPanel.vue'
import SignNotice from '@/components/game/SignNotice.vue'
import ReextractButton from '@/components/game/ReextractButton.vue'
import GaugeBlock from '@/components/device/blocks/GaugeBlock.vue'
import CrowdFail from '@/components/device/blocks/CrowdFail.vue'
import GameIcon from '@/components/ui/GameIcon.vue'
import { useRunButton } from '@/composables/useRunButton'
import { useGame } from '@/stores/game'
import { useStage } from '@/stores/stage'

// 有自己畫面的場景（直播、看直播……）：左邊正文、右邊聊天室。標題、數字、按鈕全由引擎給
const game = useGame()
const stage = useStage()
const run = useRunButton()
const view = computed(() => stage.view!)

const narrative = computed(() => {
  void game.view
  void game.mid
  return [...(game.session?.state.narrative ?? [])]
})
// 重生成時最新一段換成正在寫的那一段
const entries = computed(() => {
  const list = narrative.value.filter((e) => e.turn >= view.value.turn)
  return game.pending?.replace ? list.filter((e) => e !== narrative.value.at(-1)) : list
})
const lastEntry = computed(() => entries.value.at(-1))
const segmentOf = (turn: number) => view.value.segments?.find((s) => s.turn === turn)
const lines = computed(() => [
  ...entries.value.flatMap((e) => stage.linesOf(e).map((line, i) => ({ key: `${e.versionId}:${i}`, line }))),
  ...(view.value.lines ?? []).map((line, i) => ({ key: `mine:${game.view?.state.turn}:${i}`, line })),
])
const failed = computed(() => {
  const e = lastEntry.value
  return !game.pending && e?.side?.source === 'none' && !(game.sideRetrying && stage.waiting) ? e.side : null
})

function statValue(s: SceneStat) {
  if (s.by !== 'lines' || typeof s.value !== 'number') return s.value
  if (stage.beforeSide) return s.from ?? s.value
  return stage.revealed === null || s.from === undefined ? s.value : s.from + stage.revealed
}
// 有進度時，安靜的那種按鈕（一次做完剩下的）放在進度旁邊
const sideButtons = computed(() => (view.value.progress ? (view.value.buttons ?? []).filter((b) => b.run === 'quiet') : []))
const topButtons = computed(() => (view.value.over ? [] : (view.value.buttons ?? []).filter((b) => !sideButtons.value.includes(b))))

// ---- 結算：剛用快速播跑完時一行一行跳 ----

const steps = computed(() => (view.value.rows ?? []).reduce((n, r) => n + 1 + (r.lines?.length ?? 0), 0))
const step = ref(Number.MAX_SAFE_INTEGER)
let timer: ReturnType<typeof setInterval> | undefined
watch(() => (view.value.over && game.quietRun === lastEntry.value?.versionId ? game.quietRun : ''), (id) => {
  clearInterval(timer)
  if (!id) return void (step.value = Number.MAX_SAFE_INTEGER)
  step.value = 1
  timer = setInterval(() => {
    if (++step.value >= steps.value) clearInterval(timer)
  }, 600)
}, { immediate: true })
function skip() {
  clearInterval(timer)
  step.value = Number.MAX_SAFE_INTEGER
}
onBeforeUnmount(() => clearInterval(timer))
/** 到目前為止跳出來的列 */
const rows = computed(() => {
  let left = step.value
  return (view.value.rows ?? []).flatMap((r) => {
    if (left <= 0) return []
    const n = Math.min(left - 1, r.lines?.length ?? 0)
    left -= 1 + n
    return [{ ...r, lines: r.lines?.slice(0, n) ?? [] }]
  })
})

// ---- 版面：兩邊都看、只看正文、只看聊天室；手機上下分，聊天室可以拉高 ----

type Mode = 'both' | 'prose' | 'chat'
const MODES: { id: Mode; label: string }[] = [{ id: 'both', label: '正文＋聊天' }, { id: 'prose', label: '只看正文' }, { id: 'chat', label: '只看聊天' }]
const mode = ref<Mode>('both')
watch(mode, (m) => { if (m === 'chat') stage.showAll() })

const body = ref<HTMLElement | null>(null)
const chatShare = ref(45)
const setShare = (v: number) => void (chatShare.value = Math.min(80, Math.max(25, Math.round(v))))
function drag(e: PointerEvent) {
  const handle = e.currentTarget as HTMLElement
  handle.setPointerCapture(e.pointerId)
  const rect = body.value!.getBoundingClientRect()
  const move = (m: PointerEvent) => setShare(((rect.bottom - m.clientY) / rect.height) * 100)
  const up = () => {
    handle.removeEventListener('pointermove', move)
    handle.removeEventListener('pointerup', up)
  }
  handle.addEventListener('pointermove', move)
  handle.addEventListener('pointerup', up)
}

const prose = ref<HTMLElement | null>(null)
watch(() => [entries.value.length, game.pending?.text.length, view.value.cards?.length, rows.value.length, view.value.over], async () => {
  await nextTick()
  const el = prose.value
  if (el) el.scrollTop = el.scrollHeight
}, { immediate: true })
</script>

<template>
  <section class="stage-screen" data-testid="scene-stage" :aria-label="view.title">
    <div class="toolrow"><GameTools /></div>
    <header class="top">
      <h2>{{ view.title }}</h2>
      <dl>
        <div v-for="s in view.stats" :key="s.label" data-testid="stage-stat" :data-label="s.label">
          <dt class="xs muted">{{ s.label }}</dt>
          <dd v-if="typeof s.value === 'number'"><CountNum :value="Number(statValue(s))" /></dd>
          <dd v-else><b>{{ s.value }}</b></dd>
        </div>
      </dl>
      <div v-if="view.gauge" class="gwrap"><GaugeBlock :block="view.gauge" /></div>
      <span class="grow" />
      <button v-for="b in topButtons" :key="b.label" class="small" :class="[b.tone, { off: b.disabled }]" :aria-disabled="b.disabled ? 'true' : undefined" :disabled="game.busy" @click="run(b)">{{ b.label }}</button>
    </header>

    <nav class="modes" aria-label="版面">
      <button v-for="m in MODES" :key="m.id" class="ghost small" :class="{ active: mode === m.id }" :aria-pressed="mode === m.id" @click="mode = m.id">{{ m.label }}</button>
    </nav>

    <div ref="body" class="body" :class="mode" :style="{ '--chat': `${chatShare}%` }">
      <main ref="prose" class="prose" data-testid="stage-prose">
        <div class="column">
          <p v-if="view.pic" class="pic small muted"><GameIcon name="image" :size="14" />{{ view.pic.text }}</p>
          <template v-for="e in entries" :key="e.versionId">
            <div v-if="segmentOf(e.turn)" class="segmark" data-testid="segment">
              <span class="name">{{ segmentOf(e.turn)!.text }}</span>
              <span v-if="e === lastEntry && !game.pending?.replace" class="acts"><TurnActions :turn="e.turn" /></span>
            </div>
            <article :id="`turn-${e.turn}`" class="entry" :class="{ quiet: e.quiet }">
              <p v-if="e.playerInput" class="input"><GameIcon name="right" :size="14" />{{ e.playerInput }}</p>
              <Prose :body="e.body" />
              <SignNotice v-if="e === lastEntry && !game.pending?.replace" :turn="e.turn" />
              <ChangesPanel v-if="e === lastEntry" :turn="e.turn" :last="true" />
              <p v-if="e === lastEntry && !segmentOf(e.turn)" class="acts tail"><TurnActions :turn="e.turn" /></p>
            </article>
          </template>
          <article v-for="c in view.cards" :key="c.id" class="card" :class="c.tone" data-testid="stage-card">
            <b>{{ c.title }}</b>
            <p>{{ c.text }}</p>
          </article>
          <section v-if="view.over" class="settle" data-testid="settlement">
            <h3>{{ view.title }}</h3>
            <ul class="rows">
              <li v-for="r in rows" :key="r.id" data-testid="settle-row">
                <div class="head"><b>{{ r.label }}</b><em v-if="r.side">{{ r.side }}</em></div>
                <p class="small muted">{{ r.text }}</p>
                <p v-for="(l, i) in r.lines" :key="i" class="tip small" data-testid="settle-line"><GameIcon name="gift" :size="13" />{{ l.who }} {{ l.text }}<em>{{ l.amount }}</em></p>
              </li>
            </ul>
            <div class="foot">
              <button v-if="step < steps" class="small" @click="skip">跳過</button>
              <button class="small primary" :disabled="game.busy" @click="stage.dismiss()">回到故事</button>
            </div>
          </section>
          <PendingEntry />
          <TurnNotes />
        </div>
      </main>

      <div class="handle" role="separator" aria-orientation="horizontal" aria-label="拉高聊天室" tabindex="0" :aria-valuenow="chatShare" aria-valuemin="25" aria-valuemax="80" @pointerdown="drag" @keydown.up.prevent="setShare(chatShare + 10)" @keydown.down.prevent="setShare(chatShare - 10)"><i /></div>

      <aside class="chat">
        <div class="chead small">
          <span>聊天室</span>
          <span v-if="view.progress" class="muted" data-testid="stage-progress">{{ view.progress.label }}{{ view.progress.total ? `（${view.progress.done}/${view.progress.total}）` : '' }}</span>
          <span class="grow" />
          <button v-if="stage.waiting" class="ghost small" data-testid="side-all" @click="stage.showAll()">全部顯示</button>
        </div>
        <div v-if="sideButtons.length" class="cacts">
          <button v-for="b in sideButtons" :key="b.label" class="small" :class="{ off: b.disabled }" :aria-disabled="b.disabled ? 'true' : undefined" :disabled="game.busy" @click="run(b)">{{ b.label }}</button>
        </div>
        <SideFeed :lines="lines" />
        <div v-if="failed || game.sideRetrying" class="fail" data-testid="side-fail">
          <p v-if="game.sideRetrying" class="small muted">再試一次中…</p>
          <CrowdFail v-if="failed" :reason="failed.reason ?? '聊天室沒有寫出來'" :disabled="game.busy || game.sideRetrying" @retry="game.retrySide()" />
          <p v-if="failed && game.reextraction.missed" class="again"><ReextractButton @press="game.reextract()" /></p>
        </div>
      </aside>
    </div>
  </section>
</template>

<style scoped>
.stage-screen { display: flex; flex-direction: column; min-height: 0; min-width: 0; overflow: hidden; }
/* 蓋掉外層正文欄的捲動與左右留白 */
.stage-screen.story { padding: 0; overflow: hidden; }
.toolrow { padding: 0 16px; }
.top { display: flex; align-items: center; gap: 6px 16px; flex-wrap: wrap; padding: 6px 16px; border-bottom: 1px solid var(--border); background: var(--bg-2); }
h2 { margin: 0; font-size: var(--fs-md); color: var(--title); }
/* 項目多（結算）時整組換行，不把每一項擠成一字一行 */
dl { display: flex; flex-wrap: wrap; gap: 2px 14px; min-width: 0; margin: 0; }
dl div { display: flex; gap: 5px; align-items: baseline; white-space: nowrap; }
dd { margin: 0; font-variant-numeric: tabular-nums; }
.gwrap { width: 250px; }
.gwrap :deep(p) { margin-top: 2px; }
.off { opacity: 0.5; }
.modes { display: flex; justify-content: center; gap: 4px; padding: 2px; border-bottom: 1px solid #ffffff10; }
.modes .active { border-color: var(--accent); color: var(--accent); }
.body { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(0, 1fr) 320px; grid-template-rows: minmax(0, 1fr); }
.body.prose { grid-template-columns: minmax(0, 1fr); }
.body.prose .chat { display: none; }
.body.chat { grid-template-columns: minmax(0, 1fr); }
.body.chat .prose { display: none; }
.prose { overflow-y: auto; padding: 0 20px; min-width: 0; }
.column { max-width: 720px; margin: 0 auto; }
.pic { display: flex; gap: 6px; align-items: center; margin: 10px 0 0; padding: 10px; border: 1px solid var(--border); border-radius: var(--radius); background: var(--panel); }
.segmark { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin: 14px 0 6px; color: var(--muted); font-size: var(--fs-xs); }
.segmark::before { content: ''; width: 24px; border-top: 1px dashed #ffffff33; }
.segmark .name { flex: 1; }
.acts { display: inline-flex; flex-wrap: wrap; gap: 4px; align-items: center; }
.tail { justify-content: flex-end; width: 100%; margin: 4px 0; }
.entry { padding: 4px 0; font-family: var(--font-story); font-size: var(--story-size); line-height: 1.95; }
.entry > :deep(p) { margin: 0 0 0.85em; text-indent: 2em; }
.entry > :deep(p.input) { display: flex; gap: 6px; align-items: baseline; color: var(--accent-2); font-family: var(--font-body); font-size: var(--fs-sm); text-indent: 0; }
.entry > :deep(p.tail) { font-family: var(--font-body); font-size: var(--fs-sm); text-indent: 0; }
.entry.quiet { font-family: var(--font-body); font-size: var(--fs-sm); color: var(--muted); }
.card { border: 1px solid var(--accent-2); border-radius: var(--radius); padding: 8px 12px; margin: 8px 0; background: var(--panel); }
.card.warn { border-color: var(--warn); }
.card.warn b { color: var(--warn); }
.card p { margin: 4px 0 0; }
.settle { border: 1px solid var(--accent); border-radius: 12px; background: var(--panel); padding: 12px 16px; margin: 12px 0; }
.settle h3 { margin: 0 0 6px; color: var(--title); }
.rows { list-style: none; margin: 0; padding: 0; }
.rows li { padding: 8px 0; border-bottom: 1px solid #ffffff12; }
.rows .head { display: flex; justify-content: space-between; gap: 8px; }
.rows p { margin: 2px 0 0; }
.tip { display: flex; gap: 6px; align-items: center; color: var(--title); }
em { margin-left: auto; font-style: normal; color: var(--warn); font-variant-numeric: tabular-nums; }
.foot { display: flex; justify-content: flex-end; gap: 8px; margin-top: 10px; }
.chat { display: flex; flex-direction: column; min-height: 0; min-width: 0; border-left: 1px solid var(--border); background: #0f0b16; }
.chead { display: flex; align-items: center; gap: 8px; padding: 2px 12px; min-height: 30px; border-bottom: 1px solid #ffffff0d; }
.cacts { padding: 4px 12px; }
.fail { flex: none; padding: 0 12px 8px; max-height: 55%; overflow-y: auto; }
.again { margin: 0; text-align: right; }
.handle { display: none; }

@media (max-width: 900px) {
  .toolrow { padding: 0 8px; }
  .top { padding: 4px 10px; gap: 4px 10px; font-size: var(--fs-sm); }
  .gwrap { width: 100%; order: 9; }
  .gwrap :deep(p) { display: none; }
  .body { display: flex; flex-direction: column; }
  .prose { flex: 1; min-height: 0; padding: 0 14px; }
  .chat { flex: 0 0 var(--chat); border-left: 0; }
  .body.chat .chat { flex: 1; }
  .body.both .handle { display: flex; justify-content: center; align-items: center; height: 18px; flex: none; cursor: ns-resize; touch-action: none; border-top: 1px solid var(--border); background: #0f0b16; }
  .handle i { width: 40px; height: 4px; border-radius: 2px; background: var(--border); }
}
</style>
