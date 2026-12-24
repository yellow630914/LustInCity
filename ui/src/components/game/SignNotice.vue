<script setup lang="ts">
import { computed } from 'vue'
import GameIcon from '@/components/ui/GameIcon.vue'
import { useGame } from '@/stores/game'
import { useUi } from '@/stores/ui'

// 最新一輪直接替玩家定下的事（例：簽約）：在正文下面告訴玩家，不想要就退回。要通知哪些、寫什麼由引擎決定
const props = defineProps<{ turn: number }>()
const game = useGame()
const ui = useUi()
const lines = computed(() => {
  void game.view
  return game.changesOf(props.turn).filter((c) => c.notice && !c.undone)
})

function back() {
  // 不能退回時按鈕照樣按得到（手機沒有滑鼠提示），按下去說理由
  if (game.rewindReason) return ui.notify(game.rewindReason)
  const typed = game.typedOf(props.turn)
  const why = game.rewind()
  if (why) return ui.notify(why)
  if (typed && !ui.draft.trim()) ui.draft = typed
}
</script>

<template>
  <section v-if="lines.length && !game.busy" class="notice" role="status" data-testid="sign-notice">
    <p v-for="l in lines" :key="l.eventId" class="line"><GameIcon name="check" :size="16" />{{ l.notice }}</p>
    <button :class="{ off: !!game.rewindReason }" :aria-disabled="!!game.rewindReason || undefined" :title="game.rewindReason ?? '狀態回到這一輪開始前；原本這一輪會留成另一個分支，可以切回來'" data-testid="sign-undo" @click="back"><GameIcon name="undo" :size="15" />不簽，回到這一輪之前</button>
  </section>
</template>

<style scoped>
.notice { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 12px; margin: 14px 0; padding: 12px 14px; border: 1px solid var(--warn); border-radius: var(--radius); background: var(--panel); }
.line { display: flex; gap: 8px; align-items: baseline; flex: 1 1 100%; margin: 0; font-weight: 700; color: var(--warn); overflow-wrap: anywhere; }
button { margin-left: auto; min-height: 40px; }
.off { opacity: 0.45; }
@media (max-width: 600px) { button { width: 100%; justify-content: center; } }
</style>
