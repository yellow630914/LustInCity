<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import GameIcon from '@/components/ui/GameIcon.vue'
import StoryEntry from '@/components/game/StoryEntry.vue'
import StatusPanel from '@/components/game/StatusPanel.vue'
import { useGame } from '@/stores/game'
import { useUi } from '@/stores/ui'

// 遊戲主畫面：上方工具列、中間正文、右邊狀態欄、下方輸入框。其他功能開在對話框裡。
const game = useGame()
const ui = useUi()
const input = ref('')
const story = ref<HTMLElement | null>(null)
const sideOpen = ref(false)

// 狀態物件本身不換（引擎直接改它），淺複製一份，tick 變了下游的 computed 才會重算
const st = computed(() => (game.view ? { ...game.view.state } : undefined))
const entries = computed(() => {
  const s = st.value
  if (!s) return []
  return s.narrative.map((e, i) => {
    const record = s.records.find((r) => r.id === e.recordId)
    const loc = record ? game.view!.world.locations[record.location]?.name ?? record.location : ''
    return { entry: e, record, location: loc, last: i === s.narrative.length - 1 }
  })
})

const STAGE_TEXT: Record<string, string> = {
  intent: '理解你的行動…',
  resolve: '判定結果…',
  narration: '寫正文…',
  extraction: '整理紀要…',
  bookkeeping: '記錄中…',
}

async function scrollToEnd() {
  await nextTick()
  const el = story.value
  if (el) el.scrollTop = el.scrollHeight
}
watch(() => [entries.value.length, game.pending?.text.length], scrollToEnd)

async function send() {
  const text = input.value.trim()
  if (game.busy) return
  if (!game.aiReady) {
    ui.notify('還沒設定 AI 服務')
    ui.open('settings')
    return
  }
  input.value = ''
  await game.send(text)
  if (game.error) input.value = text
}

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

function quickSave() {
  const err = game.save('quick', '快速存檔')
  ui.notify(err ?? '已快速存檔')
}

if (!game.session) ui.screen = 'home'
</script>

<template>
  <div v-if="st" class="game">
    <header class="bar">
      <button class="ghost brand" title="回到首頁（自動存檔已保存）" @click="home"><span>魔都迷途</span></button>
      <span class="grow" />
      <nav class="tools">
        <button class="ghost" title="快速存檔" @click="quickSave"><GameIcon name="save" :size="16" /><span>存檔</span></button>
        <button class="ghost" title="存檔與讀檔" @click="ui.open('saves', { mode: 'save' })"><GameIcon name="saves" :size="16" /><span>存讀檔</span></button>
        <button class="ghost" title="人物" @click="ui.open('character', { id: 'pc' })"><GameIcon name="users" :size="16" /><span>人物</span></button>
        <button class="ghost" title="世界書" @click="ui.open('world')"><GameIcon name="globe" :size="16" /><span>世界書</span></button>
        <button class="ghost" title="提示詞" @click="ui.open('prompts')"><GameIcon name="notes" :size="16" /><span>提示詞</span></button>
        <button class="ghost" title="檢視上一輪送出的提示詞" @click="ui.open('inspect')"><GameIcon name="code" :size="16" /><span>檢視</span></button>
        <button class="ghost" title="設定" @click="ui.open('settings')"><GameIcon name="settings" :size="16" /><span>設定</span></button>
        <button class="ghost side-toggle" title="狀態欄" @click="sideOpen = !sideOpen"><GameIcon name="sliders" :size="16" /></button>
      </nav>
    </header>

    <main ref="story" class="story">
      <div class="column">
        <div v-if="!entries.length && !game.pending" class="empty">
          <p>故事從這裡開始。</p>
          <p class="small muted">輸入你想做的事，或直接按「送出」讓場景自然展開。</p>
        </div>
        <StoryEntry v-for="e in entries" :key="e.entry.versionId" v-bind="e" />

        <article v-if="game.pending" class="entry pending">
          <p v-if="game.pending.input" class="input"><GameIcon name="right" :size="14" />{{ game.pending.input }}</p>
          <details v-if="game.pending.thinking" class="thinking small"><summary>思考過程</summary><pre>{{ game.pending.thinking }}</pre></details>
          <div class="body">
            <p v-for="(p, i) in game.pending.text.split(/\n+/).filter(Boolean)" :key="i">{{ p }}</p>
          </div>
          <p class="stage small"><span class="spinner" />{{ STAGE_TEXT[game.pending.stage] }}</p>
        </article>

        <div v-if="game.error" class="error small">{{ game.error }}</div>
        <ul v-if="game.warnings.length && !game.pending" class="warnings small">
          <li v-for="(w, i) in game.warnings" :key="i">⚠ {{ w }}</li>
        </ul>
      </div>
    </main>

    <aside class="side" :class="{ open: sideOpen }"><StatusPanel /></aside>

    <footer class="inputbar">
      <div class="column row">
        <textarea
          v-model="input"
          rows="2"
          placeholder="你想做什麼？（Enter 送出，Shift+Enter 換行）"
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
  grid-template-rows: auto minmax(0, 1fr) auto;
  grid-template-areas: 'bar bar' 'story side' 'input side';
  background: radial-gradient(ellipse at 30% -20%, #ff5fa214, transparent 50%), var(--bg);
}
.bar { grid-area: bar; display: flex; align-items: center; gap: 8px; padding: 6px 12px; border-bottom: 1px solid var(--border); background: #0d0a12e6; }
.brand { border: none; font-size: var(--fs-lg); font-weight: 900; color: #ffe6f1; text-shadow: 0 0 10px #ff5fa2; letter-spacing: 0.1em; }
.tools { display: flex; gap: 2px; flex-wrap: wrap; }
.tools button { border-color: transparent; }
.side-toggle { display: none; }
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
.error { margin: 12px 0; padding: 8px 12px; border: 1px solid var(--danger); border-radius: var(--radius); color: var(--danger); background: #ff6b6b14; }
.warnings { color: var(--warn); padding-left: 1.2em; margin: 8px 0 16px; }

@media (max-width: 900px) {
  .game { grid-template-columns: minmax(0, 1fr); grid-template-areas: 'bar' 'story' 'input'; }
  .side { display: none; position: fixed; top: 48px; right: 0; bottom: 0; width: min(320px, 90vw); z-index: 5; box-shadow: -10px 0 30px #000a; }
  .side.open { display: block; }
  .side-toggle { display: inline-flex; }
  .tools span { display: none; }
}
</style>
