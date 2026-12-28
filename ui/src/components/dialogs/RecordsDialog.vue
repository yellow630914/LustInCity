<script setup lang="ts">
import { computed, ref } from 'vue'
import Dialog from '../ui/Dialog.vue'
import { formatMemoryTime } from '@engine/world/calendar'
import { chaptersOf, CHAPTER_TURNS } from '@engine/modules/core'
import { useGame } from '@/stores/game'
import { useUi } from '@/stores/ui'

// 回合紀要：遊戲自動組裝的時間、地點、人物標籤與事實（02 章 §2.2.1）。點一筆跳到那一輪的正文。
const emit = defineEmits<{ close: [] }>()
const game = useGame()
const ui = useUi()
const q = ref('')
const page = ref<'records' | 'chapters'>('records')
// 狀態物件本身不換（引擎直接改它），淺複製一份，tick 變了下游的 computed 才會重算
const st = computed(() => (game.view ? { ...game.view.state } : undefined))
const locName = (id: string) => game.placeName(id)
const list = computed(() => {
  const s = q.value.trim()
  const all = [...(st.value?.records ?? [])].reverse()
  return s ? all.filter((r) => r.text.includes(s) || r.narrativeLine.includes(s) || r.characters.some((c) => c.name.includes(s)) || r.facts.some((f) => f.includes(s))) : all
})

const chapters = computed(() => (st.value ? chaptersOf(st.value).slice().reverse() : []))
const chapterList = computed(() => {
  const s = q.value.trim()
  return s ? chapters.value.filter((c) => c.text.includes(s) || c.keyFacts.some((f) => f.includes(s))) : chapters.value
})
const personName = (id: string) => game.personName(id)

function jump(turn: number) {
  emit('close')
  requestAnimationFrame(() => document.getElementById(`turn-${turn}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
}
</script>

<template>
  <Dialog title="回合紀要" icon="bookmark" width="760px" @close="emit('close')">
    <nav class="row tabs pages">
      <button :class="{ active: page === 'records' }" @click="page = 'records'">回合紀要</button>
      <button :class="{ active: page === 'chapters' }" @click="page = 'chapters'">章節</button>
    </nav>
    <input v-model="q" class="search" :placeholder="page === 'chapters' ? '搜尋摘要與重要事實' : '搜尋人物、事件、事實'" />
    <ul v-if="page === 'chapters'" class="records">
      <li v-for="c in chapterList" :key="c.id" data-testid="chapter" @click="jump(c.fromTurn)">
        <div class="row small head">
          <strong>第 {{ c.fromTurn }}–{{ c.toTurn }} 輪</strong>
          <span class="muted">{{ formatMemoryTime(game.view?.world.calendar, c.fromTime) }}–{{ formatMemoryTime(game.view?.world.calendar, c.toTime) }}</span>
        </div>
        <p class="text">{{ c.text }}</p>
        <ul v-if="c.keyFacts.length" class="facts small muted"><li v-for="(f, i) in c.keyFacts" :key="i">{{ f }}</li></ul>
        <div v-if="c.characters.length" class="row small head chips">
          <span v-for="id in c.characters" :key="id" class="chip" @click.stop="ui.open('character', { id })">#{{ personName(id) }}</span>
        </div>
      </li>
      <li v-if="!chapterList.length" class="muted">{{ chapters.length ? '沒有符合的章節。' : `還沒有章節摘要（每 ${CHAPTER_TURNS} 輪或每過一個遊戲週整理一次）。` }}</li>
    </ul>
    <ul v-else class="records">
      <li v-for="r in list" :key="r.id" @click="jump(r.turn)">
        <div class="row small head">
          <strong>第 {{ r.turn }} 輪</strong>
          <span class="muted">{{ formatMemoryTime(game.view?.world.calendar, r.time) }} · {{ locName(r.location) }}</span>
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
.pages { margin-bottom: 10px; }
.text { white-space: pre-wrap; overflow-wrap: anywhere; }
.chips { margin-top: 4px; flex-wrap: wrap; }
.facts { overflow-wrap: anywhere; }
.search { width: 100%; margin-bottom: 10px; }
.records { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
.records > li { padding: 8px 10px; border: 1px solid var(--border); border-radius: var(--radius); cursor: pointer; }
.records > li:hover { border-color: var(--accent); }
.records p { margin: 4px 0 0; }
.facts { margin: 4px 0 0; padding-left: 1.2em; }
.head .chip { cursor: pointer; }
</style>
