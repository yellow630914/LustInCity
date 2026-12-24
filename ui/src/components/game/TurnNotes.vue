<script setup lang="ts">
import ConfirmCards from './ConfirmCards.vue'
import ReextractButton from './ReextractButton.vue'
import { useSubmit } from '@/composables/useSubmit'
import { useGame } from '@/stores/game'

// 正文下面的狀況：沒有記到、倒回、錯誤、警告、確認卡
const game = useGame()
const { submit, send } = useSubmit()
const answer = (id: string, ans: 'confirm' | 'decline') => submit((t) => game.answer(id, ans, t))
</script>

<template>
  <p v-if="!game.pending && game.reextraction.missed" class="missed small" data-testid="reextract-missed">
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
  <ConfirmCards @answer="answer" @submit="send" />
</template>

<style scoped>
.error { white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; margin: 12px 0; padding: 8px 12px; border: 1px solid var(--danger); border-radius: var(--radius); color: var(--danger); background: #ff6b6b14; }
.missed { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; color: var(--warn); margin: 10px 0 0; }
.rewound { margin: 10px 0; padding: 6px 10px; border: 1px dashed var(--border); border-radius: var(--radius); }
.warnings { color: var(--warn); padding-left: 1.2em; margin: 8px 0 16px; }
</style>
