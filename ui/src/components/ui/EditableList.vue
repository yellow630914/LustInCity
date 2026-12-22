<script setup lang="ts" generic="T extends { id: string; text: string }">
import { nextTick, ref, watch } from 'vue'
import GameIcon from './GameIcon.vue'

// 可以直接改的一串文字（已知事實、人物筆記）：平常只畫清單；editing 時每一條有「改」「刪」，最後一列「補一條」。
// 能不能改、為什麼不能由呼叫端（引擎）回傳的理由決定，理由寫在那一列下面。
const props = defineProps<{
  items: T[]
  editing: boolean
  busy: boolean
  /** id 省略＝補一條。成功回 null */
  save: (id: string | undefined, text: string) => string | null
  remove: (id: string) => string | null
  itemTestid?: string
}>()
defineSlots<{ default(p: { item: T }): unknown }>()

/** 正在改哪一條（NEW 是補一條） */
const NEW = ':new'
const open = ref<string | null>(null)
const draft = ref('')
const error = ref<{ id: string; text: string } | null>(null)

watch(
  () => props.editing,
  () => {
    open.value = null
    error.value = null
  },
)

const root = ref<HTMLUListElement | null>(null)
function start(id: string, text: string) {
  open.value = id
  draft.value = text
  error.value = null
  void nextTick(() => root.value?.querySelector('textarea')?.focus())
}
function cancel() {
  open.value = null
  error.value = null
}
function confirm() {
  const id = open.value
  if (id === null || props.busy) return
  const why = props.save(id === NEW ? undefined : id, draft.value)
  if (why === null) cancel()
  else error.value = { id, text: why }
}
function onEnter(e: KeyboardEvent) {
  // 中文輸入法組字中的 Enter 是選字
  if (e.isComposing) return
  e.preventDefault()
  confirm()
}
function del(id: string) {
  const why = props.remove(id)
  error.value = why === null ? null : { id, text: why }
}
</script>

<template>
  <ul ref="root" class="elist">
    <li v-for="item in items" :key="item.id" :data-testid="itemTestid">
      <form v-if="editing && open === item.id" class="eform" @submit.prevent="confirm">
        <textarea v-model="draft" rows="2" maxlength="200" aria-label="內容" @keydown.enter.exact="onEnter" @keydown.esc.prevent.stop="cancel" />
        <button class="small primary" type="submit" :disabled="busy">確定</button>
        <button class="small ghost" type="button" @click="cancel">取消</button>
      </form>
      <div v-else class="erow">
        <span class="econtent"><slot :item="item" /></span>
        <span v-if="editing" class="ebtns">
          <button class="ghost small" data-testid="line-edit" :disabled="busy" @click="start(item.id, item.text)">改</button>
          <button class="ghost small danger" data-testid="line-delete" :disabled="busy" @click="del(item.id)">刪</button>
        </span>
      </div>
      <p v-if="error?.id === item.id" class="eerror" data-testid="line-error">{{ error.text }}</p>
    </li>
    <li v-if="editing" class="eadd">
      <form v-if="open === NEW" class="eform" @submit.prevent="confirm">
        <textarea v-model="draft" rows="2" maxlength="200" aria-label="新的一條" @keydown.enter.exact="onEnter" @keydown.esc.prevent.stop="cancel" />
        <button class="small primary" type="submit" :disabled="busy">確定</button>
        <button class="small ghost" type="button" @click="cancel">取消</button>
      </form>
      <button v-else class="ghost small" data-testid="line-add" :disabled="busy" @click="start(NEW, '')"><GameIcon name="plus" :size="13" />補一條</button>
      <p v-if="error?.id === NEW" class="eerror" data-testid="line-error">{{ error.text }}</p>
    </li>
  </ul>
</template>

<style scoped>
.erow { display: flex; gap: 6px; align-items: flex-start; min-width: 0; }
.econtent { flex: 1; min-width: 0; display: flex; gap: 6px; align-items: baseline; word-break: break-word; overflow-wrap: anywhere; }
.ebtns { flex: none; display: inline-flex; gap: 2px; }
.ebtns button { padding: 0 7px; font-size: var(--fs-xs); }
.eform { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 6px; margin: 4px 0; }
.eform textarea { flex: 1 0 100%; font-size: var(--fs-sm); }
.eadd { list-style: none; margin-top: 4px; }
.eerror { margin: 2px 0; color: var(--warn); }
</style>
