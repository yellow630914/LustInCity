<script setup lang="ts">
import { computed } from 'vue'
import type { ConfirmationRequest } from '@engine/kernel/types'
import GameIcon from '@/components/ui/GameIcon.vue'
import { useGame } from '@/stores/game'

// 確認卡（01 章 §3.6）：重大變更要玩家自己按。卡片只讀 state.pending（存讀檔後仍在）；
// 能不能確認、確認後怎樣、按鈕寫什麼、不回答會怎樣都在引擎。請求只活這一輪；玩家下一次送出判定完，沒回答的就作廢。
// 只有一張時按下就送；兩張以上各自選好再一次送出（沒選的作廢）。
const emit = defineEmits<{ answer: [requestId: string, answer: 'confirm' | 'decline']; submit: [] }>()
const game = useGame()

type Card = ConfirmationRequest & { confirmLabel?: string; declineLabel?: string; unanswered?: string }
const cards = computed<Card[]>(() => [...(game.view?.state.pending ?? [])]) // 複製一份：引擎就地改陣列，同一個參照 computed 不會通知畫面
const many = computed(() => cards.value.length > 1)
const chosen = computed(() => cards.value.filter((c) => game.picks[c.id]).length)

/** 不回答會怎樣：引擎沒寫的就是作廢 */
const ifNone = (c: Card) => `${(c.unanswered ?? '這一輪沒有回答，下一輪就作廢').replace(/。$/, '')}。`

function press(c: Card, ans: 'confirm' | 'decline') {
  if (many.value) game.pick(c.id, ans)
  else emit('answer', c.id, ans)
}
</script>

<template>
  <section v-if="cards.length" class="confirms" aria-label="待確認">
    <article v-for="c in cards" :key="c.id" class="confirm-card" :class="{ picked: many && game.picks[c.id] }" data-testid="confirm-card">
      <header>
        <GameIcon name="question" :size="16" />
        <h4>{{ c.title }}</h4>
      </header>
      <p v-if="c.summary" class="summary">{{ c.summary }}</p>
      <ul v-if="c.consequences.length" class="small conseq">
        <li v-for="(t, i) in c.consequences" :key="i">{{ t }}</li>
      </ul>
      <div class="row btns">
        <button class="small yes" :class="{ primary: !many || game.picks[c.id] === 'confirm' }" :aria-pressed="many ? game.picks[c.id] === 'confirm' : undefined" :disabled="game.busy" @click="press(c, 'confirm')"><GameIcon name="check" :size="14" />{{ c.confirmLabel ?? '確認' }}</button>
        <button class="small danger no" :class="{ on: many && game.picks[c.id] === 'decline' }" :aria-pressed="many ? game.picks[c.id] === 'decline' : undefined" :disabled="game.busy" @click="press(c, 'decline')"><GameIcon name="close" :size="14" />{{ c.declineLabel ?? '拒絕' }}</button>
      </div>
      <p v-if="many && !game.picks[c.id]" class="small hint unpicked" data-testid="confirm-unpicked">還沒選：就這樣送出的話，{{ c.unanswered ? ifNone(c) : '這一張作廢。' }}</p>
    </article>
    <div v-if="many" class="send">
      <button class="primary small" data-testid="confirm-submit" :disabled="game.busy || !chosen" @click="emit('submit')">確定回答（{{ chosen }}/{{ cards.length }}）</button>
    </div>
    <p class="small muted hint" data-testid="confirm-hint">{{ many ? '每一張選好再送出；也可以直接打字回答。' : `也可以直接打字回答；${ifNone(cards[0]!)}` }}</p>
  </section>
</template>

<style scoped>
.confirms { display: grid; gap: 8px; margin: 14px 0 18px; }
.confirm-card { border: 1px solid var(--accent); border-radius: 10px; padding: 10px 14px; background: var(--panel); box-shadow: var(--glow); min-width: 0; overflow-wrap: anywhere; }
.confirm-card header { display: flex; align-items: center; gap: 6px; color: var(--accent); }
.confirm-card h4 { margin: 0; color: var(--title); font-size: var(--fs-md); }
.summary { margin: 6px 0 0; }
.conseq { margin: 6px 0 0; padding-left: 1.2em; color: var(--warn); }
.hint { margin: 6px 0 0; }
.btns { margin-top: 10px; gap: 6px; flex-wrap: wrap; }
.no.on { background: var(--danger); color: var(--bg); }
.unpicked { color: var(--warn); }
/* 卡片多、超出畫面時送出鈕跟著停在正文下緣（不蓋到輸入框） */
.send { position: sticky; bottom: 0; display: flex; justify-content: flex-end; padding: 6px 0; background: var(--bg); }
</style>
