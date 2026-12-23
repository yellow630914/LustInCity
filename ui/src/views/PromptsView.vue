<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import GameIcon from '@/components/ui/GameIcon.vue'
import Hint from '@/components/ui/Hint.vue'
import { TASK_IDS, type BlockPosition, type TaskId } from '@engine/prompts/types'
import { usePrompts } from '@/stores/prompts'
import { useGame } from '@/stores/game'
import { downloadText, pickTextFile, useUi } from '@/stores/ui'

// 提示詞組：引擎三個任務的提示詞、文風、自訂區塊、輸出清理與變數。改了立刻存，下一輪生效。
const prompts = usePrompts()
const game = useGame()
const ui = useUi()
const set = computed(() => prompts.set)

const TASK_NAMES: Record<TaskId, string> = { intent: '意圖解析', narration: '敘事正文', extraction: '記憶萃取', summarization: '章節摘要', crowd: '社群與聊天室' }
const POSITIONS: { id: BlockPosition; name: string }[] = [
  { id: 'system_end', name: 'system 最後' },
  { id: 'user_start', name: 'user 最前' },
  { id: 'user_end', name: 'user 最後' },
]
const PAGES = [
  { id: 'basic', label: '基本' },
  { id: 'tasks', label: '任務' },
  { id: 'styles', label: '文風' },
  { id: 'blocks', label: '自訂區塊' },
  { id: 'clean', label: '輸出清理' },
  { id: 'vars', label: '變數' },
] as const
const page = ref<(typeof PAGES)[number]['id']>('basic')
const task = ref<TaskId>('narration')

/** 顯示巨集名稱（模板裡不能直接寫兩個大括號） */
const M = (name: string) => `{{${name}}}`
const uid = (p: string) => `${p}${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`

function toggleTask(list: TaskId[], t: TaskId) {
  const i = list.indexOf(t)
  if (i >= 0) list.splice(i, 1)
  else list.push(t)
}

function addStyle() {
  set.value.styles.push({ id: uid('s'), name: '新的文風', text: '', on: true, tasks: ['narration'] })
}
function addBlock() {
  set.value.blocks.push({ id: uid('b'), name: '新的區塊', text: '', on: true, position: 'system_end', tasks: ['narration'] })
}
function addRegex() {
  set.value.regex.push({ id: uid('r'), name: '新的規則', pattern: '', flags: 'g', replace: '', on: true })
}
function addTag() {
  set.value.cleanTags.push({ tag: 'think', mode: 'strip', on: true })
}
function addRule() {
  set.value.tasks[task.value].rules.push({ id: uid('u'), name: '新的規則', text: '', on: true })
}
function regexError(pattern: string, flags: string): string {
  try {
    new RegExp(pattern, flags)
    return ''
  } catch (e) {
    return e instanceof Error ? e.message : String(e)
  }
}

// 變數：用陣列編輯，存回物件
const varList = ref(Object.entries(set.value.vars).map(([k, v]) => ({ k, v })))
function saveVars() {
  set.value.vars = Object.fromEntries(varList.value.filter((x) => x.k.trim()).map((x) => [x.k.trim(), x.v]))
}

async function doImport() {
  const f = await pickTextFile()
  if (!f) return
  try {
    prompts.importJson(f.text)
    varList.value = Object.entries(set.value.vars).map(([k, v]) => ({ k, v }))
    ui.notify('已匯入提示詞組')
  } catch (e) {
    ui.notify(`匯入失敗：${e instanceof Error ? e.message : String(e)}`)
  }
}
function doExport() {
  downloadText(`${set.value.name || 'promptset'}.json`, prompts.exportJson())
}
function doReset() {
  if (!confirm('還原成預設的提示詞組？目前的修改會全部消失。')) return
  prompts.reset()
  varList.value = Object.entries(set.value.vars).map(([k, v]) => ({ k, v }))
}
onBeforeUnmount(() => {
  saveVars()
  game.refresh()
})
</script>

<template>
  <div class="page"><div class="page-inner">
    <header class="page-head">
      <h2><GameIcon name="notes" :size="20" />提示詞</h2>
      <span class="grow" />
      <button class="ghost small" @click="doImport"><GameIcon name="upload" :size="14" />匯入</button>
      <button class="ghost small" @click="doExport"><GameIcon name="download" :size="14" />匯出</button>
      <button class="ghost small danger" @click="doReset"><GameIcon name="undo" :size="14" />還原預設</button>
    </header>

    <nav class="row tabs pages">
      <button v-for="p in PAGES" :key="p.id" :class="{ active: page === p.id }" @click="page = p.id">{{ p.label }}</button>
    </nav>

    <section v-if="page === 'basic'" class="grid">
      <label class="lab">名稱<input v-model="set.name" /></label>
      <label class="lab">輸出語言 <span class="muted small">{{ M('language') }}</span><input v-model="set.language" /></label>
      <label class="lab">敘事人稱 <span class="muted small">{{ M('perspective') }}</span><input v-model="set.perspective" /></label>
      <div class="row">
        <label class="lab">正文最少字數<input v-model.number="set.narrationLength.min" type="number" min="50" step="50" /></label>
        <label class="lab">最多字數<input v-model.number="set.narrationLength.max" type="number" min="100" step="50" /></label>
      </div>
      <p class="muted small">提示詞裡可以用 {{ M('user') }}（主角名）、{{ M('language') }}、{{ M('perspective') }}、{{ M('minLength') }}、{{ M('maxLength') }}，以及「變數」頁自訂的名稱。</p>
    </section>

    <section v-else-if="page === 'tasks'" class="grid">
      <nav class="row tabs">
        <button v-for="t in TASK_IDS" :key="t" :class="{ active: task === t }" @click="task = t">{{ TASK_NAMES[t] }}</button>
      </nav>
      <label class="lab">角色說明（system 最前面）<textarea v-model="set.tasks[task].preamble" rows="4" /></label>
      <div class="row"><strong>規則</strong><Hint text="鎖定的規則是引擎運作的前提（例如判定結果不可改寫、只輸出正文），不能關閉或修改。" /><span class="grow" /><button class="ghost small" @click="addRule"><GameIcon name="plus" :size="14" />新增規則</button></div>
      <div v-for="(r, i) in set.tasks[task].rules" :key="r.id" class="item">
        <div class="row">
          <label class="check"><input v-model="r.on" type="checkbox" :disabled="r.locked" /></label>
          <input v-model="r.name" class="grow" :disabled="r.locked" />
          <span v-if="r.locked" class="chip small"><GameIcon name="lock" :size="12" />鎖定</span>
          <button v-else class="ghost small danger" @click="set.tasks[task].rules.splice(i, 1)"><GameIcon name="trash" :size="14" /></button>
        </div>
        <textarea v-model="r.text" rows="2" :readonly="r.locked" />
      </div>
      <label class="lab">輸出格式（user 最後）<textarea v-model="set.tasks[task].outputSpec" rows="5" /></label>
    </section>

    <section v-else-if="page === 'styles'" class="grid">
      <div class="row"><span class="muted small">文風可以同時開好幾條，勾選要送到哪些任務。</span><span class="grow" /><button class="ghost small" @click="addStyle"><GameIcon name="plus" :size="14" />新增文風</button></div>
      <div v-for="(s, i) in set.styles" :key="s.id" class="item">
        <div class="row">
          <label class="check"><input v-model="s.on" type="checkbox" /></label>
          <input v-model="s.name" class="grow" />
          <label v-for="t in TASK_IDS" :key="t" class="check small"><input type="checkbox" :checked="s.tasks.includes(t)" @change="toggleTask(s.tasks, t)" />{{ TASK_NAMES[t] }}</label>
          <button class="ghost small danger" @click="set.styles.splice(i, 1)"><GameIcon name="trash" :size="14" /></button>
        </div>
        <textarea v-model="s.text" rows="3" />
      </div>
    </section>

    <section v-else-if="page === 'blocks'" class="grid">
      <div class="row"><span class="muted small">自訂區塊插在 system 最後，或 user 的前後。</span><span class="grow" /><button class="ghost small" @click="addBlock"><GameIcon name="plus" :size="14" />新增區塊</button></div>
      <div v-for="(b, i) in set.blocks" :key="b.id" class="item">
        <div class="row">
          <label class="check"><input v-model="b.on" type="checkbox" /></label>
          <input v-model="b.name" class="grow" />
          <select v-model="b.position"><option v-for="p in POSITIONS" :key="p.id" :value="p.id">{{ p.name }}</option></select>
          <label v-for="t in TASK_IDS" :key="t" class="check small"><input type="checkbox" :checked="b.tasks.includes(t)" @change="toggleTask(b.tasks, t)" />{{ TASK_NAMES[t] }}</label>
          <button class="ghost small danger" @click="set.blocks.splice(i, 1)"><GameIcon name="trash" :size="14" /></button>
        </div>
        <textarea v-model="b.text" rows="3" />
      </div>
      <p v-if="!set.blocks.length" class="muted small">還沒有自訂區塊。</p>
    </section>

    <section v-else-if="page === 'clean'" class="grid">
      <div class="row"><strong>正規表示式</strong><span class="muted small">作用在正文輸出</span><span class="grow" /><button class="ghost small" @click="addRegex"><GameIcon name="plus" :size="14" />新增</button></div>
      <div v-for="(r, i) in set.regex" :key="r.id" class="item">
        <div class="row">
          <label class="check"><input v-model="r.on" type="checkbox" /></label>
          <input v-model="r.name" class="grow" placeholder="名稱" />
          <button class="ghost small danger" @click="set.regex.splice(i, 1)"><GameIcon name="trash" :size="14" /></button>
        </div>
        <div class="row">
          <input v-model="r.pattern" class="grow mono" placeholder="pattern" />
          <input v-model="r.flags" class="mono flags" placeholder="flags" />
          <input v-model="r.replace" class="grow mono" placeholder="取代為" />
        </div>
        <p v-if="regexError(r.pattern, r.flags)" class="warn-text small">{{ regexError(r.pattern, r.flags) }}</p>
      </div>
      <div class="row"><strong>標籤清理</strong><Hint text="strip：連同內容刪掉（例如 &lt;think&gt;…&lt;/think&gt;）；unwrap：只拿掉標籤、保留內容。" /><span class="grow" /><button class="ghost small" @click="addTag"><GameIcon name="plus" :size="14" />新增</button></div>
      <div v-for="(t, i) in set.cleanTags" :key="i" class="row item">
        <label class="check"><input v-model="t.on" type="checkbox" /></label>
        <input v-model="t.tag" class="mono" />
        <select v-model="t.mode"><option value="strip">strip（刪掉內容）</option><option value="unwrap">unwrap（保留內容）</option></select>
        <button class="ghost small danger" @click="set.cleanTags.splice(i, 1)"><GameIcon name="trash" :size="14" /></button>
      </div>
    </section>

    <section v-else class="grid">
      <p class="muted small">自訂變數用 {{ M('名稱') }} 帶入任何提示詞。</p>
      <div v-for="(v, i) in varList" :key="i" class="row">
        <input v-model="v.k" class="mono" placeholder="名稱" @change="saveVars" />
        <input v-model="v.v" class="grow" placeholder="內容" @change="saveVars" />
        <button class="ghost small danger" @click="varList.splice(i, 1); saveVars()"><GameIcon name="trash" :size="14" /></button>
      </div>
      <div><button class="ghost small" @click="varList.push({ k: '', v: '' })"><GameIcon name="plus" :size="14" />新增變數</button></div>
    </section>
  </div></div>
</template>

<style scoped>
.pages { margin-bottom: 12px; }
.grid { gap: 10px; }
.item { display: grid; gap: 6px; padding: 8px; border: 1px solid var(--border); border-radius: var(--radius); background: #ffffff05; }
textarea { width: 100%; resize: vertical; }
.flags { width: 60px; }
</style>
