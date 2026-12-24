<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import DeviceShell from '@/components/device/DeviceShell.vue'
import DeviceNotices from '@/components/device/DeviceNotices.vue'
import { useDevice } from '@/stores/device'
import { useSubmit } from '@/composables/useSubmit'
import GameIcon from '@/components/ui/GameIcon.vue'
import StoryEntry from '@/components/game/StoryEntry.vue'
import GameTools from '@/components/game/GameTools.vue'
import PendingEntry from '@/components/game/PendingEntry.vue'
import TurnNotes from '@/components/game/TurnNotes.vue'
import SceneStage from '@/components/stage/SceneStage.vue'
import SceneBar from '@/components/stage/SceneBar.vue'
import { useStage } from '@/stores/stage'
import ActionBar from '@/components/game/ActionBar.vue'
import StagedCommands from '@/components/game/StagedCommands.vue'
import SceneBanner from '@/components/game/SceneBanner.vue'
import StatusPanel from '@/components/game/StatusPanel.vue'
import { useGame } from '@/stores/game'
import { useUi } from '@/stores/ui'

// 遊戲主畫面：上方工具列、中間正文、右邊狀態欄、下方輸入框。其他功能開在對話框裡。
const game = useGame()
const ui = useUi()
const device = useDevice()
const { submit, send } = useSubmit()
const story = ref<HTMLElement | null>(null)
const sideOpen = ref(false)
// 窄螢幕的側欄從工具列的下緣開始：工具列換幾行不一定，打開時量一次
const sideTop = ref(0)
function toggleSide() {
  sideTop.value = story.value?.querySelector('.tools')?.getBoundingClientRect().bottom ?? 0
  sideOpen.value = !sideOpen.value
}
const stage = useStage()
const placeholder = computed(() => {
  if (stage.on && stage.view?.placeholder) return `${stage.view.placeholder}（Enter 送出）`
  if (game.staged.length) return '再補充一句，或直接送出（Enter 送出）'
  return '你想做什麼？（Enter 送出，Shift+Enter 換行）'
})
// 狀態物件本身不換（引擎直接改它），淺複製一份，tick 變了下游的 computed 才會重算
const st = computed(() => (game.view ? { ...game.view.state } : undefined))
const entries = computed(() => {
  const s = st.value
  if (!s) return []
  return s.narrative.map((e, i) => {
    const record = s.records.find((r) => r.id === e.recordId)
    const loc = record ? game.placeName(record.location) : ''
    return { entry: e, record, location: loc, last: i === s.narrative.length - 1 }
  })
})

// 重生成、重新判定時，最新一段正文換成 pending 區塊（新版本串流），不要新舊兩段同時出現
const shownEntries = computed(() => (game.pending?.replace ? entries.value.slice(0, -1) : entries.value))

async function scrollToEnd() {
  await nextTick()
  const el = story.value
  if (el) el.scrollTop = el.scrollHeight
}
watch(() => [entries.value.length, game.pending?.text.length, game.view?.state.pending.length], scrollToEnd)
// 正文區剛掛上（按繼續、從別頁回來、直播結束）或換了一局：停在最後一輪
watch([story, () => game.gameId], scrollToEnd)

watch(() => device.isOpen, (on) => { if (on) sideOpen.value = false })

function onKey(e: KeyboardEvent) {
  // Enter 送出、Shift+Enter 換行；輸入法選字時不送
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    void send()
  }
}

if (!game.session) ui.screen = 'home'
</script>

<template>
  <div v-if="st" class="game" :class="{ 'side-open': sideOpen, 'device-open': device.isOpen, 'on-stage': stage.on }">

    <SceneStage v-if="stage.on" class="story" />
    <main v-else ref="story" class="story">
      <div class="column">
        <GameTools status @side="toggleSide" />
        <SceneBanner />
        <div v-if="!entries.length && !game.pending" class="empty">
          <p>故事從這裡開始。</p>
          <p class="small muted">輸入你想做的事，或直接按「送出」讓場景自然展開。</p>
        </div>
        <StoryEntry v-for="e in shownEntries" :key="e.entry.versionId" v-bind="e" />

        <PendingEntry />
        <TurnNotes />
      </div>
    </main>

    <div v-if="sideOpen && !stage.on" class="side-mask" @click="sideOpen = false" />
    <aside v-if="!stage.on" class="side" :class="{ open: sideOpen }" :style="sideTop ? { '--side-top': `${sideTop}px` } : undefined">
      <button class="ghost side-close" aria-label="收起側欄" @click="sideOpen = false"><GameIcon name="close" :size="14" /><span>關閉</span></button>
      <StatusPanel />
    </aside>

    <Transition name="device"><DeviceShell v-if="device.isOpen" class="device-slot" /></Transition>
    <DeviceNotices v-if="!device.isOpen" class="device-banners" />

    <footer class="inputbar">
      <SceneBar v-if="stage.on" />
      <ActionBar v-else />
      <StagedCommands />
      <div class="column row">
        <textarea
          v-model="ui.draft"
          rows="2"
          :placeholder="placeholder"
          :disabled="game.busy"
          @keydown="onKey"
        />
        <button v-if="game.busy" class="danger" @click="game.stop()"><GameIcon name="pause" :size="16" />停止</button>
        <button v-else class="primary" @click="send"><GameIcon name="arrowRight" :size="16" />送出</button>
      </div>
    </footer>
  </div>
</template>

<style scoped>
.game {
  height: 100%;
  display: grid;
  grid-template-columns: minmax(0, 1fr) 300px;
  grid-template-rows: minmax(0, 1fr) auto;
  grid-template-areas: 'story side' 'input side';
  background: radial-gradient(ellipse at 30% -20%, #ff5fa214, transparent 50%), var(--bg);
}
.game.device-open { grid-template-columns: minmax(0, 1fr) 390px; }
.device-slot { grid-area: side; z-index: 8; margin: 8px; min-width: 0; }
.device-enter-active, .device-leave-active { transition: transform 0.24s cubic-bezier(0.2, 0.8, 0.3, 1), opacity 0.24s; }
.device-enter-from, .device-leave-to { transform: translateY(40px); opacity: 0; }
.device-banners { position: fixed; top: 56px; right: 14px; width: min(290px, calc(100vw - 28px)); z-index: 7; }
.side-close, .side-mask { display: none; }
/* 場景畫面蓋住正文與狀態欄 */
.game.on-stage { grid-template-areas: 'story story' 'input input'; }
.game.on-stage.device-open { grid-template-areas: 'story side' 'input side'; }
.story { grid-area: story; overflow-y: auto; padding: 0 20px; }
.column { max-width: 780px; margin: 0 auto; width: 100%; }
.side { grid-area: side; overflow-y: auto; padding: 12px; border-left: 1px solid var(--border); background: #0f0b16; }
.inputbar { grid-area: input; padding: 10px 20px 14px; border-top: 1px solid var(--border); background: #0d0a12f0; }
.inputbar .row { flex-wrap: nowrap; align-items: stretch; }
.inputbar textarea { flex: 1; min-height: 52px; }
.inputbar button { padding: 0 18px; }
.empty { text-align: center; padding: 18vh 0 0; color: var(--title); font-family: var(--font-story); font-size: 1.3rem; }

@media (max-width: 900px) {
  .game, .game.device-open, .game.on-stage, .game.on-stage.device-open { grid-template-columns: minmax(0, 1fr); grid-template-areas: 'story' 'input'; }
  .device-slot { position: fixed; inset: 0; margin: 0; z-index: 20; border: 0; border-radius: 0; }
  /* 蓋在工具列那一排上，不蓋正文 */
  .device-banners { top: 50px; left: 8px; right: 8px; width: auto; }
  .side { display: none; position: fixed; top: var(--side-top, 93px); right: 0; bottom: 0; width: min(320px, 90vw); z-index: 5; box-shadow: -10px 0 30px #000a; }
  .side.open { display: block; }
  .side-mask { display: block; position: fixed; inset: 0; z-index: 4; background: #0006; }
  .game.side-open :deep(.tools) { z-index: 6; }
  .side-close { display: inline-flex; margin-left: auto; margin-bottom: 8px; }
  .side-close span { display: inline; }
}
</style>
