<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import type { AppBlock, AppButton, AppCard } from '@engine/kernel/device'
import CardView from './CardView.vue'
import CrowdFail from './CrowdFail.vue'
import { useCrowd } from '@/stores/crowd'
import { useGame } from '@/stores/game'

// 一則內容與底下的留言；留言邊寫邊出
const props = defineProps<{ block: Extract<AppBlock, { kind: 'post' }>; id: string; editing?: boolean }>()
const emit = defineEmits<{ press: [button: AppButton, card?: AppCard, value?: string] }>()
const game = useGame()
const crowd = useCrowd()
const feed = computed(() => crowd.feed(props.id))
watch(() => props.block.comments, (c) => crowd.merge(props.id, c, true), { immediate: true, deep: true })
/** 這次打開之後最後一次要的是哪一份 */
let asked = ''
function request(auto = false) {
  const more = props.block.more
  if (!more || game.busy || feed.value.loading) return
  asked = JSON.stringify(more)
  void crowd.load(props.id, more, auto)
}
onMounted(() => request(true))
// 要的東西換了（例：自己留言之後要人回）、或剛剛在忙：再要一次。沒寫出來的那一份不自動重要
watch([() => JSON.stringify(props.block.more), () => feed.value.loading, () => game.busy], ([key]) => {
  if (key && key !== asked) request(true)
})

/** 要打字的回覆就地打；不用打字的直接按 */
const text = ref('')
function send() {
  const b = props.block.reply
  const v = text.value.trim()
  if (!b || !v) return
  emit('press', b, undefined, v)
  if (b.disabled) return
  text.value = ''
  // 剛留的那一句要看得到（輸入框黏在底部）
  void nextTick(() => {
    const scroller = root.value?.closest('[data-scroll]')
    if (scroller) scroller.scrollTop = scroller.scrollHeight
  })
}
const root = ref<HTMLElement | null>(null)
</script>

<template>
  <div ref="root" class="post" data-testid="post">
    <CardView :card="block.card" variant="full" :editing="editing" @press="(b) => emit('press', b, block.card)" />
    <ul class="comments">
      <li v-for="e in feed.entries" :key="e.id" class="cm" :class="{ me: e.item.me }" data-testid="comment">
        <b class="small">{{ e.item.who }}</b>
        <span>{{ e.item.text }}</span>
        <button v-if="e.item.reply" class="ghost small" @click="emit('press', e.item.reply)">{{ e.item.reply.label }}</button>
      </li>
    </ul>
    <p v-if="block.noComments" class="small muted center" data-testid="no-comments">這則沒有留言可看</p>
    <p v-else-if="feed.loading" class="small muted center" data-testid="placeholder">留言載入中…</p>
    <CrowdFail v-if="!block.noComments && feed.reason" :reason="feed.reason" @retry="request()" />
    <p v-else-if="!block.noComments && block.more && game.busy" class="small muted center">等這一輪結束</p>
    <form v-if="block.reply?.ask" class="reply" @submit.prevent="send">
      <input v-model="text" :placeholder="block.reply.ask.placeholder ?? block.reply.ask.label" :aria-label="block.reply.ask.label" />
      <button type="submit" class="primary small" :class="{ off: block.reply.disabled }" :disabled="!text.trim()">{{ block.reply.label }}</button>
    </form>
    <button v-else-if="block.reply" class="small" :class="{ off: block.reply.disabled }" @click="emit('press', block.reply)">{{ block.reply.label }}</button>
  </div>
</template>

<style scoped>
.post { display: grid; gap: 6px; }
.comments { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
.cm { display: grid; justify-items: start; gap: 1px; border-bottom: 1px solid #ffffff0f; padding-bottom: 6px; font-size: var(--fs-sm); overflow-wrap: anywhere; }
.cm.me b { color: var(--accent); }
.cm button { padding: 0; font-size: var(--fs-xs); border: 0; color: var(--muted); }
.center { text-align: center; margin: 4px 0; }
.reply { display: flex; gap: 6px; position: sticky; bottom: -10px; background: var(--bg); padding: 6px 0 10px; }
.reply input { flex: 1; min-width: 0; border-radius: 999px; }
.off { opacity: 0.45; }
</style>
