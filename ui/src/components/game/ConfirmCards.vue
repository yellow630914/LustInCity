<script setup lang="ts">
import { computed } from 'vue'
import GameIcon from '@/components/ui/GameIcon.vue'
import { useGame } from '@/stores/game'
import { useUi } from '@/stores/ui'

// 確認卡（01 章 §3.6）：重大變更要玩家自己按「確認」。卡片只讀 state.pending（存讀檔後仍在）；
// 能不能確認、確認後怎樣都在引擎。「稍後」只是把卡片收起來，請求仍在等待。
const emit = defineEmits<{ answer: [requestId: string, answer: 'confirm' | 'decline'] }>()
const game = useGame()
const ui = useUi()

const cards = computed(() => (game.view?.state.pending ?? []).filter((p) => !ui.deferred.includes(p.id)))

function later(id: string) {
  if (!ui.deferred.includes(id)) ui.deferred = [...ui.deferred, id]
}
</script>

<template>
  <section v-if="cards.length" class="confirms" aria-label="待確認">
    <article v-for="c in cards" :key="c.id" class="confirm-card" data-testid="confirm-card">
      <header>
        <GameIcon name="question" :size="16" />
        <h4>{{ c.title }}</h4>
      </header>
      <p v-if="c.summary" class="summary">{{ c.summary }}</p>
      <ul v-if="c.consequences.length" class="small conseq">
        <li v-for="(t, i) in c.consequences" :key="i">{{ t }}</li>
      </ul>
      <div class="row btns">
        <button class="primary small" :disabled="game.busy" @click="emit('answer', c.id, 'confirm')"><GameIcon name="check" :size="14" />確認</button>
        <button class="small danger" :disabled="game.busy" @click="emit('answer', c.id, 'decline')"><GameIcon name="close" :size="14" />拒絕</button>
        <button class="ghost small" :disabled="game.busy" @click="later(c.id)"><GameIcon name="clock" :size="14" />稍後</button>
      </div>
    </article>
  </section>
</template>

<style scoped>
.confirms { display: grid; gap: 8px; margin: 14px 0 18px; }
.confirm-card { border: 1px solid var(--accent); border-radius: 10px; padding: 10px 14px; background: var(--panel); box-shadow: var(--glow); }
.confirm-card header { display: flex; align-items: center; gap: 6px; color: var(--accent); }
.confirm-card h4 { margin: 0; color: var(--title); font-size: var(--fs-md); }
.summary { margin: 6px 0 0; }
.conseq { margin: 6px 0 0; padding-left: 1.2em; color: var(--warn); }
.btns { margin-top: 10px; gap: 6px; flex-wrap: wrap; }
</style>
