<script setup lang="ts">
import { computed, ref } from 'vue'
import FormBlock from '@/components/device/blocks/FormBlock.vue'
import RecordAgainButton from '@/components/game/RecordAgainButton.vue'
import GameIcon from '@/components/ui/GameIcon.vue'
import { ICON_PATHS, type IconName } from '@/components/ui/iconPaths'
import { useGame } from '@/stores/game'
import { useUi } from '@/stores/ui'
import type { AppButton } from '@engine/kernel/device'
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

const firstDecision = computed(() => lines.value.findIndex((l) => l.kind === 'decision'))

function icon(l: ChangeLine): IconName {
  if (l.icon && l.icon in ICON_PATHS) return l.icon as IconName
  return l.kind === 'decision' ? 'hand' : l.kind === 'rejected' ? 'warning' : l.kind === 'pending' ? 'question' : 'info'
}

// 沒有記錄的重大決定附一張引擎填好的表（ChangeLine.form）：按了才展開，確定才記
const open = ref('')
/** 在這裡記過的那幾行（記過之後引擎就不再給表） */
const noted = ref(new Set<string>())
const formBlock = (f: NonNullable<ChangeLine['form']>) => ({ kind: 'form' as const, id: f.command, fields: f.fields, submit: { label: '確定', run: 'app' as const, command: f.command, params: f.params, tone: 'primary' as const } })
function record(l: ChangeLine, b: AppButton, done: () => void) {
  const why = game.instant({ type: b.command!, params: { ...b.params } })
  if (why) return ui.notify(why)
  done()
  open.value = ''
  noted.value.add(l.eventId)
}

function undo(l: ChangeLine) {
  const err = game.undo(l.eventId)
  if (err) ui.notify(err)
}
</script>

<template>
  <details v-if="lines.length" class="changes small" data-testid="changes-panel" :open="last">
    <summary>本輪變化（{{ lines.length }}）</summary>
    <ul>
      <li v-for="(l, i) in lines" :key="i" class="line" :class="[l.kind, { undone: l.undone }]" data-testid="change-line">
        <GameIcon :name="icon(l)" :size="13" />
        <span class="text">
          {{ l.text }}
          <span v-if="l.undoWhy && !l.undone && !l.manual" class="why" data-testid="undo-why">不能撤銷：{{ l.undoWhy }}</span>
        </span>
        <RecordAgainButton v-if="l.again" :event-id="l.eventId" />
        <template v-if="l.kind === 'change'">
          <span v-if="l.manual" class="tagline">你改的</span>
          <span v-else-if="l.undone" class="tagline">已撤銷</span>
          <button v-else-if="l.undoable" class="ghost small" :disabled="game.busy" @click="undo(l)">撤銷</button>
        </template>
        <span v-else-if="l.kind === 'pending'" class="tagline pending-tag">等待回答</span>
        <template v-else-if="l.kind === 'decision'">
          <span v-if="!l.form && noted.has(l.eventId)" class="tagline" data-testid="decision-noted">記好了</span>
          <button v-if="l.form" class="ghost small" data-testid="decision-record" :aria-expanded="open === l.eventId" :disabled="game.busy" @click="open = open === l.eventId ? '' : l.eventId">{{ l.form.label }}</button>
        </template>
        <button v-if="l.kind === 'decision' && last && i === firstDecision" class="ghost small" :disabled="game.busy || !game.swipe.canRegenerate" :title="game.busy || game.swipe.canRegenerate ? '判定不變，只重寫這段正文' : game.swipe.reason" @click="game.regenerate()"><GameIcon name="refresh" :size="14" />重生成</button>
        <div v-if="l.form && open === l.eventId" class="record" data-testid="decision-form">
          <FormBlock :id="`decision:${l.eventId}`" :block="formBlock(l.form)" @submit="(b, done) => record(l, b, done)" />
        </div>
      </li>
    </ul>
  </details>
</template>

<style scoped>
.changes { margin: 4px 0 8px; color: var(--muted); }
.changes summary { cursor: pointer; font-size: var(--fs-xs); }
.changes ul { list-style: none; margin: 4px 0 0; padding: 0; display: grid; gap: 2px; }
.line { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px; font-size: var(--fs-xs); }
.line .why { display: block; font-size: var(--fs-xs); opacity: 0.75; }
.record { flex-basis: 100%; margin: 2px 0 6px; padding: 8px; border: 1px solid var(--border); border-radius: var(--radius); background: var(--panel); color: var(--text); }
.line .text { flex: 1 1 8em; min-width: 0; overflow-wrap: anywhere; }
.line button { flex: none; padding: 0 8px; font-size: var(--fs-xs); white-space: nowrap; }
/* 只淡化字與圖示：旁邊的「補記」要看得清楚 */
.line.rejected > .text, .line.rejected > svg { opacity: 0.6; }
.line.undone .text { text-decoration: line-through; opacity: 0.55; }
.tagline { flex: none; white-space: nowrap; font-size: var(--fs-xs); border: 1px solid var(--border); border-radius: var(--radius); padding: 0 6px; }
.pending-tag { color: var(--warn); border-color: var(--warn); }
</style>
