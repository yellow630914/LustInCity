<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import RecordAgainButton from '@/components/game/RecordAgainButton.vue'
import GameIcon from '@/components/ui/GameIcon.vue'
import { ICON_PATHS, type IconName } from '@/components/ui/iconPaths'
import { useGame } from '@/stores/game'
import { useUi } from '@/stores/ui'
import { useRewindBack } from './useRewindBack'
import type { ChangeLine } from '@engine/kernel/types'

// 本輪變化（01 章 §4.4）：這一輪改了什麼、沒發生或沒記錄的事、等待確認的事。是正文的附註，字小色淡。
// 一律用 changesOf 現取（view 每次 tick 都是新物件，撤銷後會重算）；能不能撤銷由引擎說了算。
const props = defineProps<{ turn: number; last: boolean }>()
const game = useGame()
const ui = useUi()

const lines = computed(() => {
  void game.view
  return game.changesOf(props.turn)
})

// 要玩家看一眼的放同一區（清單最下面）：可能重複的付款（ADR 0070）、覆盤說可能沒記到的（ADR 0069）
const isDup = (l: ChangeLine) => !!l.maybeSame && !l.undone
const isMissed = (l: ChangeLine) => l.kind === 'missed'
const dups = computed(() => lines.value.filter(isDup).length)
const missed = computed(() => lines.value.filter(isMissed).length)
const changed = computed(() => lines.value.length - missed.value)

// 手機上不要塞滿：這一區先列三件
const FLAGS = 3
const allFlags = ref(false)
const flagged = computed(() => lines.value.filter((l) => isDup(l) || isMissed(l)))
const rows = computed(() => [
  ...lines.value.filter((l) => !isDup(l) && !isMissed(l)),
  ...(allFlags.value ? flagged.value : flagged.value.slice(0, FLAGS)),
])
const hidden = computed(() => (allFlags.value ? 0 : Math.max(0, flagged.value.length - FLAGS)))

// 一起退的項目超過三項時點開看全部；不能撤銷的理由點了才出現
const ALSO = 3
const open = reactive(new Set<string>())
const toggle = (key: string) => (open.has(key) ? open.delete(key) : open.add(key))
const alsoText = (l: ChangeLine) => {
  const all = l.undoes!
  return all.length <= ALSO || open.has(`also:${l.eventId}`) ? all.join('、') : `${all.slice(0, ALSO).join('、')} 等 ${all.length} 項`
}
const hasWhy = (l: ChangeLine) => !!l.undoWhy && !l.undone && !l.manual

const firstDecision = computed(() => lines.value.find((l) => l.kind === 'decision')?.eventId)
const rewindBack = useRewindBack()

function icon(l: ChangeLine): IconName {
  if (isDup(l)) return 'question'
  if (l.icon && l.icon in ICON_PATHS) return l.icon as IconName
  return l.kind === 'decision' ? 'hand' : l.kind === 'rejected' ? 'warning' : l.kind === 'pending' || l.kind === 'missed' ? 'question' : 'info'
}

function undo(l: ChangeLine) {
  const err = game.undo(l.eventId)
  if (err) ui.notify(err)
}
</script>

<template>
  <details v-if="lines.length" class="changes small" data-testid="changes-panel" :open="last">
    <summary>本輪變化<template v-if="changed">（{{ changed }}）</template><span v-if="dups" data-testid="dup-count"> · 可能重複 {{ dups }} 件</span><span v-if="missed" data-testid="missed-count"> · 可能沒記到 {{ missed }} 件</span></summary>
    <ul>
      <li v-for="l in rows" :key="l.eventId" class="line" :class="[l.kind, { undone: l.undone, flag: isDup(l) || isMissed(l) }]" data-testid="change-line">
        <GameIcon :name="icon(l)" :size="13" />
        <span class="text">{{ isDup(l) ? `可能重複：${l.text}` : l.text }}</span>
        <button v-if="hasWhy(l)" type="button" class="ghost small" data-testid="undo-why-toggle" :aria-expanded="open.has(l.eventId)" @click="toggle(l.eventId)">不能單獨撤</button>
        <RecordAgainButton v-if="l.again" :event-id="l.eventId" />
        <template v-if="l.kind === 'change'">
          <span v-if="l.manual" class="tagline">你改的</span>
          <span v-else-if="l.undone" class="tagline">已撤銷</span>
          <button v-else-if="l.undoable" class="ghost small" :disabled="game.busy" @click="undo(l)">撤銷</button>
        </template>
        <span v-else-if="l.kind === 'pending'" class="tagline pending-tag">等待回答</span>
        <button v-if="l.kind === 'decision' && last && l.eventId === firstDecision" class="ghost small" :disabled="game.busy || !game.swipe.canRegenerate" :title="game.busy || game.swipe.canRegenerate ? '判定不變，只重寫這段正文' : game.swipe.reason" @click="game.regenerate()"><GameIcon name="refresh" :size="14" />重生成</button>
        <span v-if="isDup(l)" class="note" data-testid="maybe-same">{{ l.maybeSame }}</span>
        <span v-if="l.quote" class="note quote" :title="l.quote" data-testid="missed-quote">「{{ l.quote }}」</span>
        <template v-if="l.undoes && !l.undone">
          <button v-if="l.undoes.length > ALSO" type="button" class="note more" data-testid="undo-also" :aria-expanded="open.has(`also:${l.eventId}`)" @click="toggle(`also:${l.eventId}`)">撤銷會一起退：{{ alsoText(l) }}</button>
          <span v-else class="note" data-testid="undo-also">撤銷會一起退：{{ alsoText(l) }}</span>
        </template>
        <span v-if="hasWhy(l) && open.has(l.eventId)" class="note">
          <span data-testid="undo-why">不能單獨撤銷：{{ l.undoWhy }}</span>
          <button v-if="last && l.undoWhy!.includes('回到這一輪之前')" type="button" class="ghost small" data-testid="why-rewind" :disabled="game.busy" @click="rewindBack(turn)">回到這一輪之前</button>
        </span>
      </li>
      <li v-if="hidden"><button type="button" class="ghost small" data-testid="more-flags" @click="allFlags = true">再看 {{ hidden }} 件</button></li>
    </ul>
  </details>
</template>

<style scoped>
.changes { margin: 4px 0 8px; color: var(--muted); }
.changes summary { cursor: pointer; font-size: var(--fs-xs); }
.changes ul { list-style: none; margin: 4px 0 0; padding: 0; display: grid; gap: 2px; }
.line { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px; font-size: var(--fs-xs); }
.line .note { flex: 1 1 100%; min-width: 0; padding-left: 19px; font-size: var(--fs-xs); opacity: 0.75; overflow-wrap: anywhere; }
.line .note button { margin-left: 8px; }
.line .quote { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.line button.more { padding: 0 0 0 19px; border: 0; background: none; box-shadow: none; color: inherit; text-align: left; white-space: normal; text-decoration: underline dotted; }
.line:not(.flag) + .line.flag { border-top: 1px dashed var(--border); padding-top: 4px; margin-top: 2px; }
.line .text { flex: 1 1 8em; min-width: 0; overflow-wrap: anywhere; }
.line button { flex: none; padding: 0 8px; font-size: var(--fs-xs); white-space: nowrap; }
/* 只淡化字與圖示：旁邊的「補記」要看得清楚 */
.line.rejected > .text, .line.rejected > svg { opacity: 0.6; }
.line.undone .text { text-decoration: line-through; opacity: 0.55; }
.tagline { flex: none; white-space: nowrap; font-size: var(--fs-xs); border: 1px solid var(--border); border-radius: var(--radius); padding: 0 6px; }
.pending-tag { color: var(--warn); border-color: var(--warn); }
</style>
