<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import type { AppBlock, AppButton, AppTo, ChatRound } from '@engine/kernel/device'
import Avatar from '@/components/game/Avatar.vue'
import GameIcon from '@/components/ui/GameIcon.vue'
import CrowdFail from './CrowdFail.vue'
import PicView from '../PicView.vue'
import { useSubmit } from '@/composables/useSubmit'
import { useCrowd } from '@/stores/crowd'
import { useDevice } from '@/stores/device'
import { useGame } from '@/stores/game'

// 對話：往來由引擎給；傳出去立刻記下，對方的話由旁人的聲音一則一則長出來
const props = defineProps<{
  with: string
  name: string
  rounds: ChatRound[]
  send?: AppButton & { param: string; placeholder?: string }
  end?: AppButton
  note?: string
  more?: Extract<AppBlock, { kind: 'chat' }>['more']
  attach?: AppButton
  /** 清單在介面記憶體裡的鍵 */
  id: string
  editing?: boolean
}>()
const emit = defineEmits<{ press: [button: AppButton]; go: [to: AppTo] }>()
const crowd = useCrowd()
const game = useGame()
const device = useDevice()
const { ready } = useSubmit()

// ---- 對方的回覆 ----

// 邊寫邊長出氣泡；存回之後引擎的往來裡就有了，以它為準
const said = computed(() => crowd.feed(props.id))
// 寫完（或停下、沒存成）就拿掉邊寫邊出的：畫面上只留引擎的往來裡有的
watch(() => said.value.loading, (on) => { if (!on) said.value.entries = [] }, { immediate: true })
const request = () => { if (props.more) void crowd.load(props.id, props.more) }
const asked = computed(() => JSON.stringify(props.more ?? null))
// 停下或沒寫出來的同一份不自動再要，留著「再試一次」
watch(
  [asked, () => game.busy],
  ([m, busy]) => {
    if (said.value.held) Object.assign(said.value, { held: false, failed: m })
    if (m === 'null') said.value.failed = undefined
    else if (!busy && m !== said.value.failed) request()
  },
  { immediate: true },
)
const stopped = computed(() => !said.value.loading && !!props.more && asked.value === said.value.failed)
/** 玩家又做了一件事（傳、收回、換個回覆）：上次停下或沒寫出來的不算了 */
async function again() {
  Object.assign(said.value, { failed: undefined, held: false, reason: '', detail: '' })
  await nextTick()
  request()
}

// ---- 玩家做的事 ----

const draft = computed({ get: () => device.drafts[props.with] ?? '', set: (v: string) => (device.drafts[props.with] = v) })
const refused = ref('')

function submit() {
  const b = props.send
  const text = draft.value.trim()
  if (!b || !text || said.value.loading) return
  const why = b.disabled ?? game.instant({ type: b.command!, params: { ...b.params, [b.param]: text } })
  refused.value = why ?? ''
  if (why) return
  draft.value = ''
  if (b.to) emit('go', b.to)
  else void again()
}

/** 往來上的按鈕；主角的那一句因此拿掉了（收回）就放回輸入框 */
async function press(b: AppButton, round: ChatRound) {
  const count = () => props.rounds.filter((r) => r.me === round.me).length
  const before = count()
  // 回覆還在寫：先停下存好，這次的收回、換個回覆才蓋得到它
  if (said.value.loading) await crowd.settle(props.id)
  emit('press', b)
  await nextTick()
  if (round.me && count() < before && !draft.value) draft.value = round.me
  void again()
}

/** 把還沒寫的寫進故事：收起裝置，看著正文寫出來 */
function finish() {
  if (game.busy || !ready()) return
  device.close()
  void game.runFirst(props.end!.command!)
}
// 有還沒寫進故事的對話：記住在哪裡，主畫面的標籤點了回到這裡
watch(() => !!props.end, (on) => { if (on) device.keepPlace() }, { immediate: true })

const scroller = ref<HTMLElement | null>(null)
watch(
  () => [asked.value, props.rounds.length, said.value.entries.length, said.value.reason, stopped.value],
  async () => {
    await nextTick()
    if (scroller.value) scroller.value.scrollTop = scroller.value.scrollHeight
  },
  { immediate: true },
)
</script>

<template>
  <div class="chat" data-testid="device-chat">
    <!-- 標題列右邊 -->
    <Teleport defer to="[data-testid='device'] .headend">
      <button v-if="device.contact(props.with)" class="ghost who" title="看這個人" :aria-label="`看${name}的資料`" data-testid="chat-who" @click="device.openContact(props.with)"><Avatar :id="props.with" :name="name" :size="26" /></button>
      <button v-if="end" class="small" :disabled="game.busy" data-testid="chat-end" @click="finish">{{ end.label }}</button>
    </Teleport>
    <div ref="scroller" class="bubbles">
      <p v-if="!rounds.length && !said.entries.length && !said.loading" class="muted small center">還沒有訊息</p>
      <template v-for="(r, n) in rounds" :key="n">
        <p class="small muted center">{{ r.at }}</p>
        <div v-if="r.pic" class="shot"><PicView :pic="r.pic" ratio="4 / 3" /></div>
        <p v-if="r.me" class="bubble me" data-testid="bubble-me">{{ r.me }}</p>
        <template v-for="(l, i) in r.lines" :key="i">
          <p v-if="l.who === 'them' && l.name" class="name xs muted">{{ l.name }}</p>
          <p v-if="l.who === 'them'" class="bubble" data-testid="bubble-them">{{ l.text }}</p>
          <p v-else class="small muted center">{{ l.text }}</p>
        </template>
        <p v-if="r.buttons?.some((b) => editing || b.run !== 'edit')" class="acts">
          <button v-for="(b, i) in r.buttons.filter((b) => editing || b.run !== 'edit')" :key="i" class="ghost small" :class="b.tone" :disabled="game.busy" @click="press(b, r)">{{ b.label }}</button>
        </p>
      </template>
      <template v-for="e in said.entries" :key="e.id">
        <p v-if="e.item.name" class="name xs muted">{{ e.item.name }}</p>
        <p v-if="e.item.who === 'them'" class="bubble" data-testid="bubble-them">{{ e.item.text }}</p>
        <p v-else class="small muted center">{{ e.item.text }}</p>
      </template>
      <p v-if="said.loading" class="bubble typing" data-testid="placeholder">…</p>
      <CrowdFail v-if="said.reason || stopped" :reason="said.reason || '已停止'" :detail="said.detail" @retry="again" />
    </div>
    <p v-if="refused" class="small warn">{{ refused }}</p>
    <p v-if="note" class="small muted center" data-testid="chat-note">{{ note }}</p>
    <form v-if="send" class="cform" @submit.prevent="submit">
      <button v-if="attach" type="button" class="ghost" :class="{ off: attach.disabled }" :aria-label="attach.label" :title="attach.label" data-testid="chat-attach" @click="emit('press', attach)"><GameIcon name="image" :size="16" /></button>
      <input v-model="draft" :placeholder="send.placeholder" :aria-label="send.label" autocomplete="off" />
      <button v-if="said.loading" type="button" class="danger" @click="crowd.halt(props.id)">停止</button>
      <button v-else-if="game.busy" type="button" class="danger" @click="game.stop()">停止</button>
      <button v-else type="submit" class="primary" :class="{ off: send.disabled }" :disabled="!draft.trim()">傳送</button>
    </form>
    <p v-else-if="attach" class="center"><button class="small" data-testid="chat-attach" @click="emit('press', attach)">{{ attach.label }}</button></p>
  </div>
</template>

<style scoped>
.chat { display: flex; flex-direction: column; flex: 1; min-height: 0; }
.who { border: none; padding: 2px; min-width: 0; }
.bubbles { flex: 1; min-height: 0; overflow-y: auto; padding: 0 12px 8px; overflow-wrap: anywhere; }
.center { text-align: center; margin: 6px 0; }
.bubble { width: fit-content; max-width: 80%; padding: 6px 11px; border-radius: 14px; background: var(--panel-2); margin: 5px 0; white-space: pre-wrap; }
.bubble.me { margin-left: auto; background: #5a2445; }
.typing { color: var(--muted); font-size: var(--fs-sm); animation: blink 1.2s infinite; }
@keyframes blink { 50% { opacity: 0.4; } }
.shot { width: 70%; margin: 6px 0 0 auto; }
.shot :deep(.frame) { border-radius: 12px; }
.name { margin: 6px 0 -3px 4px; }
.acts { display: flex; align-items: center; justify-content: flex-end; gap: 4px; }
.cform { display: flex; gap: 6px; padding: 8px 10px; border-top: 1px solid var(--border); flex: none; }
.cform input { flex: 1; min-width: 0; border-radius: 999px; }
.warn { color: var(--warn); margin: 0; padding: 0 12px; }
.off { opacity: 0.45; }
</style>
