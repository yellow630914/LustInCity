<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { AppAt, AppButton, AppView } from '@engine/kernel/device'
import type { PanelButtonView } from '@engine/kernel/types'
import ChatBlock from './blocks/ChatBlock.vue'
import RowsBlock from './blocks/RowsBlock.vue'
import PanelPage from './PanelPage.vue'
import { usePopup } from '@/composables/usePopup'
import { useSubmit } from '@/composables/useSubmit'
import { useDevice } from '@/stores/device'
import { useGame } from '@/stores/game'
import { useUi } from '@/stores/ui'

// 畫引擎給的 AppView：一塊一塊畫，不認得任何 App。還沒畫的區塊種類先略過
const props = defineProps<{ view: AppView }>()
const game = useGame()
const device = useDevice()
const ui = useUi()
const { ready } = useSubmit()

const panel = (id: string) => game.panels('game').find((p) => p.id === id)
const chatting = computed(() => props.view.blocks.some((b) => b.kind === 'chat'))
const go = (to: AppAt) => void (device.at = { ...(device.at.key === undefined ? {} : { key: device.at.key }), ...to })

/** 按下去要先問一個值的按鈕 */
const asking = ref<AppButton | null>(null)
const askText = ref('')
usePopup(() => !!asking.value, () => (asking.value = null))
watch(() => JSON.stringify(props.view.at), () => (asking.value = null))

async function fire(b: AppButton, value?: string) {
  if (b.run === 'turn') {
    if (game.busy || !ready()) return
    const params: Record<string, unknown> = { ...b.params }
    let label = b.label
    if (b.ask && value !== undefined) {
      params[b.ask.param] = b.ask.kind === 'number' ? Number(value) : value
      label = `${b.label}：${value}`
    }
    await game.runNow(label, { type: b.command!, params })
  } else if (b.run === 'stage') {
    const staged = { label: b.label, command: { type: b.command!, params: b.params ?? {} }, ...(b.ask ? { ask: b.ask } : {}) } as PanelButtonView
    if (!game.stage(staged, value)) ui.notify('這件事已經排進下一輪了')
  }
}
function press(b: AppButton) {
  if (b.disabled) return ui.notify(b.disabled)
  if (b.run === 'go' && b.to) return go(b.to)
  if (b.run === 'say') {
    ui.draft = b.text ?? ''
    return ui.notify('放進輸入框了，送出才算')
  }
  if (b.ask) {
    asking.value = b
    askText.value = b.ask.value ?? ''
    return
  }
  void fire(b)
}
function confirmAsk() {
  const b = asking.value
  const v = String(askText.value).trim()
  if (!b || !v) return
  asking.value = null
  void fire(b, v)
}
</script>

<template>
  <div class="appview" :class="{ chatting }">
    <p v-if="view.notice" class="small muted notice">{{ view.notice }}</p>
    <template v-for="(b, i) in view.blocks" :key="i">
      <ChatBlock v-if="b.kind === 'chat'" :key="`chat:${b.with}`" :with="b.with" :name="view.title" :rounds="b.rounds" :open="b.open" :send="b.send" :note="b.note" />
      <RowsBlock v-else-if="b.kind === 'rows'" :title="b.title" :note="b.note" :rows="b.rows" @go="go" @press="press" />
      <p v-else-if="b.kind === 'text'" class="block-text" :class="b.tone">{{ b.text }}</p>
      <template v-else-if="b.kind === 'sections'">
        <PanelPage v-if="panel(b.panel)" :panel="b.panel" :sections="panel(b.panel)!.sections" />
      </template>
    </template>
    <form v-if="asking" class="ask" data-testid="device-ask" @submit.prevent="confirmAsk">
      <input v-model="askText" :type="asking.ask!.kind === 'number' ? 'number' : 'text'" :placeholder="asking.ask!.placeholder ?? asking.ask!.label" :aria-label="asking.ask!.label" autofocus />
      <button class="small primary" type="submit">確定</button>
      <button class="small ghost" type="button" @click="asking = null">取消</button>
    </form>
    <div v-if="view.bar?.length" class="bar">
      <button v-for="(b, i) in view.bar" :key="i" :class="[b.tone, { off: b.disabled }]" :aria-disabled="b.disabled ? 'true' : undefined" @click="press(b)">{{ b.label }}</button>
    </div>
  </div>
</template>

<style scoped>
.appview { display: grid; gap: 8px; align-content: start; }
.appview.chatting { display: flex; flex-direction: column; flex: 1; min-height: 0; gap: 0; }
.notice { margin: 0; }
.block-text.warn { color: var(--warn); }
.block-text.good { color: var(--good); }
.ask { display: flex; gap: 6px; flex-wrap: wrap; }
.ask input { flex: 1; min-width: 0; }
.bar { display: flex; gap: 8px; flex-wrap: wrap; }
.bar button { flex: 1; justify-content: center; }
.off { opacity: 0.45; }
</style>
