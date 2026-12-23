<script setup lang="ts">
import Prose from './Prose.vue'
import ChoiceCard from './ChoiceCard.vue'
import GameIcon from '@/components/ui/GameIcon.vue'
import { useGame } from '@/stores/game'

// 正在寫的這一輪
const game = useGame()
const STAGE_TEXT: Record<string, string> = {
  intent: '理解你的行動…',
  choice: '等你挑怎麼寫…',
  resolve: '判定結果…',
  narration: '寫正文…',
  extraction: '整理紀要…',
  bookkeeping: '記錄中…',
  memory: '整理記憶中…',
}
</script>

<template>
  <article v-if="game.pending && !game.pending.reextract" class="entry pending">
    <p v-if="game.pending.input" class="input"><GameIcon name="right" :size="14" />{{ game.pending.input }}</p>
    <details v-if="game.pending.thinking" class="thinking small"><summary>思考過程</summary><pre>{{ game.pending.thinking }}</pre></details>
    <div class="body"><Prose :body="game.pending.text" /></div>
    <ChoiceCard v-if="game.choice" :key="game.choice.draft.title" :draft="game.choice.draft" />
    <p class="stage small"><span class="spinner" />{{ STAGE_TEXT[game.pending.stage] }}</p>
  </article>
  <!-- 再記一次：正文留在原地，這裡只顯示做到哪裡 -->
  <p v-else-if="game.pending" class="stage small" data-testid="reextract-stage">
    <span class="spinner" />{{ STAGE_TEXT[game.pending.stage] }}
    <button class="small danger" @click="game.stop()">停止</button>
  </p>
</template>

<style scoped>
.entry { padding: 18px 0 14px; }
.input { display: flex; gap: 6px; align-items: baseline; color: var(--accent-2); font-size: var(--fs-sm); margin: 0 0 10px; }
.body { font-family: var(--font-story); font-size: var(--story-size); line-height: 1.95; }
.body :deep(p) { margin: 0 0 0.85em; text-indent: 2em; }
.stage { color: var(--accent); display: flex; align-items: center; gap: 8px; }
.spinner { width: 12px; height: 12px; border: 2px solid var(--accent); border-right-color: transparent; border-radius: 50%; animation: spin 0.8s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.thinking pre { white-space: pre-wrap; color: var(--muted); max-height: 200px; overflow: auto; font-family: inherit; }
</style>
