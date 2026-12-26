<script setup lang="ts">
import { computed, watchEffect } from 'vue'
import type { NarrativeEntry, TurnRecord } from '@engine/core/types'
import { formatWorldTime } from '@engine/world/calendar'
import ChangesPanel from './ChangesPanel.vue'
import Prose from './Prose.vue'
import SignNotice from './SignNotice.vue'
import TurnActions from './TurnActions.vue'
import GameIcon from '@/components/ui/GameIcon.vue'
import { jobMeta, sceneKey, useGallery } from '@/stores/gallery'
import { useGame } from '@/stores/game'
import { useImageSettings } from '@/stores/image'
import { useUi } from '@/stores/ui'

// 一輪：玩家的輸入、正文、插圖、回合紀要
const props = defineProps<{ entry: NarrativeEntry; record?: TurnRecord; location: string; last: boolean }>()
const game = useGame()
const gallery = useGallery()
const image = useImageSettings()
const ui = useUi()

const key = computed(() => sceneKey(game.gameId, props.entry.versionId))
watchEffect(() => void gallery.load(key.value))
const url = computed(() => gallery.urls[key.value])
const job = computed(() => gallery.jobs[key.value])
const canDraw = computed(() => image.ready(image.sceneService(false)))
</script>

<template>
  <article :id="`turn-${entry.turn}`" class="entry" :class="{ quiet: entry.quiet }" :data-quiet="entry.quiet ? '1' : undefined">
    <p v-if="entry.playerInput" class="input"><GameIcon name="right" :size="14" />{{ entry.playerInput }}</p>
    <div class="body">
      <GameIcon v-if="entry.quiet" class="quiet-icon" name="road" :size="14" />
      <Prose :body="entry.body" />
    </div>

    <figure v-if="url || job" class="illus">
      <img v-if="url" :src="url" alt="插圖" @click="ui.open('image', { src: url, title: `第 ${entry.turn} 輪的插圖`, meta: gallery.records[key] })" />
      <figcaption v-if="job" class="small" :class="job.stage === 'error' ? 'warn-text' : 'muted'">
        <template v-if="job.stage === 'error'">插圖失敗：{{ job.error }} <button v-if="job.reply !== undefined" class="small ghost" data-testid="image-trace" @click="ui.open('image', { title: `第 ${entry.turn} 輪的插圖（失敗）`, meta: jobMeta(job) })">看過程</button> <button class="small ghost" @click="gallery.clearError(key)">關閉</button></template>
        <template v-else>{{ job.stage === 'tags' ? '整理提示詞中…' : '生成插圖中…' }} <button class="small ghost" @click="gallery.cancel(key)">取消</button></template>
      </figcaption>
    </figure>

    <SignNotice v-if="last" :turn="entry.turn" />

    <ChangesPanel :turn="entry.turn" :last="last" />

    <footer class="meta small">
      <span v-if="record" class="record" :title="record.text">
        <GameIcon name="bookmark" :size="13" />{{ formatWorldTime(game.view?.world.calendar, record.time) }} · {{ location }}
        <span v-for="c in record.characters" :key="c.id" class="chip tag" :title="game.personName(c.id)" @click="ui.open('character', { id: c.id })">#{{ c.name }}</span>
        <span v-if="record.sceneMode && record.sceneMode !== 'narrative'" class="chip scene-tag" data-testid="entry-scene">{{ game.sceneLabelOf(record.sceneMode) }}</span>
        <span v-if="record.narrativeLine" class="line">{{ record.narrativeLine }}</span>
      </span>
      <span class="actions">
        <button class="ghost small" :disabled="!canDraw || (!!job && job.stage !== 'error')" :title="canDraw ? '依這段正文畫一張插圖' : '插圖生成還沒設定好（設定 → 插圖生成）'" @click="game.drawScene(entry.versionId)">
          <GameIcon name="image" :size="14" />{{ url ? '重畫' : '插圖' }}
        </button>
        <button v-if="url" class="ghost small" title="刪掉這張插圖" aria-label="刪掉插圖" @click="gallery.remove(key)"><GameIcon name="trash" :size="14" /></button>
        <TurnActions v-if="last" :turn="entry.turn" />
      </span>
    </footer>
  </article>
</template>

<style scoped>
.entry { padding: 18px 0 14px; border-bottom: 1px dashed #ffffff14; }
.input { display: flex; gap: 6px; align-items: baseline; color: var(--accent-2); font-size: var(--fs-sm); margin: 0 0 10px; white-space: pre-wrap; }
.body { font-family: var(--font-story); font-size: var(--story-size); line-height: 1.95; }
.body :deep(p) { margin: 0 0 0.85em; text-indent: 2em; }
.entry.quiet { padding: 8px 0 6px; }
.entry.quiet .input { margin-bottom: 4px; }
.entry.quiet .body { position: relative; font-family: inherit; font-size: var(--fs-sm); line-height: 1.7; color: var(--muted); padding-left: 22px; }
.entry.quiet .body :deep(p) { text-indent: 0; margin: 0 0 0.3em; }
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
</style>
