<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import GameIcon from '@/components/ui/GameIcon.vue'
import { useGame } from '@/stores/game'
import { useUi } from '@/stores/ui'

// 最新一輪直接定下的事（玩家說了就簽的、正文替主角決定的）：在正文下面合成一塊告訴玩家，不想要就退回。
// 要通知哪些、寫什麼由引擎決定
const props = defineProps<{ turn: number }>()
const game = useGame()
const ui = useUi()
const lines = computed(() => {
  void game.view
  return game.changesOf(props.turn).filter((c) => c.notice && !c.undone)
})
// 有一件不是玩家自己說的（正文寫的，含它帶出的後續）就換成「發生了」的說法
const story = computed(() => lines.value.some((l) => l.told))

// 出現時保證看得到（正文長、下面又有變化清單時，不捲的話會在畫面外）
const box = ref<HTMLElement | null>(null)
watch(() => !game.busy && lines.value.length > 0, async (on) => {
  if (!on) return
  await nextTick()
  box.value?.scrollIntoView({ block: 'nearest' })
}, { immediate: true })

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
  <section v-if="lines.length && !game.busy" ref="box" class="notice" role="status" data-testid="sign-notice">
    <p v-if="story" class="head">這一輪發生了：</p>
    <p v-for="l in lines" :key="l.eventId" class="line" data-testid="notice-line"><GameIcon :name="story ? 'warning' : 'check'" :size="16" />{{ l.notice }}</p>
    <button :class="{ off: !!game.rewindReason }" :aria-disabled="!!game.rewindReason || undefined" :title="game.rewindReason ?? '狀態回到這一輪開始前；原本這一輪會留成另一個分支，可以切回來'" data-testid="sign-undo" @click="back"><GameIcon name="undo" :size="15" />{{ story ? '不要這樣' : '不簽' }}，回到這一輪之前</button>
  </section>
</template>

<style scoped>
.notice { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 12px; margin: 14px 0; padding: 12px 14px; border: 1px solid var(--warn); border-radius: var(--radius); background: var(--panel); }
.head { flex: 1 1 100%; margin: 0; font-weight: 700; color: var(--title); }
.line { display: flex; gap: 8px; align-items: baseline; flex: 1 1 100%; margin: 0; font-weight: 700; color: var(--warn); overflow-wrap: anywhere; }
.line svg { flex: none; align-self: center; }
button { margin-left: auto; min-height: 40px; }
.off { opacity: 0.45; }
@media (max-width: 600px) { button { width: 100%; justify-content: center; } }
</style>
