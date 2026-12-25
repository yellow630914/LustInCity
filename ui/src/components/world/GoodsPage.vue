<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import GameIcon from '@/components/ui/GameIcon.vue'
import { findRows, listParts, listRows, packCounts, PART, rowFilters, shownFields, type ListField, type ListRow, type ModuleList } from '@engine/world/lists'
import { useWorld } from '@/stores/world'
import { useUi } from '@/stores/ui'

// 世界書的「商品」頁：清單、欄位、檢查都照模組的宣告（engine/src/world/lists.ts），這裡只畫
const world = useWorld()
const ui = useUi()
const emit = defineEmits<{ dirty: [] }>()

const BATCH = 100
const commas = (n: number) => n.toLocaleString('en-US')

const lists = computed(() => world.lists.filter((l) => listParts(l, world.below.modules).length))
const listId = ref('')
const list = computed<ModuleList | undefined>(() => lists.value.find((l) => l.id === listId.value) ?? lists.value[0])
const tabCount = (l: ModuleList) => commas(packCounts({ modules: world.merged.modules }, [l])[0]?.count ?? 0)

// ---- 清單 ----
const rows = computed(() => (list.value ? listRows(list.value, world.below, world.overrides) : []))
const fields = computed(() => (list.value ? list.value.fields(world.below) : []))
const filters = computed(() => (list.value ? rowFilters(list.value, world.below, rows.value) : []))
const parts = computed(() => (list.value ? listParts(list.value, world.below.modules) : []))
const text = ref('')
const where = ref<Record<string, string>>({})
const state = ref<ListRow['state'] | ''>('')
const found = computed(() => findRows(rows.value, { text: text.value, where: where.value, state: state.value || undefined }))
const limit = ref(BATCH)
const shown = computed(() => found.value.slice(0, limit.value))

const ul = ref<HTMLElement>()
const end = ref<HTMLElement>()
function top() {
  limit.value = BATCH
  if (ul.value) ul.value.scrollTop = 0
}
watch([text, state, where], top, { deep: true })

// 捲到最後一格再多畫一批；limit 變了重新看一次（那一格可能還在畫面裡）
let io: IntersectionObserver | undefined
watch([end, limit], () => {
  io?.disconnect()
  if (!end.value) return
  io = new IntersectionObserver((e) => {
    if (e.some((x) => x.isIntersecting)) limit.value += BATCH
  }, { root: ul.value ?? null })
  io.observe(end.value)
}, { flush: 'post' })
onBeforeUnmount(() => io?.disconnect())

function pickList(id: string) {
  listId.value = id
  text.value = ''
  state.value = ''
  where.value = {}
  close()
  top()
}

// ---- 編輯 ----
/** of 省略＝新增中 */
const sel = ref<{ part: string; of?: string } | null>(null)
const draft = ref<Record<string, unknown>>({})
const error = ref('')
const root = ref<HTMLElement>()
const editor = ref<HTMLElement>()
const row = computed(() => (sel.value?.of === undefined ? undefined : rows.value.find((r) => r.part === sel.value!.part && r.of === sel.value!.of)))
const form = computed(() => !!sel.value && (sel.value.of === undefined || !!row.value))
const removed = computed(() => row.value?.state === 'removed')
const visible = computed(() => shownFields(fields.value, draft.value))
const partName = computed(() => parts.value.find((p) => p.id === sel.value?.part)?.name)

function close() {
  sel.value = null
  error.value = ''
}
function open(part: string, of?: string) {
  sel.value = of === undefined ? { part } : { part, of }
  error.value = ''
  draft.value = row.value ? (JSON.parse(JSON.stringify(row.value.item)) as Record<string, unknown>) : {}
}
/** 手機：清單在上、編輯區在下，點了之後捲過去 */
function toEditor() {
  if (window.matchMedia('(max-width: 720px)').matches) void nextTick(() => editor.value?.scrollIntoView({ block: 'start' }))
}
function pick(r: ListRow) {
  open(r.part, r.of)
  toEditor()
}
function add() {
  open(where.value[PART] || parts.value[0]?.id || '')
  toEditor()
}
const toList = () => root.value?.scrollIntoView({ block: 'start' })

function save() {
  if (!list.value || !sel.value) return
  const res = world.saveGoods(list.value, sel.value, draft.value)
  if (!res.ok) {
    error.value = res.reason
    return
  }
  open(sel.value.part, res.of)
  emit('dirty')
  ui.notify('已儲存')
}
function remove() {
  const r = row.value
  if (!list.value || !r) return
  if (r.state === 'added' && !confirm(`刪掉「${r.name}」？這是你自己加的，刪了就沒有了。`)) return
  world.removeGoods(list.value, { part: r.part, of: r.of })
  emit('dirty')
  if (r.state === 'added') close()
  else open(r.part, r.of)
}
function restore() {
  const r = row.value
  if (!list.value || !r) return
  const why = world.restoreGoods(list.value, { part: r.part, of: r.of })
  if (why) {
    error.value = why
    return
  }
  open(r.part, r.of)
  emit('dirty')
}

// ---- 欄位的值 ----
const str = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '')
/** 資料寫 id 或名稱都認得 */
const option = (f: ListField, v: unknown) => f.options?.find((o) => o.id === v || o.name === v)
const chosen = (f: ListField): string[] => ([] as unknown[]).concat(draft.value[f.id] ?? []).map(str).filter(Boolean)
const left = (f: ListField) => (f.options ?? []).filter((o) => !chosen(f).some((v) => option(f, v)?.id === o.id))
const words = (v: unknown) => (Array.isArray(v) ? v.join('、') : str(v))
const set = (f: ListField, v: unknown) => (draft.value[f.id] = v)
const value = (e: Event) => (e.target as HTMLInputElement).value
function addChoice(f: ListField, e: Event) {
  const el = e.target as HTMLSelectElement
  if (el.value) set(f, [...chosen(f), el.value])
  el.value = ''
}
const STATES = { changed: '改', added: '新增', removed: '已刪掉' } as const
</script>

<template>
  <section ref="root" class="goods">
    <p v-if="!list" class="muted">開著的世界包裡沒有商品。</p>
    <template v-else>
      <nav class="row tabs">
        <button v-for="l in lists" :key="l.id" :class="{ active: list.id === l.id }" :data-testid="`goods-tab-${l.id}`" @click="pickList(l.id)">{{ l.title }} {{ tabCount(l) }}</button>
      </nav>
      <p v-if="list.note" class="muted small note">{{ list.note }}</p>

      <div class="split">
        <div class="side">
          <div class="row search">
            <input v-model="text" class="grow" data-testid="goods-search" placeholder="搜尋名稱、描述" />
            <button data-testid="goods-new" @click="add"><GameIcon name="plus" :size="14" />新增</button>
          </div>
          <div class="row filters">
            <select v-for="f in filters" :key="f.id" :data-testid="`goods-filter-${f.id}`" :aria-label="f.label" :value="where[f.id] ?? ''" @change="where = { ...where, [f.id]: value($event) }">
              <option value="">全部{{ f.label }}</option>
              <option v-for="o in f.options" :key="o.id" :value="o.id">{{ o.name }}（{{ commas(o.count) }}）</option>
            </select>
            <select v-model="state" data-testid="goods-state" aria-label="狀態">
              <option value="">全部</option>
              <option value="changed">改過</option>
              <option value="added">新增</option>
              <option value="removed">刪掉</option>
            </select>
          </div>
          <div class="muted small" data-testid="goods-count">{{ found.length ? `符合的 ${commas(found.length)} ${list.unit}` : '沒有符合的' }}</div>
          <ul ref="ul">
            <li v-for="r in shown" :key="r.id" data-testid="goods-row" :class="{ active: sel?.part === r.part && sel?.of === r.of, off: r.state === 'removed' }" @click="pick(r)">
              <div class="grow">
                <div>{{ r.name }}</div>
                <div class="muted small">{{ r.brief }}</div>
              </div>
              <span v-if="r.state !== 'same'" class="chip small">{{ STATES[r.state] }}</span>
            </li>
            <li v-if="shown.length < found.length" ref="end" class="end" aria-hidden="true" />
          </ul>
        </div>

        <div ref="editor" class="editor">
          <div v-if="form" :key="`${list.id}:${sel!.part}:${sel!.of}`" class="grid" data-testid="goods-form">
            <button class="ghost small back" @click="toList"><GameIcon name="undo" :size="14" />回清單</button>
            <template v-if="list.part">
              <label v-if="sel!.of === undefined" class="lab">{{ list.part }}
                <select v-model="sel!.part" data-testid="goods-part"><option v-for="p in parts" :key="p.id" :value="p.id">{{ p.name }}</option></select>
              </label>
              <div v-else class="small" data-testid="goods-part">{{ list.part }}：{{ partName }}</div>
            </template>
            <fieldset :disabled="removed" class="grid">
              <div v-for="f in visible" :key="f.id" class="field" :data-testid="`goods-field-${f.id}`">
                <label v-if="f.kind === 'flag'" class="check"><input type="checkbox" :checked="draft[f.id] === true" @change="set(f, ($event.target as HTMLInputElement).checked)" />{{ f.label }}</label>
                <div v-else-if="f.kind === 'choices'" class="lab">
                  {{ f.label }}
                  <div class="row picked">
                    <button v-for="v in chosen(f)" :key="v" type="button" class="chip" :title="`拿掉${option(f, v)?.name ?? v}`" @click="set(f, chosen(f).filter((x) => x !== v))">{{ option(f, v)?.name ?? v }}<GameIcon name="close" :size="10" /></button>
                    <select v-if="left(f).length" :aria-label="`加一個${f.label}`" @change="addChoice(f, $event)">
                      <option value="">加一個</option>
                      <option v-for="o in left(f)" :key="o.id" :value="o.id">{{ o.name }}</option>
                    </select>
                  </div>
                </div>
                <label v-else class="lab">{{ f.label }}
                  <textarea v-if="f.kind === 'long'" rows="3" :value="str(draft[f.id])" @input="set(f, value($event))" />
                  <div v-else-if="f.kind === 'number'" class="row"><input type="number" class="num" :min="f.min" :max="f.max" :value="str(draft[f.id])" @input="set(f, value($event))" />{{ f.unit }}</div>
                  <select v-else-if="f.kind === 'choice' && f.options?.length" :value="option(f, draft[f.id])?.id ?? ''" @change="set(f, value($event))">
                    <option v-if="!f.required" value="">（不填）</option>
                    <option v-for="o in f.options" :key="o.id" :value="o.id">{{ o.name }}</option>
                  </select>
                  <input v-else :value="words(draft[f.id])" @input="set(f, value($event))" />
                </label>
                <div v-if="f.hint" class="muted small">{{ f.hint }}</div>
              </div>
            </fieldset>
            <div class="row actions">
              <span v-if="error" class="warn-text small" data-testid="goods-error">{{ error }}</span>
              <span class="grow" />
              <button v-if="removed" class="primary" data-testid="goods-restore" @click="restore"><GameIcon name="undo" :size="14" />恢復</button>
              <template v-else>
                <button v-if="sel!.of === undefined" class="ghost" data-testid="goods-cancel" @click="close">取消</button>
                <button v-if="row?.state === 'changed'" class="ghost" data-testid="goods-restore" @click="restore"><GameIcon name="undo" :size="14" />還原</button>
                <button v-if="row" class="ghost danger" data-testid="goods-remove" @click="remove"><GameIcon name="trash" :size="14" />刪除</button>
                <button class="primary" data-testid="goods-save" @click="save"><GameIcon name="check" :size="14" />儲存</button>
              </template>
            </div>
            <p class="muted small">離開這個畫面後，進行中的遊戲就用新的。已經買到的、配送中的東西不變。</p>
          </div>
          <p v-else class="muted">選一筆來檢視或修改，或新增。</p>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.note { margin: 6px 0 10px; }
.split { display: grid; grid-template-columns: 300px minmax(0, 1fr); gap: 14px; min-height: 420px; }
.side { display: flex; flex-direction: column; gap: 6px; min-width: 0; min-height: 0; }
.filters { flex-wrap: wrap; }
.filters select { flex: 1 1 130px; min-width: 0; max-width: 100%; }
.side ul { list-style: none; margin: 0; padding: 0; overflow: auto; max-height: 60vh; border: 1px solid var(--border); border-radius: var(--radius); }
.side li { display: flex; gap: 6px; align-items: center; padding: 6px 8px; cursor: pointer; border-bottom: 1px solid #ffffff0a; overflow-wrap: anywhere; }
.side li .grow { min-width: 0; }
.side li .chip { flex: none; }
.side li:hover { background: #ffffff08; }
.side li.active { background: #ff5fa21c; color: var(--accent); }
.side li.off { opacity: 0.5; }
.side li.end { height: 1px; padding: 0; border: 0; }
.editor { min-width: 0; }
.grid { gap: 10px; align-content: start; }
fieldset { border: 0; margin: 0; padding: 0; min-width: 0; display: grid; }
.field { min-width: 0; }
.field textarea { width: 100%; resize: vertical; }
.num { width: 110px; }
.picked { flex-wrap: wrap; }
.picked button { display: inline-flex; align-items: center; gap: 4px; cursor: pointer; }
.actions { flex-wrap: wrap; }
.back { display: none; justify-self: start; }
@media (max-width: 720px) {
  .split { grid-template-columns: minmax(0, 1fr); }
  .side ul { max-height: 45vh; }
  .back { display: inline-flex; }
  .goods button, .goods select, .goods input:not([type='checkbox']) { min-height: 40px; }
}
</style>
