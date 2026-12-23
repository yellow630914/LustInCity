<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { chatLines, type AppBlock, type AppButton, type ChatRound } from '@engine/kernel/device'
import { moduleCtx } from '@engine/pipeline/session'
import Avatar from '@/components/game/Avatar.vue'
import GameIcon from '@/components/ui/GameIcon.vue'
import CrowdFail from './CrowdFail.vue'
import ReextractButton from '@/components/game/ReextractButton.vue'
import PicView from '../PicView.vue'
import { useSubmit } from '@/composables/useSubmit'
import { useCrowd } from '@/stores/crowd'
import { useDevice } from '@/stores/device'
import { useGame } from '@/stores/game'

// 對話：過去的氣泡由引擎給；進行中的那一輪把串流的文字用同一個函式（chatLines）切開
const props = defineProps<{
  with: string
  name: string
  rounds: ChatRound[]
  open?: AppButton
  send?: AppButton & { param: string; placeholder?: string }
  note?: string
  more?: Extract<AppBlock, { kind: 'chat' }>['more']
  attach?: AppButton
  /** 清單在介面記憶體裡的鍵 */
  id: string
  editing?: boolean
}>()
const emit = defineEmits<{ press: [button: AppButton] }>()
const crowd = useCrowd()
// 別人接著說的話：邊寫邊長出氣泡；引擎的對話裡有了（存過的）就以它為準
const said = computed(() => crowd.feed(props.id))
const request = () => { if (props.more) void crowd.load(props.id, props.more) }
const lineCount = () => props.rounds.reduce((n, r) => n + r.lines.length, 0)
watch(lineCount, (n, was) => { if (n > was) said.value.entries = [] })
// 上次沒寫出來的同一份不自動再要：原文與「再試一次」還留著
watch(() => JSON.stringify(props.more ?? null), (m) => { if (m !== 'null' && m !== said.value.failed) request() }, { immediate: true })
const game = useGame()
const device = useDevice()
const { ready } = useSubmit()

const names = computed(() => {
  void game.view
  return game.session ? (moduleCtx(game.session).query<string[]>('core.people.names', props.with) ?? []) : []
})
/** 正在和這個人的場景裡 */
const inScene = computed(() => !!game.scene?.remote && game.scene.participants.some((p) => p.id === props.with))
/** 進行中的這一輪是這個對話的 */
const live = computed(() => (game.pending && !game.pending.reextract && (device.sending ? device.sending.chat === props.with : inScene.value) ? game.pending : null))
const liveLines = computed(() => (live.value ? chatLines(live.value.text, names.value, true) : []))
const liveMine = computed(() => (live.value ? (device.sending ? device.sending.text : live.value.replace ? '' : live.value.input) : ''))
/** 開始跑之前的輪次：跑到一半的狀態可能已經有這一輪，過去的氣泡只到這裡 */
const startTurn = ref(game.view?.state.turn ?? 0)
watch(live, (l, was) => { if (l && !was) startTurn.value = game.view!.state.turn })
const past = computed(() => {
  const l = live.value
  if (!l) return props.rounds
  const turn = device.sending?.turn ?? startTurn.value
  return props.rounds.filter((r) => r.turn === undefined || (l.replace ? r.turn < turn : r.turn <= turn))
})

// ---- 送出、打開未讀 ----

const draft = computed({ get: () => device.drafts[props.with] ?? '', set: (v: string) => (device.drafts[props.with] = v) })
const refused = ref('')

/** 這個對話送出的那一輪失敗了：錯誤只顯示在這裡（別的地方失敗的不顯示） */
const fail = (ok: boolean) => void (device.failed = ok ? null : { chat: props.with, text: game.error })
const failure = computed(() => (device.failed?.chat === props.with && device.failed.text === game.error && !game.busy ? game.error : ''))

async function run(button: AppButton, label: string, params: Record<string, unknown>, text: string) {
  device.sending = { chat: props.with, text, turn: game.view!.state.turn }
  const ok = await game.runNow(label, { type: button.command!, params })
  device.sending = null
  fail(ok)
  return ok
}

async function submit() {
  const b = props.send
  const text = draft.value.trim()
  if (!b || !text || game.busy) return
  if (b.disabled) return void (refused.value = b.disabled)
  // 不跑一輪的（群組）：立刻傳出去，回覆由 more 隨後一則一則出現
  if (b.run === 'app') {
    const why = game.instant({ type: b.command!, params: { ...b.params, [b.param]: text } })
    refused.value = why ?? ''
    if (!why) draft.value = ''
    return
  }
  if (!ready()) return
  refused.value = ''
  draft.value = ''
  if (!(await run(b, `${b.label}：${text}`, { ...b.params, [b.param]: text }, text)) && !draft.value) draft.value = text
}

async function read() {
  const b = props.open
  if (!b || game.busy) return
  if (b.disabled) return void (refused.value = b.disabled)
  if (!ready()) return
  await run(b, b.label, { ...b.params }, '')
}
// 打開有未讀的對話就送一次（同一個狀態只自動試一次；失敗了按按鈕再試）。一輪在跑時等它結束
let tried = ''
watch(
  () => [!!props.open, game.busy] as const,
  () => {
    const key = `${props.with}:${game.epoch}:${game.view?.state.turn}`
    if (!props.open || props.open.disabled || game.busy || tried === key) return
    tried = key
    void read()
  },
  { immediate: true },
)

// ---- 最新一輪的重生成、切版本 ----

const lastTurn = computed(() => {
  const r = props.rounds.at(-1)
  return !live.value && r?.turn !== undefined && r.turn === game.view?.state.turn ? r.turn : null
})
const versions = computed(() => {
  void game.view
  return lastTurn.value === null ? [] : game.versionsOf(lastTurn.value)
})
const curIdx = computed(() => versions.value.findIndex((v) => v.current))
const jump = (step: number) => {
  const v = versions.value[curIdx.value + step]
  if (v) game.switchTo(v.versionId)
}

const scroller = ref<HTMLElement | null>(null)
watch(
  () => [props.rounds.length, past.value.length, liveLines.value.length, !!live.value, said.value.entries.length, said.value.reason],
  async () => {
    await nextTick()
    if (scroller.value) scroller.value.scrollTop = scroller.value.scrollHeight
  },
  { immediate: true },
)
</script>

<template>
  <div class="chat" data-testid="device-chat">
    <div class="chead">
      <button v-if="device.contact(props.with)" class="ghost who" title="看這個人" :aria-label="`看${name}的資料`" data-testid="chat-who" @click="device.openContact(props.with)"><Avatar :id="props.with" :name="name" :size="26" /></button>
      <button v-if="inScene" class="small" :disabled="game.busy" data-testid="chat-end" @click="game.act('end_scene')">結束</button>
    </div>
    <div ref="scroller" class="bubbles">
      <p v-if="!past.length && !live" class="muted small center">還沒有訊息</p>
      <template v-for="(r, n) in past" :key="r.turn ?? `n${n}`">
        <p class="small muted center">{{ r.at }}</p>
        <div v-if="r.pic" class="shot"><PicView :pic="r.pic" ratio="4 / 3" /></div>
        <p v-if="r.me" class="bubble me" data-testid="bubble-me">{{ r.me }}</p>
        <template v-for="(l, i) in r.lines" :key="i">
          <p v-if="l.who === 'them' && l.name" class="name xs muted">{{ l.name }}</p>
          <p v-if="l.who === 'them'" class="bubble" data-testid="bubble-them">{{ l.text }}</p>
          <p v-else class="small muted center">{{ l.text }}</p>
        </template>
        <p v-if="r.buttons?.some((b) => editing || b.run !== 'edit')" class="swipes">
          <button v-for="(b, i) in r.buttons.filter((b) => editing || b.run !== 'edit')" :key="i" class="ghost small" :class="b.tone" @click="emit('press', b)">{{ b.label }}</button>
        </p>
      </template>
      <template v-for="e in said.entries" :key="e.id">
        <p v-if="e.item.name" class="name xs muted">{{ e.item.name }}</p>
        <p v-if="e.item.who === 'them'" class="bubble" data-testid="bubble-them">{{ e.item.text }}</p>
        <p v-else class="small muted center">{{ e.item.text }}</p>
      </template>
      <p v-if="said.loading" class="bubble typing" data-testid="placeholder">…</p>
      <CrowdFail v-if="said.reason" :reason="said.reason" @retry="request" />
      <template v-if="live">
        <p v-if="liveMine" class="bubble me" data-testid="bubble-me">{{ liveMine }}</p>
        <template v-for="(l, i) in liveLines" :key="i">
          <p v-if="l.who === 'them'" class="bubble" data-testid="bubble-them">{{ l.text }}</p>
          <p v-else class="small muted center">{{ l.text }}</p>
        </template>
        <p class="bubble typing" data-testid="typing">正在輸入<span aria-hidden="true">…</span></p>
      </template>
      <div v-if="lastTurn !== null" class="swipes">
        <template v-if="versions.length > 1">
          <button class="ghost small" aria-label="上一版" data-testid="chat-prev" :disabled="game.busy || curIdx <= 0" @click="jump(-1)">‹</button>
          <span class="small muted">{{ versions[curIdx]?.index }}/{{ versions.length }}</span>
          <button class="ghost small" aria-label="下一版" data-testid="chat-next" :disabled="game.busy || curIdx >= versions.length - 1" @click="jump(1)">›</button>
        </template>
        <button class="ghost small" data-testid="chat-regenerate" :disabled="game.busy || !game.swipe.canRegenerate" :title="game.swipe.reason" @click="game.regenerate().then(fail)"><GameIcon name="refresh" :size="13" />重生成</button>
        <ReextractButton @press="game.reextract().then(fail)" />
      </div>
      <p v-if="open && game.busy && !live" class="small muted center">等這一輪結束</p>
      <p v-if="open && !game.busy" class="center"><button class="small" :class="{ off: open.disabled }" @click="read">{{ open.label }}</button></p>
    </div>
    <p v-if="refused" class="small warn">{{ refused }}</p>
    <p v-if="failure" class="small error" data-testid="chat-error">{{ failure }}</p>
    <p v-if="game.pending?.reextract" class="small muted center">重新記錄中…</p>
    <p v-if="note" class="small muted center">{{ note }}</p>
    <form v-if="send" class="cform" @submit.prevent="submit">
      <button v-if="attach" type="button" class="ghost" :class="{ off: attach.disabled }" :aria-label="attach.label" :title="attach.label" data-testid="chat-attach" @click="emit('press', attach)"><GameIcon name="image" :size="16" /></button>
      <input v-model="draft" :placeholder="send.placeholder" :aria-label="send.label" autocomplete="off" />
      <button v-if="game.busy" type="button" class="danger" @click="game.stop()">停止</button>
      <button v-else type="submit" class="primary" :class="{ off: send.disabled }" :disabled="!draft.trim()">傳送</button>
    </form>
    <p v-else-if="attach" class="center"><button class="small" data-testid="chat-attach" @click="emit('press', attach)">{{ attach.label }}</button></p>
  </div>
</template>

<style scoped>
.chat { display: flex; flex-direction: column; flex: 1; min-height: 0; }
.chead { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 0 10px 4px; }
.who { border: none; padding: 2px; min-width: 0; }
.bubbles { flex: 1; min-height: 0; overflow-y: auto; padding: 0 12px 8px; overflow-wrap: anywhere; }
.center { text-align: center; margin: 6px 0; }
.bubble { width: fit-content; max-width: 80%; padding: 6px 11px; border-radius: 14px; background: var(--panel-2); margin: 5px 0; white-space: pre-wrap; }
.bubble.me { margin-left: auto; background: #5a2445; }
.typing { color: var(--muted); font-size: var(--fs-sm); animation: blink 1.2s infinite; }
@keyframes blink { 50% { opacity: 0.4; } }
.shot { width: 70%; margin: 6px 0 0 auto; border-radius: 12px; overflow: hidden; }
.name { margin: 6px 0 -3px 4px; }
.error { white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
.swipes { display: flex; align-items: center; justify-content: flex-end; gap: 4px; }
.cform { display: flex; gap: 6px; padding: 8px 10px; border-top: 1px solid var(--border); flex: none; }
.cform input { flex: 1; min-width: 0; border-radius: 999px; }
.warn { color: var(--warn); margin: 0; padding: 0 12px; }
.error { color: var(--danger); margin: 0; padding: 0 12px 4px; }
.off { opacity: 0.45; }
</style>
