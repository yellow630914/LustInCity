<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import DeviceShell from '@/components/device/DeviceShell.vue'
import DeviceNotices from '@/components/device/DeviceNotices.vue'
import { useDevice } from '@/stores/device'
import { useSubmit } from '@/composables/useSubmit'
import GameIcon from '@/components/ui/GameIcon.vue'
import { ICON_PATHS, type IconName } from '@/components/ui/iconPaths'
import StoryEntry from '@/components/game/StoryEntry.vue'
import ReextractButton from '@/components/game/ReextractButton.vue'
import ConfirmCards from '@/components/game/ConfirmCards.vue'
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
// 場景模式有 input（例：傳訊息）時，輸入框的提示照引擎給的名稱寫
const placeholder = computed(() => {
  if (game.staged.length) return '再補充一句，或直接送出（Enter 送出）'
  const sc = game.scene
  if (sc?.input) return `${sc.input}給${sc.participants.map((p) => p.name).join('、')}（Enter 送出）`
  return '你想做什麼？（Enter 送出，Shift+Enter 換行）'
})
const panelIcon = (n?: string): IconName => (n && n in ICON_PATHS ? (n as IconName) : 'clipboard')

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

const STAGE_TEXT: Record<string, string> = {
  intent: '理解你的行動…',
  resolve: '判定結果…',
  narration: '寫正文…',
  extraction: '整理紀要…',
  bookkeeping: '記錄中…',
  memory: '整理記憶中…',
}

async function scrollToEnd() {
  await nextTick()
  const el = story.value
  if (el) el.scrollTop = el.scrollHeight
}
watch(() => [entries.value.length, game.pending?.text.length, game.view?.state.pending.length], scrollToEnd)

const answer = (id: string, ans: 'confirm' | 'decline') => submit((t) => game.answer(id, ans, t))
watch(() => device.isOpen, (on) => { if (on) sideOpen.value = false })
const toggleDevice = (id: string) => (device.isOpen && device.current?.tab.id === id ? device.close() : device.open(id))

function onKey(e: KeyboardEvent) {
  // Enter 送出、Shift+Enter 換行；輸入法選字時不送
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    void send()
  }
}

function home() {
  game.quit()
  ui.screen = 'home'
}

async function quickSave() {
  const err = await game.save('quick', '快速存檔')
  ui.notify(err ?? '已快速存檔')
}

if (!game.session) ui.screen = 'home'
</script>

<template>
  <div v-if="st" class="game" :class="{ 'side-open': sideOpen, 'device-open': device.isOpen }">

    <main ref="story" class="story">
      <div class="column">
        <nav class="tools">
          <button class="ghost" title="快速存檔" aria-label="快速存檔" @click="quickSave"><GameIcon name="save" :size="16" /><span>快速存檔</span></button>
          <button class="ghost" title="人物" aria-label="人物" @click="ui.open('character', { id: 'pc' })"><GameIcon name="users" :size="16" /><span>人物</span></button>
          <button v-for="p in game.toolbarPanels" :key="p.id" class="ghost" :title="p.title" :aria-label="p.title" data-testid="panel-tool" :data-id="p.id" @click="ui.openPanel(p.id)"><GameIcon :name="panelIcon(p.icon)" :size="16" /><span>{{ p.title }}</span></button>
          <button class="ghost" title="回合紀要與章節" aria-label="紀要" @click="ui.open('records')"><GameIcon name="bookmark" :size="16" /><span>紀要</span></button>
          <button class="ghost" title="檢視上一輪送出的提示詞" aria-label="檢視" @click="ui.open('inspect')"><GameIcon name="code" :size="16" /><span>檢視</span></button>
          <span class="grow" />
          <button v-for="d in device.devices" :key="d.tab.id" class="ghost dtool" :title="d.tab.title" :aria-label="d.tab.title" data-testid="device-tool" @click="toggleDevice(d.tab.id)"><GameIcon :name="panelIcon(d.tab.icon)" :size="16" /><span>{{ d.tab.title }}</span><em v-if="d.badge" class="dbadge" data-testid="device-tool-badge">{{ d.badge > 99 ? '99+' : d.badge }}</em></button>
          <button class="ghost side-toggle" title="狀態欄" aria-label="狀態欄" @click="sideOpen = !sideOpen"><GameIcon name="sliders" :size="16" /><span>狀態欄</span></button>
          <button class="ghost" title="結束這局回到首頁（自動存檔已保存）" aria-label="離開" @click="home"><GameIcon name="close" :size="16" /><span>離開</span></button>
        </nav>
        <SceneBanner />
        <div v-if="!entries.length && !game.pending" class="empty">
          <p>故事從這裡開始。</p>
          <p class="small muted">輸入你想做的事，或直接按「送出」讓場景自然展開。</p>
        </div>
        <StoryEntry v-for="e in shownEntries" :key="e.entry.versionId" v-bind="e" />

        <article v-if="game.pending && !game.pending.reextract" class="entry pending">
          <p v-if="game.pending.input" class="input"><GameIcon name="right" :size="14" />{{ game.pending.input }}</p>
          <details v-if="game.pending.thinking" class="thinking small"><summary>思考過程</summary><pre>{{ game.pending.thinking }}</pre></details>
          <div class="body">
            <p v-for="(p, i) in game.pending.text.split(/\n+/).filter(Boolean)" :key="i">{{ p }}</p>
          </div>
          <p class="stage small"><span class="spinner" />{{ STAGE_TEXT[game.pending.stage] }}</p>
        </article>

        <!-- 再記一次：正文留在原地，這裡只顯示做到哪裡 -->
        <p v-if="game.pending?.reextract" class="stage small" data-testid="reextract-stage">
          <span class="spinner" />{{ STAGE_TEXT[game.pending.stage] }}
          <button class="small danger" @click="game.stop()">停止</button>
        </p>
        <p v-else-if="game.reextraction.missed" class="missed small" data-testid="reextract-missed">
          <span>⚠ 這一輪沒有記到</span>
          <ReextractButton @press="game.reextract()" />
        </p>
        <p v-if="game.rewound.length && !game.pending" class="rewound small muted" data-testid="rewound">
          已回到第 {{ game.rewound.at(-1)!.turn }} 輪之前（共倒回 {{ game.rewound.length }} 次）。倒回前的狀態留在另一個分支：
          <button class="small ghost" data-testid="unrewind" :disabled="game.busy" @click="game.unrewind()">切回倒回前</button>
        </p>
        <div v-if="game.error" class="error small" data-testid="turn-error">{{ game.error }}</div>
        <ul v-if="game.warnings.length && !game.pending" class="warnings small">
          <li v-for="(w, i) in game.warnings" :key="i">⚠ {{ w }}</li>
        </ul>
        <ConfirmCards @answer="answer" />
      </div>
    </main>

    <div v-if="sideOpen" class="side-mask" @click="sideOpen = false" />
    <aside class="side" :class="{ open: sideOpen }">
      <button class="ghost side-close" aria-label="收起側欄" @click="sideOpen = false"><GameIcon name="close" :size="14" /><span>關閉</span></button>
      <StatusPanel />
    </aside>

    <Transition name="device"><DeviceShell v-if="device.isOpen" class="device-slot" /></Transition>
    <DeviceNotices v-if="!device.isOpen" class="device-banners" />

    <footer class="inputbar">
      <ActionBar />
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
.tools { display: flex; align-items: center; gap: 2px; flex-wrap: wrap; position: sticky; top: 0; z-index: 2; padding: 6px 0; background: var(--bg); border-bottom: 1px solid #ffffff0d; }
.tools button { border-color: transparent; }
.side-toggle { display: none; }
.game.device-open { grid-template-columns: minmax(0, 1fr) 390px; }
.device-slot { grid-area: side; z-index: 8; margin: 8px; min-width: 0; }
.device-enter-active, .device-leave-active { transition: transform 0.24s cubic-bezier(0.2, 0.8, 0.3, 1), opacity 0.24s; }
.device-enter-from, .device-leave-to { transform: translateY(40px); opacity: 0; }
.device-banners { position: fixed; top: 56px; right: 14px; width: min(290px, calc(100vw - 28px)); z-index: 7; }
.dtool { position: relative; }
.dbadge { min-width: 16px; padding: 0 4px; border-radius: 8px; background: var(--accent); color: var(--bg); font-size: 11px; line-height: 16px; text-align: center; font-weight: 700; font-style: normal; }
.side-close, .side-mask { display: none; }
.story { grid-area: story; overflow-y: auto; padding: 0 20px; }
.column { max-width: 780px; margin: 0 auto; width: 100%; }
.side { grid-area: side; overflow-y: auto; padding: 12px; border-left: 1px solid var(--border); background: #0f0b16; }
.inputbar { grid-area: input; padding: 10px 20px 14px; border-top: 1px solid var(--border); background: #0d0a12f0; }
.inputbar .row { flex-wrap: nowrap; align-items: stretch; }
.inputbar textarea { flex: 1; min-height: 52px; }
.inputbar button { padding: 0 18px; }
.empty { text-align: center; padding: 18vh 0 0; color: var(--title); font-family: var(--font-story); font-size: 1.3rem; }
.entry { padding: 18px 0 14px; }
.input { display: flex; gap: 6px; align-items: baseline; color: var(--accent-2); font-size: var(--fs-sm); margin: 0 0 10px; }
.body { font-family: var(--font-story); font-size: var(--story-size); line-height: 1.95; }
.body p { margin: 0 0 0.85em; text-indent: 2em; }
.stage { color: var(--accent); display: flex; align-items: center; gap: 8px; }
.spinner { width: 12px; height: 12px; border: 2px solid var(--accent); border-right-color: transparent; border-radius: 50%; animation: spin 0.8s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.thinking pre { white-space: pre-wrap; color: var(--muted); max-height: 200px; overflow: auto; font-family: inherit; }
.error { white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; margin: 12px 0; padding: 8px 12px; border: 1px solid var(--danger); border-radius: var(--radius); color: var(--danger); background: #ff6b6b14; }
.missed { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; color: var(--warn); margin: 10px 0 0; }
.rewound { margin: 10px 0; padding: 6px 10px; border: 1px dashed var(--border); border-radius: var(--radius); }
.warnings { color: var(--warn); padding-left: 1.2em; margin: 8px 0 16px; }

@media (max-width: 900px) {
  .game, .game.device-open { grid-template-columns: minmax(0, 1fr); grid-template-areas: 'story' 'input'; }
  .device-slot { position: fixed; inset: 0; margin: 0; z-index: 20; border: 0; border-radius: 0; }
  .device-banners { top: 100px; left: 10px; right: 10px; width: auto; }
  .side { display: none; position: fixed; top: 93px; right: 0; bottom: 0; width: min(320px, 90vw); z-index: 5; box-shadow: -10px 0 30px #000a; }
  .side.open { display: block; }
  .side-toggle { display: inline-flex; }
  .side-mask { display: block; position: fixed; inset: 0; z-index: 4; background: #0006; }
  .game.side-open .tools { z-index: 6; }
  .side-close { display: inline-flex; margin-left: auto; margin-bottom: 8px; }
  .tools span:not(.grow) { display: none; }
  .tools button { padding-inline: 8px; }
  .dtool { margin-left: auto; }
  .side-close span { display: inline; }
}
</style>
