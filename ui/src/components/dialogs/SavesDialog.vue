<script setup lang="ts">
import { computed, ref } from 'vue'
import Dialog from '../ui/Dialog.vue'
import GameIcon from '../ui/GameIcon.vue'
import { AUTO_SLOT, useGame } from '@/stores/game'
import { downloadText, pickTextFile, useUi } from '@/stores/ui'

// 存讀檔：存檔在這個瀏覽器的 IndexedDB，可以匯出成檔案
const props = withDefaults(defineProps<{ mode?: 'save' | 'load' }>(), { mode: 'load' })
const emit = defineEmits<{ close: [] }>()
const game = useGame()
const ui = useUi()
const mode = ref(props.mode)
const title = ref('')

const list = computed(() => [...game.saves].sort((a, b) => b.savedAt - a.savedAt))
const fmt = (t: number) => new Date(t).toLocaleString('zh-TW', { hour12: false })

async function newSlot() {
  const err = await game.save(`s${Date.now().toString(36)}`, title.value.trim() || undefined)
  ui.notify(err ?? '已存檔')
  title.value = ''
}
async function overwrite(slot: string, name: string) {
  if (!confirm(`覆蓋「${name}」？`)) return
  const err = await game.save(slot)
  ui.notify(err ?? '已存檔')
}
async function load(slot: string) {
  if (game.session && !confirm('讀取這個存檔？目前的進度若沒存，只會留在自動存檔裡。')) return
  const err = await game.load(slot)
  if (err) {
    ui.notify(err)
    return
  }
  emit('close')
  ui.screen = 'game'
}
async function remove(slot: string, name: string) {
  if (!confirm(`刪除「${name}」？`)) return
  const err = await game.removeSave(slot)
  if (err) ui.notify(err)
}
async function exportSlot(slot: string, name: string) {
  const r = await game.exportSave(slot)
  if (r.text) downloadText(`魔都迷途-${name}.json`, r.text)
  else ui.notify(r.error ?? '匯出失敗')
}
async function doImport() {
  const f = await pickTextFile()
  if (!f) return
  const err = await game.importSave(f.text, `s${Date.now().toString(36)}`)
  if (err) {
    ui.notify(err)
    return
  }
  emit('close')
  ui.screen = 'game'
}
</script>

<template>
  <Dialog title="存檔" icon="saves" width="720px" @close="emit('close')">
    <template #actions>
      <button class="ghost small" @click="doImport"><GameIcon name="upload" :size="14" />匯入存檔</button>
    </template>
    <nav class="row tabs pages">
      <button :class="{ active: mode === 'save' }" :disabled="!game.session" @click="mode = 'save'"><GameIcon name="save" :size="15" />存檔</button>
      <button :class="{ active: mode === 'load' }" @click="mode = 'load'"><GameIcon name="load" :size="15" />讀檔</button>
    </nav>

    <div v-if="mode === 'save' && game.session" class="row new">
      <input v-model="title" class="grow" placeholder="存檔名稱（可留空）" @keydown.enter="newSlot" />
      <button class="primary" @click="newSlot"><GameIcon name="plus" :size="15" />存成新檔</button>
    </div>

    <ul class="saves">
      <li v-for="s in list" :key="s.slot" class="row">
        <div class="grow">
          <strong>{{ s.title }}</strong>
          <span v-if="s.slot === AUTO_SLOT" class="chip small">自動</span>
          <span v-if="s.gameId === game.gameId && game.session" class="chip small">這一局</span>
          <div class="muted small">第 {{ s.turn }} 輪 · {{ s.time }} · {{ s.location }} · 存於 {{ fmt(s.savedAt) }}</div>
        </div>
        <button v-if="mode === 'save' && game.session && s.slot !== AUTO_SLOT" class="small" @click="overwrite(s.slot, s.title)"><GameIcon name="save" :size="14" />覆蓋</button>
        <button v-if="mode === 'load'" class="small primary" @click="load(s.slot)"><GameIcon name="load" :size="14" />讀取</button>
        <button class="ghost small" title="匯出成檔案" aria-label="匯出" @click="exportSlot(s.slot, s.title)"><GameIcon name="download" :size="14" /></button>
        <button class="ghost small danger" title="刪除" aria-label="刪除" @click="remove(s.slot, s.title)"><GameIcon name="trash" :size="14" /></button>
      </li>
      <li v-if="!game.savesReady" class="muted">讀取存檔清單中…</li>
      <li v-else-if="!list.length" class="muted">還沒有存檔。</li>
    </ul>
    <p class="muted small note">存檔在這個瀏覽器裡；清除網站資料會一起刪掉，重要的進度請「匯出」備份。</p>
  </Dialog>
</template>

<style scoped>
.pages { margin-bottom: 12px; }
.note { margin: 12px 0 0; }
.new { margin-bottom: 12px; }
.saves { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
.saves li { padding: 8px 10px; border: 1px solid var(--border); border-radius: var(--radius); background: #ffffff05; flex-wrap: nowrap; }
</style>
