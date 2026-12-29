<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import GameIcon from '../ui/GameIcon.vue'
import { useBatch } from '@/composables/useBatch'
import { placeIndex, type PlaceLike } from '@engine/world/places'

// 地點的樹與搜尋（世界書的地點頁、所有選地點的欄位共用）：只畫展開的那幾層；搜尋時換成一列一列的結果，附上在哪裡面。
const props = defineProps<{
  places: readonly PlaceLike[]
  selected?: string
  /** 不能選的（選上層時：自己與裡面的） */
  exclude?: ReadonlySet<string>
  /** 名稱後面的小標（例：改、新增） */
  marks?: Record<string, string>
  /** 打開就能打字 */
  focus?: boolean
}>()
const emit = defineEmits<{ pick: [id: string] }>()

const index = computed(() => placeIndex(props.places))
const q = ref('')
const input = ref<HTMLInputElement>()
const opened = ref(new Set<string>())

interface Row { place: PlaceLike; depth: number; kids: number; path?: string }
const rows = computed<Row[]>(() => {
  const ix = index.value
  if (q.value.trim()) return ix.search(q.value).filter((p) => !props.exclude?.has(p.id)).map((p) => ({ place: p, depth: 0, kids: 0, path: ix.above(p.id).map((x) => x.name).join(' › ') }))
  const out: Row[] = []
  const walk = (id: string | undefined, depth: number) => {
    for (const p of ix.inside(id)) {
      if (props.exclude?.has(p.id)) continue
      out.push({ place: p, depth, kids: ix.inside(p.id).length })
      if (opened.value.has(p.id)) walk(p.id, depth + 1)
    }
  }
  walk(undefined, 0)
  return out
})
const { box, end, limit, shown, top } = useBatch(rows)
watch(q, top)

function toggle(id: string) {
  const next = new Set(opened.value)
  if (!next.delete(id)) next.add(id)
  opened.value = next
}
/** 展開到選中的那一個，並捲到看得見 */
async function reveal() {
  const id = props.selected
  if (!id || !index.value.get(id)) return
  opened.value = new Set([...opened.value, ...index.value.above(id).map((p) => p.id)])
  const at = rows.value.findIndex((r) => r.place.id === id)
  if (at >= limit.value) limit.value = at + 1
  await nextTick()
  const el = box.value?.querySelector<HTMLElement>('li.active')
  if (el && box.value) box.value.scrollTop = Math.max(0, el.offsetTop - box.value.clientHeight / 2)
}
watch(() => props.selected, reveal)
onMounted(() => {
  void reveal()
  if (props.focus) input.value?.focus()
})
</script>

<template>
  <div class="ptree">
    <input ref="input" v-model="q" type="text" data-testid="place-search" aria-label="搜尋地點" placeholder="搜尋名稱、別名、在哪裡面" @keydown.enter.prevent="rows[0] && q.trim() && emit('pick', rows[0].place.id)" />
    <div v-if="q.trim()" class="muted small" data-testid="place-count">{{ rows.length ? `找到 ${rows.length} 個` : '沒有符合的地點' }}</div>
    <ul ref="box">
      <li v-for="r in shown" :key="r.place.id" :class="{ active: r.place.id === selected }" :style="{ paddingLeft: `${r.depth * 16 + 4}px` }" data-testid="place-row" :data-place="r.place.id">
        <button v-if="r.kids" type="button" class="ghost fold" :aria-expanded="opened.has(r.place.id)" :aria-label="`${opened.has(r.place.id) ? '收起' : '展開'}${r.place.name}`" @click="toggle(r.place.id)"><GameIcon :name="opened.has(r.place.id) ? 'down' : 'right'" :size="12" /></button>
        <span v-else-if="!r.path" class="fold" />
        <button type="button" class="ghost name" @click="emit('pick', r.place.id)">
          <span>{{ r.place.name }}<span v-if="r.kids && !opened.has(r.place.id)" class="muted small"> {{ r.kids }}</span></span>
          <span v-if="r.path" class="muted small">{{ r.path }}</span>
        </button>
        <span v-if="marks?.[r.place.id]" class="chip small">{{ marks[r.place.id] }}</span>
      </li>
      <li v-if="shown.length < rows.length" ref="end" class="end" aria-hidden="true" />
    </ul>
  </div>
</template>

<style scoped>
.ptree { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.ptree input { width: 100%; }
ul { position: relative; list-style: none; margin: 0; padding: 0; overflow: auto; max-height: var(--tree-height, 60vh); border: 1px solid var(--border); border-radius: var(--radius); }
li { display: flex; align-items: center; gap: 2px; padding-right: 6px; border-bottom: 1px solid #ffffff0a; }
li:hover { background: #ffffff08; }
li.active { background: #ff5fa21c; }
li.active .name { color: var(--accent); }
li.end { height: 1px; border: 0; }
li .chip { flex: none; }
.fold { flex: none; width: 26px; min-height: 32px; padding: 0; border: 0; display: inline-flex; align-items: center; justify-content: center; }
.name { flex: 1; min-width: 0; min-height: 32px; padding: 4px; border: 0; display: block; text-align: left; overflow-wrap: anywhere; white-space: normal; }
.name > span { display: block; }
.name > span > span { display: inline; margin-left: 6px; }
@media (max-width: 720px) { .fold { width: 34px; min-height: 40px; } .name { min-height: 40px; } }
</style>
