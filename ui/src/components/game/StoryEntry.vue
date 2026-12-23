<script setup lang="ts">
import { computed, watchEffect } from 'vue'
import type { NarrativeEntry, TurnRecord } from '@engine/core/types'
import { formatWorldTime } from '@engine/world/calendar'
import ChangesPanel from './ChangesPanel.vue'
import ReextractButton from './ReextractButton.vue'
import GameIcon from '@/components/ui/GameIcon.vue'
import { sceneKey, useGallery } from '@/stores/gallery'
import { useGame } from '@/stores/game'
import { useImageSettings } from '@/stores/image'
import { useUi } from '@/stores/ui'

// 一輪：玩家的輸入、正文、插圖、回合紀要
const props = defineProps<{ entry: NarrativeEntry; record?: TurnRecord; location: string; last: boolean }>()
const game = useGame()
const gallery = useGallery()
const image = useImageSettings()
const ui = useUi()

const paragraphs = computed(() => props.entry.body.split(/\n+/).map((p) => p.trim()).filter(Boolean))
const key = computed(() => sceneKey(game.gameId, props.entry.versionId))
watchEffect(() => void gallery.load(key.value))
const url = computed(() => gallery.urls[key.value])
const job = computed(() => gallery.jobs[key.value])
const versions = computed(() => {
  void game.view
  return props.last ? game.versionsOf(props.entry.turn) : []
})
const curIdx = computed(() => versions.value.findIndex((v) => v.current))
const current = computed(() => versions.value[curIdx.value])
const prev = computed(() => (curIdx.value > 0 ? versions.value[curIdx.value - 1] : undefined))
const next = computed(() => (curIdx.value >= 0 ? versions.value[curIdx.value + 1] : undefined))
// 遠端場景（紀要有 remote 的人物標籤）寫「場景名稱・名字」
function sceneTag(r: TurnRecord) {
  const label = game.sceneLabelOf(r.sceneMode!)
  const remote = r.characters.filter((c) => c.role === 'remote').map((c) => game.personName(c.id))
  return remote.length ? `${label}・${remote.join('、')}` : label
}
const canDraw = computed(() => image.ready(image.sceneService(false)))
</script>

<template>
  <article :id="`turn-${entry.turn}`" class="entry" :class="{ quiet: entry.quiet }" :data-quiet="entry.quiet ? '1' : undefined">
    <p v-if="entry.playerInput" class="input"><GameIcon name="right" :size="14" />{{ entry.playerInput }}</p>
    <div class="body">
      <GameIcon v-if="entry.quiet" class="quiet-icon" name="road" :size="14" />
      <p v-for="(p, i) in paragraphs" :key="i">{{ p }}</p>
    </div>

    <figure v-if="url || job" class="illus">
      <img v-if="url" :src="url" alt="插圖" @click="ui.open('image', { src: url, title: `第 ${entry.turn} 輪的插圖`, meta: gallery.records[key] })" />
      <figcaption v-if="job" class="small" :class="job.stage === 'error' ? 'warn-text' : 'muted'">
        <template v-if="job.stage === 'error'">插圖失敗：{{ job.error }} <button class="small ghost" @click="gallery.clearError(key)">關閉</button></template>
        <template v-else>{{ job.stage === 'tags' ? '整理提示詞中…' : '生成插圖中…' }} <button class="small ghost" @click="gallery.cancel(key)">取消</button></template>
      </figcaption>
    </figure>

    <ChangesPanel :turn="entry.turn" :last="last" />

    <footer class="meta small">
      <span v-if="record" class="record" :title="record.text">
        <GameIcon name="bookmark" :size="13" />{{ formatWorldTime(game.view?.world.calendar, record.time) }} · {{ location }}
        <span v-for="c in record.characters" :key="c.id" class="chip tag" :title="game.personName(c.id)" @click="ui.open('character', { id: c.id })">#{{ c.name }}</span>
        <span v-if="record.sceneMode && record.sceneMode !== 'narrative'" class="chip scene-tag" data-testid="entry-scene">{{ sceneTag(record) }}</span>
        <span v-if="record.narrativeLine" class="line">{{ record.narrativeLine }}</span>
      </span>
      <span class="actions">
        <button class="ghost small" :disabled="!canDraw || (!!job && job.stage !== 'error')" :title="canDraw ? '依這段正文畫一張插圖' : '插圖生成還沒設定好（設定 → 插圖生成）'" @click="game.drawScene(entry.versionId)">
          <GameIcon name="image" :size="14" />{{ url ? '重畫' : '插圖' }}
        </button>
        <button v-if="url" class="ghost small" title="刪掉這張插圖" aria-label="刪掉插圖" @click="gallery.remove(key)"><GameIcon name="trash" :size="14" /></button>
        <template v-if="last">
          <span v-if="versions.length > 1" class="versions" data-testid="version-switch">
            <button class="ghost small" data-testid="version-prev" aria-label="上一版" :disabled="game.busy || !prev" @click="prev && game.switchTo(prev.versionId)">‹</button>
            <span class="num">{{ current?.index }}/{{ versions.length }}</span>
            <button class="ghost small" data-testid="version-next" aria-label="下一版" :disabled="game.busy || !next" @click="next && game.switchTo(next.versionId)">›</button>
          </span>
          <button class="ghost small" :disabled="game.busy || !game.swipe.canRegenerate" :title="game.busy || game.swipe.canRegenerate ? '判定不變，只重寫這段正文' : game.swipe.reason" @click="game.regenerate()"><GameIcon name="refresh" :size="14" />重生成</button>
          <ReextractButton @press="game.reextract()" />
          <button class="ghost small" :disabled="game.busy || !game.swipe.canRejudge" :title="game.busy || game.swipe.canRejudge ? '回到這一輪開始前，用同樣的輸入整輪重跑，結果可能不同' : game.swipe.reason" @click="game.rejudge()"><GameIcon name="shuffle" :size="14" />重新判定</button>
          <button class="ghost small" :disabled="game.busy || !!game.rewindReason" :title="game.busy ? '這一輪還在進行' : game.rewindReason ?? '狀態回到這一輪開始前，不重跑；原本這一輪會留成另一個分支，可以切回來。你手動改過的資料會留著。'" data-testid="rewind" @click="game.rewind()"><GameIcon name="undo" :size="14" />回到這一輪之前</button>
        </template>
      </span>
    </footer>
  </article>
</template>

<style scoped>
.entry { padding: 18px 0 14px; border-bottom: 1px dashed #ffffff14; }
.input { display: flex; gap: 6px; align-items: baseline; color: var(--accent-2); font-size: var(--fs-sm); margin: 0 0 10px; white-space: pre-wrap; }
.body { font-family: var(--font-story); font-size: var(--story-size); line-height: 1.95; }
.body p { margin: 0 0 0.85em; text-indent: 2em; }
.entry.quiet { padding: 8px 0 6px; }
.entry.quiet .input { margin-bottom: 4px; }
.entry.quiet .body { position: relative; font-family: inherit; font-size: var(--fs-sm); line-height: 1.7; color: var(--muted); padding-left: 22px; }
.entry.quiet .body p { text-indent: 0; margin: 0 0 0.3em; }
.quiet-icon { position: absolute; left: 2px; top: 0.35em; color: var(--accent-2); }
.illus { margin: 6px 0 10px; }
.illus img { max-width: 100%; max-height: 420px; border-radius: 8px; border: 1px solid var(--border); cursor: zoom-in; display: block; }
.meta { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between; color: var(--muted); }
.record { display: inline-flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.tag { cursor: pointer; color: var(--accent); }
.tag:hover { border-color: var(--accent); }
.scene-tag { color: var(--accent-2); border-color: var(--accent-2); }
.line { color: var(--text); opacity: 0.8; }
.actions { display: inline-flex; gap: 4px; margin-left: auto; align-items: center; flex-wrap: wrap; justify-content: flex-end; }
.versions { display: inline-flex; align-items: center; gap: 2px; }
.versions .num { font-variant-numeric: tabular-nums; min-width: 2.6em; text-align: center; }
</style>
