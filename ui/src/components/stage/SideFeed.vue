<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import type { SideLine } from '@engine/core/types'
import GameIcon from '@/components/ui/GameIcon.vue'
import { useUi } from '@/stores/ui'

// 聊天室：一則一則接在下面。往上捲著看時不自動捲，只提示有新留言
const props = defineProps<{ lines: { key: string; line: SideLine }[] }>()
const ui = useUi()
const box = ref<HTMLElement | null>(null)
const unread = ref(false)
let stick = true

const onScroll = () => {
  const el = box.value!
  stick = el.scrollHeight - el.scrollTop - el.clientHeight < 40
  if (stick) unread.value = false
}
function toEnd() {
  const el = box.value
  if (el) el.scrollTop = el.scrollHeight
  unread.value = false
  stick = true
}
watch(() => props.lines.at(-1)?.key, async () => {
  if (!stick) return void (unread.value = true)
  await nextTick()
  toEnd()
}, { immediate: true })

const reply = (l: SideLine) => void (ui.draft = `回${l.who}：`)
const icon = (l: SideLine) => (l.kind === 'gift' || l.kind === 'me' ? 'gift' : l.hot ? 'crown' : 'info')
</script>

<template>
  <div class="wrap">
    <div ref="box" class="msgs" role="log" aria-label="聊天室" data-testid="side-feed" @scroll="onScroll">
      <div v-for="x in lines" :key="x.key" class="m" :class="[x.line.kind, { hot: x.line.hot, reg: x.line.regular, money: !!x.line.amount }]" data-testid="side-line" :data-kind="x.line.kind ?? 'say'">
        <template v-if="x.line.kind === 'gift' || x.line.kind === 'me' || x.line.kind === 'event'">
          <GameIcon :name="icon(x.line)" :size="14" />
          <span class="what"><b v-if="x.line.who">{{ x.line.who }}</b> {{ x.line.text }}<i v-if="x.line.regular" class="badge">常來</i></span>
          <em v-if="x.line.amount">{{ x.line.amount }}</em>
        </template>
        <template v-else>
          <button class="who" :title="`回${x.line.who}`" @click="reply(x.line)">{{ x.line.who }}</button><i v-if="x.line.regular" class="badge">常來</i><span>{{ x.line.text }}</span>
        </template>
      </div>
    </div>
    <button v-if="unread" class="small primary more" data-testid="side-new" @click="toEnd">有新留言</button>
  </div>
</template>

<style scoped>
.wrap { position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column; }
.msgs { flex: 1; min-height: 0; overflow-y: auto; padding: 6px 12px; display: flex; flex-direction: column; gap: 3px; font-size: var(--fs-sm); }
.msgs > :first-child { margin-top: auto; }
.m { flex: none; line-height: 1.5; animation: in 0.25s; overflow-wrap: anywhere; }
@keyframes in { from { opacity: 0; transform: translateY(4px); } }
.who { border: 0; background: none; padding: 0; margin-right: 6px; min-height: 0; font: inherit; color: var(--accent-2); cursor: pointer; }
.badge { font-style: normal; font-size: 10px; border: 1px solid currentColor; border-radius: 3px; padding: 0 3px; margin: 0 6px 0 0; color: var(--gold-hi); }
.m.host .who { color: var(--accent); }
.m.gift, .m.me, .m.event { display: flex; gap: 6px; align-items: center; border-radius: 5px; padding: 2px 6px; margin: 0 -6px; }
.m.gift, .m.me { color: var(--title); background: linear-gradient(90deg, color-mix(in srgb, var(--accent) 16%, transparent), transparent); }
.m.me { color: var(--accent); }
.m.event { color: var(--warn); }
.m.event.hot { border: 1px solid var(--accent-2); color: var(--title); background: color-mix(in srgb, var(--accent-2) 16%, transparent); font-weight: 700; }
.m.gift.hot { box-shadow: inset 2px 0 0 var(--warn); background: linear-gradient(90deg, color-mix(in srgb, var(--warn) 26%, transparent), transparent); }
.what { min-width: 0; }
em { margin-left: auto; font-style: normal; color: var(--warn); white-space: nowrap; font-variant-numeric: tabular-nums; }
.more { position: absolute; bottom: 8px; left: 50%; transform: translateX(-50%); }
</style>
