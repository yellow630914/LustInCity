<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import Dialog from '../ui/Dialog.vue'
import GameIcon from '../ui/GameIcon.vue'
import RecallTrace from '../game/RecallTrace.vue'
import { useGame } from '@/stores/game'
import { useSettings } from '@/stores/settings'
import { useUi } from '@/stores/ui'

// 檢視上一輪送出的提示詞（除錯用）：三個任務的 system / user 與世界書注入
const emit = defineEmits<{ close: [] }>()
const game = useGame()
const ui = useUi()
const settings = useSettings()
const last = computed(() => game.last)
const TASKS = [
  { id: 'intent', name: '意圖解析' },
  { id: 'narration', name: '敘事正文' },
  { id: 'extraction', name: '記憶萃取' },
  { id: 'summarization', name: '章節摘要' },
] as const
const task = ref<(typeof TASKS)[number]['id']>('narration')
// 章節摘要（與人物筆記整理）在 memoryPrompts，依送出順序
const memIdx = ref(0)
const memCount = computed(() => last.value?.memoryPrompts?.length ?? 0)
watch([last, memCount], () => { memIdx.value = 0 })
const prompt = computed(() =>
  task.value === 'summarization' ? last.value?.memoryPrompts?.[memIdx.value] : last.value?.prompts[task.value as 'intent' | 'narration' | 'extraction'],
)
const available = (id: (typeof TASKS)[number]['id']) => (id === 'summarization' ? memCount.value > 0 : !!last.value?.prompts[id])
const pack = computed(() => prompt.value?.pack as unknown as Record<string, unknown> | undefined)
// 最近正文的窗（ADR 0034）：pack.recent 的 covers 是 turn:n，取最小與最大的輪次
const windowLine = computed(() => {
  const p = prompt.value?.pack as { recent?: { covers?: string[] }[]; window?: { cap: number; dropped: number } } | undefined
  if (!p?.window) return ''
  const turns = (p.recent ?? []).flatMap((u) => u.covers ?? []).map((c) => /^turn:(\d+)$/.exec(c)?.[1]).filter(Boolean).map(Number)
  if (!turns.length) return `最近正文：無（讓出 ${p.window.dropped} 段）`
  return `最近正文：第 ${Math.min(...turns)}–${Math.max(...turns)} 輪（讓出 ${p.window.dropped} 段）`
})

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    ui.notify('已複製')
  } catch {
    ui.notify('複製失敗')
  }
}
</script>

<template>
  <Dialog title="檢視提示詞" icon="code" width="960px" @close="emit('close')">
    <details class="brief trial" data-testid="trial">
      <summary>試驗中的記錄方式（ADR 0069，下一輪起生效）</summary>
      <label class="row small"><input v-model="settings.extractionGroups" type="checkbox" data-testid="extraction-groups" />萃取分三組送（約多六成用量，等待較短）</label>
      <label class="row small"><input v-model="settings.extractionAudit" type="checkbox" data-testid="extraction-audit" />記完再對一次，提醒可能漏掉的（每輪多呼叫一次萃取的模型）</label>
    </details>
    <p v-if="!last" class="muted">這一局還沒有跑過任何一輪（讀檔後也要再跑一輪才看得到）。</p>
    <template v-else>
      <nav class="row tabs pages">
        <button v-for="t in TASKS" :key="t.id" :class="{ active: task === t.id }" :disabled="!available(t.id)" @click="task = t.id">{{ t.name }}</button>
        <template v-if="task === 'summarization' && memCount > 1">
          <button v-for="n in memCount" :key="n" class="small" :class="{ active: memIdx === n - 1 }" @click="memIdx = n - 1">{{ n }}</button>
        </template>
        <span class="grow" />
        <span class="muted small">第 {{ last.turn }} 輪 · 結束原因 {{ last.stopReason || '—' }}</span>
      </nav>
      <details class="brief">
        <summary>引擎判定摘要（NarrativeBrief）</summary>
        <pre>{{ JSON.stringify(last.brief, null, 2) }}</pre>
      </details>
      <details v-if="last.unlisted?.length" class="brief" data-testid="unlisted">
        <summary>沒有列在本輪變化的（{{ last.unlisted.length }}）：本來就是那樣，或時間對不上，對遊戲沒有影響</summary>
        <ul class="muted small"><li v-for="(t, i) in last.unlisted" :key="i">{{ t }}</li></ul>
      </details>
      <ul v-if="last.warnings.length" class="warn-text small"><li v-for="(w, i) in last.warnings" :key="i">{{ w }}</li></ul>
      <details v-if="last.errors?.length" class="brief" data-testid="raw-errors" open>
        <summary>原始錯誤（{{ last.errors.length }}）</summary>
        <div v-for="(e, i) in last.errors" :key="i" class="err">
          <strong>{{ e.where }}</strong>
          <pre>{{ e.detail }}</pre>
        </div>
      </details>
      <p v-if="last.quiet && (task === 'narration' || task === 'extraction')" class="muted small" data-testid="quiet-note">這一輪是安靜的一輪：沒有呼叫正文與萃取，正文由引擎照判定摘要寫成系統紀錄。按「重生成」才會寫真正的正文。</p>
      <template v-if="prompt && !(last.quiet && task === 'narration')">
        <RecallTrace v-if="prompt.recall" :recall="prompt.recall" />
        <p v-if="windowLine" class="muted small" data-testid="pack-window">{{ windowLine }}</p>
        <details v-if="pack" class="brief">
          <summary>context 打包結果</summary>
          <pre>{{ JSON.stringify(pack, (k, v) => (typeof v === 'string' && v.length > 300 ? `${v.slice(0, 300)}…` : v), 2) }}</pre>
        </details>
        <h4 class="row">system <span class="muted small">{{ prompt.system.length }} 字</span><button class="ghost small" @click="copy(prompt.system)"><GameIcon name="copy" :size="13" /></button></h4>
        <pre class="text">{{ prompt.system }}</pre>
        <h4 class="row">user <span class="muted small">{{ prompt.user.length }} 字</span><button class="ghost small" @click="copy(prompt.user)"><GameIcon name="copy" :size="13" /></button></h4>
        <pre class="text">{{ prompt.user }}</pre>
      </template>
    </template>
  </Dialog>
</template>

<style scoped>
.pages { margin-bottom: 10px; }
.brief { margin: 6px 0; }
.trial label { flex-wrap: nowrap; align-items: baseline; margin-top: 4px; }
.trial input { flex: none; }
.brief pre, .text { white-space: pre-wrap; word-break: break-word; font-size: var(--fs-sm); background: #00000040; border: 1px solid var(--border); border-radius: var(--radius); padding: 10px; max-height: 46vh; overflow: auto; }
.err { margin: 6px 0; }
.err pre { margin: 2px 0 0; }
h4 { margin: 14px 0 6px; color: var(--accent-2); }
</style>
