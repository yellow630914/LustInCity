<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { AppBlock, AppButton, AppCard } from '@engine/kernel/device'
import CardView from './CardView.vue'
import CrowdFail from './CrowdFail.vue'
import { useCrowd } from '@/stores/crowd'
import { useGame } from '@/stores/game'

// 一串卡片。引擎給的先畫；有 more 的在背後要，收到一則畫一則；ahead 的滑到這一頁的六成先要下一頁
const props = defineProps<{ block: Extract<AppBlock, { kind: 'cards' }>; id: string; editing?: boolean }>()
const emit = defineEmits<{ press: [button: AppButton, card: AppCard]; open: [card: AppCard] }>()
const game = useGame()
const crowd = useCrowd()

const feed = computed(() => crowd.feed(props.id))
watch(() => props.block.cards, (cards) => crowd.merge(props.id, cards), { immediate: true })
// 時間順的清單（朋友圈）照引擎的順序；一頁一頁往下要的（推薦流）不重排
watch([() => props.block.cards, () => feed.value.loading], ([cards, loading]) => {
  if (!loading && props.block.layout === 'list' && !props.block.more?.ahead) crowd.order(props.id, cards)
}, { immediate: true })
const reel = computed(() => props.block.layout === 'reel')
const columns = computed(() => {
  const all = feed.value.entries
  return props.block.layout === 'masonry' ? [0, 1].map((c) => all.filter((e) => e.col === c)) : [all]
})
const variant = computed(() => (reel.value ? 'reel' : props.block.layout === 'list' ? 'full' : props.block.layout === 'grid' ? 'thumb' : 'tile'))

const root = ref<HTMLElement | null>(null)
let scroller: HTMLElement | null = null
const short = ref(true)

function request(auto = false) {
  const more = props.block.more
  if (!more || !root.value) return
  feed.value.pageStart = reel.value ? scroller!.scrollHeight : root.value.offsetHeight
  void crowd.load(props.id, more, auto)
}
// 第一次打開就要；不預先拿的（沒寫過的種子）每次打開要一次
onMounted(() => {
  scroller = reel.value ? root.value : (root.value?.closest('[data-scroll]') as HTMLElement | null)
  for (const e of ['scroll', 'wheel', 'touchmove']) scroller?.addEventListener(e, onScroll, { passive: true })
  if (scroller && reel.value) scroller.scrollTop = feed.value.scroll
  if (props.block.more && (!props.block.more.ahead || !feed.value.asked)) request(true)
})
onBeforeUnmount(() => {
  for (const e of ['scroll', 'wheel', 'touchmove']) scroller?.removeEventListener(e, onScroll)
})
// 一輪結束後接著要
watch(() => game.busy, (busy) => { if (!busy && !feed.value.asked) request(true) })

/** 看到目前這一頁高度的六成 */
function onScroll() {
  if (!scroller || !root.value) return
  if (reel.value) feed.value.scroll = scroller.scrollTop
  if (!props.block.more?.ahead || feed.value.loading || feed.value.reason) return
  const total = reel.value ? scroller.scrollHeight : root.value.offsetHeight
  const seen = reel.value ? scroller.scrollTop + scroller.clientHeight : scroller.getBoundingClientRect().bottom - root.value.getBoundingClientRect().top
  const start = Math.min(feed.value.pageStart, total)
  if (seen >= start + (total - start) * 0.6) request()
}
// 整頁還不滿一個畫面時滑不動：給一顆按鈕
watch(() => [feed.value.entries.length, feed.value.loading], async () => {
  await nextTick()
  short.value = !!scroller && scroller.scrollHeight <= scroller.clientHeight + 4
}, { immediate: true, flush: 'post' })
</script>

<template>
  <div ref="root" class="cards" :class="block.layout" data-testid="cards" :data-layout="block.layout">
    <template v-if="block.layout === 'masonry'">
      <div v-for="(col, c) in columns" :key="c" class="col">
        <CardView v-for="e in col" :key="e.id" :card="e.item" variant="tile" :editing="editing" @press="(b) => emit('press', b, e.item)" @open="emit('open', e.item)" />
        <div v-if="feed.loading" class="sk" data-testid="placeholder" />
      </div>
    </template>
    <template v-else>
      <CardView v-for="e in columns[0]" :key="e.id" :card="e.item" :variant="variant" :editing="editing" @press="(b) => emit('press', b, e.item)" @open="emit('open', e.item)" />
      <template v-if="feed.loading">
        <div v-for="n in 2" :key="n" class="sk" data-testid="placeholder" />
      </template>
    </template>
    <div class="tail">
      <CrowdFail v-if="feed.reason" :reason="feed.reason" @retry="request()" />
      <p v-else-if="block.more && game.busy" class="small muted">等這一輪結束</p>
      <p v-else-if="!block.more && block.end" class="small muted" data-testid="cards-end">{{ block.end }}</p>
      <p v-else-if="block.more?.ahead && !feed.loading && feed.asked && short && !reel"><button class="small ghost" data-testid="cards-more" @click="request()">看更多</button></p>
    </div>
  </div>
</template>

<style scoped>
.cards { display: grid; gap: 8px; align-content: start; }
.masonry { grid-template-columns: 1fr 1fr; gap: 6px; align-items: start; }
.col { display: grid; gap: 6px; align-content: start; min-width: 0; }
.rooms { grid-template-columns: 1fr 1fr; gap: 6px; }
.grid { grid-template-columns: repeat(3, 1fr); gap: 3px; }
.tail { grid-column: 1 / -1; text-align: center; }
.tail p { margin: 6px 0; }
.tail :deep(.fail) { text-align: left; }
.reel { display: block; flex: 1; min-height: 0; overflow-y: auto; scroll-snap-type: y mandatory; }
.reel .sk { height: 100%; border-radius: 0; }
.reel .tail { scroll-snap-align: end; }
.sk { height: 150px; border-radius: 10px; background: var(--panel-2); animation: blink 1.2s infinite; }
@keyframes blink { 50% { opacity: 0.45; } }
@media (prefers-reduced-motion: reduce) { .sk { animation: none; } .reel { scroll-snap-type: none; } }
</style>
