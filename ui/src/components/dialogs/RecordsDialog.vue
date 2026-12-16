<script setup lang="ts">
import { computed, ref } from 'vue'
import Dialog from '../ui/Dialog.vue'
import { formatWorldTime } from '@engine/world/calendar'
import { useGame } from '@/stores/game'
import { useUi } from '@/stores/ui'

// 回合紀要：遊戲自動組裝的時間、地點、人物標籤與事實（02 章 §2.2.1）。點一筆跳到那一輪的正文。
const emit = defineEmits<{ close: [] }>()
const game = useGame()
const ui = useUi()
const q = ref('')
// 狀態物件本身不換（引擎直接改它），淺複製一份，tick 變了下游的 computed 才會重算
const st = computed(() => (game.view ? { ...game.view.state } : undefined))
const locName = (id: string) => game.placeName(id)
const list = computed(() => {
  const s = q.value.trim()
  const all = [...(st.value?.records ?? [])].reverse()
  return s ? all.filter((r) => r.text.includes(s) || r.narrativeLine.includes(s) || r.characters.some((c) => c.name.includes(s)) || r.facts.some((f) => f.includes(s))) : all
})

function jump(turn: number) {
  emit('close')
  requestAnimationFrame(() => document.getElementById(`turn-${turn}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
}
</script>

<template>
  <Dialog title="回合紀要" icon="bookmark" width="760px" @close="emit('close')">
    <input v-model="q" class="search" placeholder="搜尋人物、事件、事實" />
    <ul class="records">
      <li v-for="r in list" :key="r.id" @click="jump(r.turn)">
        <div class="row small head">
          <strong>第 {{ r.turn }} 輪</strong>
          <span class="muted">{{ formatWorldTime(game.view?.world.calendar, r.time) }} · {{ locName(r.location) }}</span>
          <span v-for="c in r.characters" :key="c.id" class="chip" :title="game.personName(c.id)" @click.stop="ui.open('character', { id: c.id })">#{{ c.name }}</span>
        </div>
        <p>{{ r.narrativeLine || r.text }}</p>
        <ul v-if="r.facts.length" class="facts small muted"><li v-for="(f, i) in r.facts" :key="i">{{ f }}</li></ul>
      </li>
      <li v-if="!list.length" class="muted">沒有紀要。</li>
    </ul>
  </Dialog>
</template>

<style scoped>
.search { width: 100%; margin-bottom: 10px; }
.records { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
.records > li { padding: 8px 10px; border: 1px solid var(--border); border-radius: var(--radius); cursor: pointer; }
.records > li:hover { border-color: var(--accent); }
.records p { margin: 4px 0 0; }
.facts { margin: 4px 0 0; padding-left: 1.2em; }
.head .chip { cursor: pointer; }
</style>
