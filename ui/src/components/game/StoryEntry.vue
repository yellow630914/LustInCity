<script setup lang="ts">
import { computed, watchEffect } from 'vue'
import type { NarrativeEntry, TurnRecord } from '@engine/core/types'
import { formatMemoryTime } from '@engine/world/calendar'
import ChangesPanel from './ChangesPanel.vue'
import Prose from './Prose.vue'
import SceneFigure from './SceneFigure.vue'
import SignNotice from './SignNotice.vue'
import TurnActions from './TurnActions.vue'
import GameIcon from '@/components/ui/GameIcon.vue'
import { sceneKey, slotKeys, useGallery } from '@/stores/gallery'
import { useGame } from '@/stores/game'
import { useImageSettings } from '@/stores/image'
import { useSettings } from '@/stores/settings'
import { useUi } from '@/stores/ui'
import { paragraphsOf } from '@/services/image/storyboard'

// 一輪：玩家的輸入、正文、插圖、回合紀要
const props = defineProps<{ entry: NarrativeEntry; record?: TurnRecord; location: string; last: boolean }>()
const game = useGame()
const gallery = useGallery()
const image = useImageSettings()
const ui = useUi()

const key = computed(() => sceneKey(game.gameId, props.entry.versionId))
watchEffect(() => void gallery.loadScene(key.value))
const title = computed(() => `第 ${props.entry.turn} 輪的插圖`)
const shown = computed(() => slotKeys(key.value).filter((k) => gallery.urls[k] || gallery.jobs[k]))
// 分鏡挑的那一段之後；沒有分鏡的、還在畫的、正文改短了對不上的放最後
const end = computed(() => paragraphsOf(props.entry.body).length - 1)
const spot = (k: string) => (gallery.urls[k] ? gallery.records[k]?.after : undefined)
const at = (i: number) => shown.value.filter((k) => spot(k) === i && i < end.value)
const tail = computed(() => shown.value.filter((k) => (spot(k) ?? end.value) >= end.value))
const drawing = computed(() => gallery.busy(key.value))
const adult = computed(() => game.adultEntry(props.entry.recordId))
const canDraw = computed(() => image.sceneReady(adult.value))
/** 成人的路由和一般的不一樣時，失敗的可以改走那一條 */
const settings = useSettings()
const canForce = computed(() => {
  const [a, b] = [image.sceneRoute(false), image.sceneRoute(true)]
  return image.sceneReady(true) && (a.service !== b.service || a.preset.id !== b.preset.id || a.pre?.id !== b.pre?.id || settings.routes.tags !== settings.routes.tagsAdult)
})
</script>

<template>
  <article :id="`turn-${entry.turn}`" class="entry" :class="{ quiet: entry.quiet }" :data-quiet="entry.quiet ? '1' : undefined">
    <p v-if="entry.playerInput" class="input"><GameIcon name="right" :size="14" />{{ entry.playerInput }}</p>
    <div class="body">
      <GameIcon v-if="entry.quiet" class="quiet-icon" name="road" :size="14" />
      <Prose :body="entry.body">
        <template #default="{ after }"><SceneFigure v-for="k in at(after)" :key="k" :img-key="k" :title="title" /></template>
      </Prose>
    </div>

    <SceneFigure v-for="k in tail" :key="k" :img-key="k" :title="title">
      <template #failed="{ job }">
        <button v-if="canForce && !job.adult" class="small ghost" data-testid="scene-adult" title="這一段改用「成人場景」的模型來源與生圖服務" @click="game.drawScene(entry.versionId, true, job.spots)">改走成人路由</button>
      </template>
    </SceneFigure>

    <SignNotice v-if="last" :turn="entry.turn" />

    <ChangesPanel :turn="entry.turn" :last="last" />

    <footer class="meta small">
      <span v-if="record" class="record" :title="record.text">
        <GameIcon name="bookmark" :size="13" />{{ formatMemoryTime(game.view?.world.calendar, record.time) }} · {{ location }}
        <span v-for="c in record.characters" :key="c.id" class="chip tag" :title="game.personName(c.id)" @click="ui.open('character', { id: c.id })">#{{ c.name }}</span>
        <span v-if="record.sceneMode && record.sceneMode !== 'narrative'" class="chip scene-tag" data-testid="entry-scene">{{ game.sceneLabelOf(record.sceneMode) }}</span>
        <span v-if="record.narrativeLine" class="line">{{ record.narrativeLine }}</span>
      </span>
      <span class="actions">
        <button class="ghost small" :disabled="!canDraw || drawing" :title="canDraw ? '依這段正文畫插圖' : '插圖生成還沒設定好（設定 → 插圖生成）'" @click="game.drawScene(entry.versionId)">
          <GameIcon name="image" :size="14" />{{ shown.some((k) => gallery.urls[k]) ? '重畫' : '插圖' }}
        </button>
        <button class="ghost small" data-testid="scene-spots" :disabled="!canDraw || drawing" title="自己選要畫哪幾段" @click="ui.open('spots', { versionId: entry.versionId })"><GameIcon name="edit" :size="14" />選段落</button>
        <button v-if="shown.some((k) => gallery.urls[k])" class="ghost small" title="刪掉這段的插圖" aria-label="刪掉插圖" @click="gallery.removeScene(key)"><GameIcon name="trash" :size="14" /></button>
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
.meta { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between; color: var(--muted); }
.record { display: inline-flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.tag { cursor: pointer; color: var(--accent); }
.tag:hover { border-color: var(--accent); }
.scene-tag { color: var(--accent-2); border-color: var(--accent-2); }
.line { color: var(--text); opacity: 0.8; }
.actions { display: inline-flex; gap: 4px; margin-left: auto; align-items: center; flex-wrap: wrap; justify-content: flex-end; }
</style>
