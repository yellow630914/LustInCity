<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { AppCard, AppButton, AppTo, AppView } from '@engine/kernel/device'
import type { PanelButtonView } from '@engine/kernel/types'
import CardsBlock from './blocks/CardsBlock.vue'
import ChatBlock from './blocks/ChatBlock.vue'
import FormBlock from './blocks/FormBlock.vue'
import GaugeBlock from './blocks/GaugeBlock.vue'
import NumbersBlock from './blocks/NumbersBlock.vue'
import PostBlock from './blocks/PostBlock.vue'
import ProfileBlock from './blocks/ProfileBlock.vue'
import RowsBlock from './blocks/RowsBlock.vue'
import PanelPage from './PanelPage.vue'
import { usePopup } from '@/composables/usePopup'
import { useSubmit } from '@/composables/useSubmit'
import { useDevice } from '@/stores/device'
import { useGame } from '@/stores/game'
import { useUi } from '@/stores/ui'

// 畫引擎給的 AppView：一塊一塊畫，不認得任何 App
const props = defineProps<{ view: AppView; editing?: boolean }>()
const game = useGame()
const device = useDevice()
const ui = useUi()
const { ready } = useSubmit()

const panel = (id: string) => game.panels('game').find((p) => p.id === id)
/** 自己佔滿整個畫面、自己捲動的區塊 */
const filling = computed(() => props.view.blocks.some((b) => b.kind === 'chat' || (b.kind === 'cards' && b.layout === 'reel')))
function go({ app, ...to }: AppTo) {
  if (app && app !== device.appId) return device.openApp(app, to)
  device.at = { ...(device.at.key === undefined ? {} : { key: device.at.key }), ...to }
}
/** 同一個 App 同一頁的同一塊（介面記憶體裡清單的鍵） */
const idOf = (i: number) => `${device.appId}:${JSON.stringify(props.view.at)}:${i}`

/** 還沒存進這一局的卡片：做任何事之前先存 */
function kept(card?: AppCard) {
  if (!card?.keep) return true
  const why = game.instant({ type: card.keep.command, params: card.keep.params ?? {} })
  if (why) ui.notify(why)
  return !why
}
function open(card: AppCard) {
  if (card.open && kept(card)) go(card.open)
}

/** 按下去要先問一個值的按鈕 */
const asking = ref<AppButton | null>(null)
const askText = ref('')
usePopup(() => !!asking.value, () => (asking.value = null))
watch(() => JSON.stringify(props.view.at), () => (asking.value = null))

async function fire(b: AppButton, value?: string): Promise<boolean> {
  const params: Record<string, unknown> = { ...b.params }
  if (b.ask && value !== undefined) params[b.ask.param] = b.ask.kind === 'number' ? Number(value) : value
  if (b.run === 'app' || b.run === 'edit') {
    const why = game.instant({ type: b.command!, params })
    if (why) ui.notify(why)
    return !why
  }
  if (b.run === 'quiet') {
    if (game.busy) return false
    return game.quiet(value === undefined ? b.label : `${b.label}：${value}`, { type: b.command!, params })
  }
  if (b.run === 'turn') {
    if (game.busy || !ready()) return false
    return game.runNow(value === undefined ? b.label : `${b.label}：${value}`, { type: b.command!, params })
  }
  if (b.run === 'stage') {
    const staged = { label: b.label, command: { type: b.command!, params: b.params ?? {} }, ...(b.ask ? { ask: b.ask } : {}) } as PanelButtonView
    if (!game.stage(staged, value)) ui.notify('這件事已經排進下一輪了')
  }
  return true
}
/** 按鈕；card：在哪一張卡片上按的；value：已經打好的字 */
function press(b: AppButton, card?: AppCard, value?: string) {
  if (b.disabled) return ui.notify(b.disabled)
  if (!kept(card)) return
  if (b.run === 'go') return b.to && go(b.to)
  if (b.run === 'say') {
    ui.draft = b.text ?? ''
    return device.close()
  }
  if (b.ask && value === undefined) {
    askText.value = b.ask.value ?? ''
    return void (asking.value = b)
  }
  void fire(b, value)
}
async function submitForm(b: AppButton, done: () => void) {
  if (b.disabled) return ui.notify(b.disabled)
  if (!(await fire(b))) return
  done()
  // 送出之後要換到哪一頁（傳到群之後回到群）
  if (b.to) go(b.to)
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
  <div class="appview" :class="{ chatting: filling }">
    <p v-if="view.notice" class="small muted notice">{{ view.notice }}</p>
    <template v-for="(b, i) in view.blocks" :key="i">
      <ChatBlock v-if="b.kind === 'chat'" :key="`chat:${b.with}`" :id="idOf(i)" :with="b.with" :name="view.title" :rounds="b.rounds" :open="b.open" :send="b.send" :note="b.note" :more="b.more" :attach="b.attach" :editing="editing" @press="(x) => press(x)" />
      <RowsBlock v-else-if="b.kind === 'rows'" :title="b.title" :note="b.note" :rows="b.rows" @go="go" @press="(x) => press(x)" />
      <CardsBlock v-else-if="b.kind === 'cards'" :id="idOf(i)" :key="idOf(i)" :block="b" :editing="editing" @press="press" @open="open" />
      <PostBlock v-else-if="b.kind === 'post'" :id="idOf(i)" :key="idOf(i)" :block="b" :editing="editing" @press="press" />
      <ProfileBlock v-else-if="b.kind === 'profile'" :block="b" :editing="editing" @press="(x) => press(x)" />
      <GaugeBlock v-else-if="b.kind === 'gauge'" :block="b" />
      <NumbersBlock v-else-if="b.kind === 'numbers'" :block="b" />
      <FormBlock v-else-if="b.kind === 'form'" :id="`${device.appId}:${b.id}`" :key="b.id" :block="b" @submit="submitForm" />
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
      <template v-for="(b, i) in view.bar" :key="i">
        <button v-if="editing || b.run !== 'edit'" :class="[b.tone, { off: b.disabled }]" :aria-disabled="b.disabled ? 'true' : undefined" @click="press(b)">{{ b.label }}</button>
      </template>
    </div>
  </div>
</template>

<style scoped>
.appview { display: grid; gap: 8px; align-content: start; }
.appview.chatting { display: flex; flex-direction: column; flex: 1; min-height: 0; gap: 0; }
/* 對話上面的說明（收費群的人數、有沒有在經營）：留邊、收得緊一點，名字在標題列就有了 */
.appview.chatting > p { flex: none; margin: 0; padding: 0 12px 4px; }
.appview.chatting > .profile { flex: none; padding: 0 12px; }
.appview.chatting :deep(.profile :is(.av, h4)) { display: none; }
.notice { margin: 0; }
.block-text.warn { color: var(--warn); }
.block-text.good { color: var(--good); }
.ask { display: flex; gap: 6px; flex-wrap: wrap; }
.ask input { flex: 1; min-width: 0; }
.bar { display: flex; gap: 8px; flex-wrap: wrap; }
.bar button { flex: 1; justify-content: center; }
.off { opacity: 0.45; }
</style>
