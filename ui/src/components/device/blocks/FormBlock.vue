<script setup lang="ts">
import { computed, ref } from 'vue'
import type { AppBlock, AppButton } from '@engine/kernel/device'
import { runCrowd } from '@engine/pipeline/crowd'
import CrowdFail from './CrowdFail.vue'
import PicView from '../PicView.vue'
import { useCrowd } from '@/stores/crowd'
import { useGame } from '@/stores/game'

// 表單：值打到一半退出去，草稿留著。preview：請 AI 看一次，收到的照欄位的 key 填回去（數字由引擎重算）
const props = defineProps<{ block: Extract<AppBlock, { kind: 'form' }>; id: string }>()
const emit = defineEmits<{ submit: [button: AppButton, done: () => void] }>()
const game = useGame()
const crowd = useCrowd()

const draft = computed(() => crowd.forms.get(props.id) ?? {})
const valueOf = (f: (typeof props.block.fields)[number]): any => {
  const v = draft.value[f.key]
  if (v !== undefined) return v
  return f.kind === 'choice' && f.many ? (f.value ? [f.value] : []) : (f.value ?? '')
}
const set = (key: string, v: unknown) => crowd.forms.set(props.id, { ...draft.value, [key]: v })
function pick(f: Extract<(typeof props.block.fields)[number], { kind: 'choice' }>, v: string) {
  if (!f.many) return set(f.key, v)
  const now = valueOf(f) as string[]
  set(f.key, now.includes(v) ? now.filter((x) => x !== v) : [...now, v])
}
const chosen = (f: (typeof props.block.fields)[number], v: string) => ([] as unknown[]).concat(valueOf(f)).includes(v)

/** 依別的欄位決定要不要出現（AppField.when） */
const shown = computed(() => props.block.fields.filter((f) => {
  const when = f.when
  const other = when && props.block.fields.find((x) => x.key === when.key)
  return !other || valueOf(other) === when.value
}))

/** 有填的欄位 */
const values = () =>
  Object.fromEntries(shown.value.flatMap((f): [string, unknown][] => {
    const v = valueOf(f)
    if (v === '' || (Array.isArray(v) && !v.length)) return []
    return [[f.key, f.kind === 'number' ? Number(v) : v]]
  }))
const button = (): AppButton => ({ ...props.block.submit, params: { ...props.block.submit.params, ...values() } })
const submit = () => {
  stopLooking()
  emit('submit', button(), () => crowd.forms.delete(props.id))
}

const looking = ref(false)
const reason = ref('')
let control: AbortController | null = null
// 送出、換局、讀檔、倒回之後才收到的，不再填回表單
const stopLooking = () => control?.abort()
async function preview() {
  const p = props.block.preview
  const s = game.session
  if (!p || !s || looking.value || game.busy) return
  reason.value = game.aiReady ? '' : '目前連不上'
  if (reason.value) return
  looking.value = true
  const mine = new AbortController()
  control = mine
  const epoch = game.epoch
  const stale = () => mine.signal.aborted || game.session !== s || game.epoch !== epoch
  try {
    const r = await runCrowd(s, p.crowd, { ...props.block.submit.params, ...values() }, {
      signal: mine.signal,
      onItem: (item) => {
        if (stale()) return
        for (const f of props.block.fields) {
          const v = (item as Record<string, unknown>)[f.key]
          if (v !== undefined) set(f.key, v)
        }
      },
    })
    if (game.session !== s) return
    if (r.source !== 'none') game.saved()
    if (!stale() && r.reason) reason.value = r.reason
  } catch (e) {
    if (!mine.signal.aborted) reason.value = e instanceof Error ? e.message : String(e)
  } finally {
    looking.value = false
  }
}
</script>

<template>
  <form class="form" data-testid="app-form" @submit.prevent="submit">
    <fieldset v-for="f in shown" :key="f.key" :data-key="f.key">
      <legend v-if="f.label" class="small muted">{{ f.label }}</legend>
      <template v-if="f.kind === 'text'">
        <textarea v-if="f.long" rows="4" :value="valueOf(f)" :placeholder="f.placeholder" :aria-label="f.label ?? f.placeholder" @input="set(f.key, ($event.target as HTMLTextAreaElement).value)" />
        <input v-else :value="valueOf(f)" :placeholder="f.placeholder" :aria-label="f.label ?? f.placeholder" @input="set(f.key, ($event.target as HTMLInputElement).value)" />
      </template>
      <label v-else-if="f.kind === 'number'" class="num">
        <input type="number" :min="f.min" :max="f.max" :value="valueOf(f)" :aria-label="f.label ?? f.unit" @input="set(f.key, ($event.target as HTMLInputElement).value)" />
        <span class="small muted">{{ f.unit }}</span>
      </label>
      <div v-else class="opts" :class="{ pics: f.options.some((o) => o.pic) }">
        <button v-for="o in f.options" :key="o.value" type="button" class="opt" :class="{ on: chosen(f, o.value) }" :aria-pressed="chosen(f, o.value)" :data-value="o.value" @click="pick(f, o.value)">
          <PicView v-if="o.pic" :pic="o.pic" ratio="1 / 1" bare thumb />
          <span>{{ o.label }}</span>
          <span v-if="o.hint" class="xs muted">{{ o.hint }}</span>
        </button>
      </div>
    </fieldset>
    <CrowdFail v-if="reason" :reason="reason" @retry="preview" />
    <p class="btns">
      <button v-if="block.preview" type="button" class="small" :disabled="looking || game.busy" data-testid="form-preview" @click="preview">{{ looking ? '看看中…' : block.preview.label }}</button>
      <button type="submit" class="primary" :class="{ off: block.submit.disabled }" :aria-disabled="block.submit.disabled ? 'true' : undefined">{{ block.submit.label }}</button>
    </p>
  </form>
</template>

<style scoped>
.form { display: grid; gap: 8px; }
fieldset { border: 0; margin: 0; padding: 0; min-width: 0; }
legend { padding: 0 0 3px; }
textarea, fieldset > input { width: 100%; }
textarea { resize: vertical; }
.num { display: flex; align-items: center; gap: 6px; }
.num input { width: 7em; }
.opts { display: flex; flex-wrap: wrap; gap: 6px; }
.pics { display: grid; grid-template-columns: repeat(3, 1fr); }
.opt { display: grid; justify-items: center; gap: 2px; white-space: normal; padding: 5px 10px; min-width: 0; }
.pics .opt { padding: 3px; }
.opt.on { border-color: var(--accent); color: var(--accent); box-shadow: var(--glow); }
.btns { display: flex; gap: 8px; justify-content: flex-end; margin: 0; }
.off { opacity: 0.45; }
</style>
