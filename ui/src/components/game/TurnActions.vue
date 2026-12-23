<script setup lang="ts">
import { computed } from 'vue'
import ReextractButton from './ReextractButton.vue'
import GameIcon from '@/components/ui/GameIcon.vue'
import { useGame } from '@/stores/game'
import { useUi } from '@/stores/ui'

// 最新一輪的版本切換、重生成、再記一次、重新判定、倒回
const props = defineProps<{ turn: number }>()
const game = useGame()
const ui = useUi()
const versions = computed(() => {
  void game.view
  return game.versionsOf(props.turn)
})
const curIdx = computed(() => versions.value.findIndex((v) => v.current))
const current = computed(() => versions.value[curIdx.value])
const prev = computed(() => (curIdx.value > 0 ? versions.value[curIdx.value - 1] : undefined))
const next = computed(() => (curIdx.value >= 0 ? versions.value[curIdx.value + 1] : undefined))
/** 重新判定會退掉這一輪之後傳、還沒寫進故事的訊息：先問一聲 */
function rejudge() {
  // 不能重新判定時按鈕照樣按得到（手機沒有滑鼠提示），按下去說理由
  if (!game.swipe.canRejudge) return ui.notify(game.swipe.reason ?? '這一輪不能重新判定')
  const lost = (game.first.find((c) => c.type === 'tell_chats')?.params?.ids as string[] | undefined)?.length
  if (lost && !confirm(`重新判定會退掉還沒寫進故事的 ${lost} 則訊息（切回原本那一版還在）。要繼續嗎？`)) return
  game.rejudge()
}
</script>

<template>
  <span v-if="versions.length > 1" class="versions" data-testid="version-switch">
    <button class="ghost small" data-testid="version-prev" aria-label="上一版" :disabled="game.busy || !prev" @click="prev && game.switchTo(prev.versionId)">‹</button>
    <span class="num">{{ current?.index }}/{{ versions.length }}</span>
    <button class="ghost small" data-testid="version-next" aria-label="下一版" :disabled="game.busy || !next" @click="next && game.switchTo(next.versionId)">›</button>
  </span>
  <button class="ghost small" :disabled="game.busy || !game.swipe.canRegenerate" :title="game.busy || game.swipe.canRegenerate ? '判定不變，只重寫這段正文' : game.swipe.reason" @click="game.regenerate()"><GameIcon name="refresh" :size="14" />重生成</button>
  <ReextractButton @press="game.reextract()" />
  <button class="ghost small" :disabled="game.busy" :class="{ off: !game.swipe.canRejudge }" :aria-disabled="!game.swipe.canRejudge || undefined" :title="game.busy || game.swipe.canRejudge ? '回到這一輪開始前，用同樣的輸入整輪重跑，結果可能不同' : game.swipe.reason" @click="rejudge"><GameIcon name="shuffle" :size="14" />重新判定</button>
  <button class="ghost small" :disabled="game.busy || !!game.rewindReason" :title="game.busy ? '這一輪還在進行' : game.rewindReason ?? '狀態回到這一輪開始前，不重跑；原本這一輪會留成另一個分支，可以切回來。你手動改過的資料會留著。'" data-testid="rewind" @click="game.rewind()"><GameIcon name="undo" :size="14" />回到這一輪之前</button>
</template>

<style scoped>
.off { opacity: 0.45; }
.versions { display: inline-flex; align-items: center; gap: 2px; }
.versions .num { font-variant-numeric: tabular-nums; min-width: 2.6em; text-align: center; }
</style>
