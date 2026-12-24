<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { BODY_PARTS, type BodyPartId, type Protagonist } from '@engine/core/state'
import { descriptionOf, partsOf } from '@engine/modules/core/people'
import { useGame } from '@/stores/game'

// 主角的背景與十四個部位（07 章 §2.7）：平常只列有寫的，私密的收起；editing 時全部可改。
// 改了走 edit_protagonist（只送改到的欄位，空字串＝清空），能不能改由引擎說了算。
// tick：引擎直接改 protagonist，物件不換；父層每一輪給新的物件，下面的 computed 才會重算
const props = defineProps<{ pc: Protagonist; editing: boolean; tick: object }>()
const game = useGame()

const FIELDS = ['name', 'pronouns', 'drawAs', 'description'] as const
type Field = (typeof FIELDS)[number]
const source = computed(() => {
  void props.tick
  const parts = partsOf(props.pc)
  return Object.fromEntries([['name', props.pc.name], ['pronouns', props.pc.pronouns], ['drawAs', props.pc.drawAs ?? ''], ['description', descriptionOf(props.pc)], ...BODY_PARTS.map((p) => [p.id, parts[p.id] ?? ''])]) as Record<Field | BodyPartId, string>
})

const openParts = BODY_PARTS.filter((p) => !p.intimate)
const GROUPS = [
  { id: 'overall', title: '整體', defs: openParts.filter((p) => p.group === 'overall') },
  { id: 'part', title: '部位', defs: openParts.filter((p) => p.group === 'part') },
]
const intimate = BODY_PARTS.filter((p) => p.intimate)
const written = (defs: typeof BODY_PARTS) => defs.filter((p) => source.value[p.id])
const hidden = computed(() => written(intimate))

const form = reactive({ ...source.value })
let base = { ...source.value }
const error = ref('')
// 資料變了（剛存完、這一輪剛結束）：玩家沒動過的欄位跟著換
watch(source, (next) => {
  for (const k of Object.keys(next) as (keyof typeof next)[]) {
    if (form[k] === base[k]) form[k] = next[k]
    base[k] = next[k]
  }
})
watch(
  () => props.editing,
  () => {
    Object.assign(form, source.value)
    base = { ...source.value }
    error.value = ''
  },
)

function save() {
  const parts: Partial<Record<BodyPartId, string>> = {}
  for (const { id } of BODY_PARTS) if (form[id] !== base[id]) parts[id] = form[id]
  const changed = {
    ...Object.fromEntries(FIELDS.filter((k) => form[k] !== base[k]).map((k) => [k, form[k]])),
    ...(Object.keys(parts).length ? { parts } : {}),
  }
  const why = game.instant({ type: 'edit_protagonist', params: changed })
  error.value = why ?? ''
}
</script>

<template>
  <form v-if="editing" class="bform" data-testid="pc-form" novalidate @submit.prevent="save">
    <p class="small muted">改了立刻生效，不花一輪；重生成、回到這一輪之前都還在。</p>
    <div class="who">
      <label class="lab">名字<input v-model="form.name" maxlength="40" /></label>
      <label class="lab">稱呼<input v-model="form.pronouns" maxlength="8" /></label>
    </div>
    <label class="lab">畫圖時的外表（可不寫）<input v-model="form.drawAs" maxlength="100" placeholder="稱呼和外表不一樣時寫，例：年輕女性的樣子" /></label>
    <label class="lab">背景與其他<textarea v-model="form.description" rows="4" /></label>
    <fieldset v-for="g in GROUPS" :key="g.id">
      <legend class="small">{{ g.title }}</legend>
      <label v-for="p in g.defs" :key="p.id" class="lab">{{ p.name }}<textarea v-model="form[p.id]" rows="1" maxlength="300" :placeholder="p.hint" /></label>
    </fieldset>
    <details class="intimate" data-testid="pc-intimate">
      <summary class="small">私密（{{ intimate.length }} 欄）</summary>
      <label v-for="p in intimate" :key="p.id" class="lab">{{ p.name }}<textarea v-model="form[p.id]" rows="1" maxlength="300" :placeholder="p.hint" /></label>
    </details>
    <div class="row save">
      <button class="small primary" type="submit" :disabled="game.busy">儲存</button>
      <span v-if="error" class="small warn-text" data-testid="pc-error">{{ error }}</span>
    </div>
  </form>
  <div v-else class="body" data-testid="pc-body">
    <p v-if="source.drawAs" class="small muted" data-testid="pc-draw-as">畫圖時的外表：{{ source.drawAs }}</p>
    <p class="desc">{{ source.description || '（還沒有描述）' }}</p>
    <template v-for="g in GROUPS" :key="g.id">
      <template v-if="written(g.defs).length">
        <h4>{{ g.title }}</h4>
        <dl class="small" :data-testid="`pc-${g.id}`">
          <template v-for="p in written(g.defs)" :key="p.id"><dt class="muted">{{ p.name }}</dt><dd>{{ source[p.id] }}</dd></template>
        </dl>
      </template>
    </template>
    <details v-if="hidden.length" class="intimate" data-testid="pc-intimate">
      <summary class="small">私密（{{ hidden.length }} 欄）</summary>
      <dl class="small">
        <template v-for="p in hidden" :key="p.id"><dt class="muted">{{ p.name }}</dt><dd>{{ source[p.id] }}</dd></template>
      </dl>
    </details>
  </div>
</template>

<style scoped>
.desc { white-space: pre-wrap; line-height: 1.8; }
h4 { margin: 12px 0 4px; color: var(--accent-2); font-size: var(--fs-sm); }
dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 2px 10px; margin: 0; line-height: 1.7; }
dd { margin: 0; overflow-wrap: anywhere; white-space: pre-wrap; }
.intimate { margin-top: 10px; }
.intimate summary { cursor: pointer; color: var(--muted); }
.bform { display: grid; gap: 8px; margin-bottom: 10px; }
.bform p { margin: 0; }
fieldset { display: grid; gap: 6px; border: none; padding: 0; margin: 0; min-width: 0; }
legend { padding: 0; margin-bottom: 4px; color: var(--accent-2); }
textarea, input { width: 100%; }
textarea { resize: vertical; }
.who { display: grid; grid-template-columns: minmax(0, 1fr) 90px; gap: 8px; }
.intimate .lab { margin-top: 6px; }
</style>
