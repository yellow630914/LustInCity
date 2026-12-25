<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import GameIcon from '@/components/ui/GameIcon.vue'
import Hint from '@/components/ui/Hint.vue'
import GoodsPage from '@/components/world/GoodsPage.vue'
import type { CharacterDef, LoreCategory, LoreEntry, ScheduleSlot } from '@engine/world/types'
import { DEFAULT_DAY_PARTS, weekdayNames } from '@engine/world/calendar'
import { TASK_IDS, type TaskId } from '@engine/prompts/types'
import { countsOf, useWorld } from '@/stores/world'
import { useGame } from '@/stores/game'
import { downloadText, pickTextFile, useUi } from '@/stores/ui'

// 世界書：世界包的開關與匯入匯出、條目、角色、地點。修改寫進「玩家修改」包，內建資料不動。
const world = useWorld()
const game = useGame()
const ui = useUi()
const merged = computed(() => world.merged)

const PAGES = [
  { id: 'packs', label: '世界包', icon: 'folder' },
  { id: 'lore', label: '條目', icon: 'book' },
  { id: 'characters', label: '角色', icon: 'users' },
  { id: 'goods', label: '商品', icon: 'handbag' },
  { id: 'locations', label: '地點', icon: 'map' },
] as const
const page = ref<(typeof PAGES)[number]['id']>('packs')
const dirty = ref(false)

const CATEGORIES: { id: LoreCategory; name: string }[] = [
  { id: 'directive', name: '指令' },
  { id: 'setting', name: '設定' },
  { id: 'knowledge', name: '知識' },
  { id: 'rule', name: '規則' },
]
const catName = (c: LoreCategory) => CATEGORIES.find((x) => x.id === c)?.name ?? c
const TASK_NAMES: Record<TaskId, string> = { intent: '意圖', narration: '正文', extraction: '萃取', summarization: '摘要', crowd: '社群' }

// ---- 世界包 ----
function toggle(id: string, on: boolean) {
  world.setEnabled(id, on)
  dirty.value = true
}
async function doImport() {
  const f = await pickTextFile()
  if (!f) return
  try {
    const { pack, problems } = await world.importJson(f.text, f.name)
    dirty.value = true
    ui.notify(`已匯入「${pack.meta.name}」：${countsOf(pack).join('、') || '沒有內容'}${problems.length ? `，${problems.length} 個問題` : ''}`)
  } catch (e) {
    ui.notify(`匯入失敗：${e instanceof Error ? e.message : String(e)}`)
  }
}
function doExport(id: string, name: string) {
  downloadText(`${name}.json`, world.exportPack(id))
}
function removePack(id: string, name: string) {
  if (!confirm(`刪除世界包「${name}」？`)) return
  world.removePack(id)
  dirty.value = true
}
function resetOverrides() {
  if (!confirm('清除世界書畫面裡做過的所有修改（條目、角色與商品）？')) return
  world.resetOverrides()
  dirty.value = true
}

// ---- 條目 ----
const q = ref('')
const loreList = computed(() => {
  const s = q.value.trim()
  const list = [...merged.value.lore].sort((a, b) => a.order - b.order)
  return s ? list.filter((e) => e.name.includes(s) || e.keys.some((k) => k.includes(s)) || e.content.includes(s)) : list
})
const lore = ref<LoreEntry | null>(null)
const loreKeys = ref('')
function editLore(e: LoreEntry) {
  lore.value = JSON.parse(JSON.stringify(e)) as LoreEntry
  loreKeys.value = e.keys.join('、')
}
function newLore() {
  editLore({ id: world.newLoreId(), name: '新條目', category: 'setting', keys: [], content: '', constant: false, enabled: true, order: 100, tasks: ['narration'] })
}
function saveLore() {
  if (!lore.value) return
  lore.value.keys = loreKeys.value.split(/[、,，\n]/).map((k) => k.trim()).filter(Boolean)
  world.saveLore(lore.value)
  dirty.value = true
  ui.notify('已儲存條目')
}
function resetLore(id: string) {
  world.resetLore(id)
  dirty.value = true
  const e = merged.value.lore.find((x) => x.id === id)
  if (e) editLore(e)
  else lore.value = null
}
function toggleAudience(narratorOnly: boolean) {
  if (!lore.value) return
  if (narratorOnly) {
    lore.value.audience = 'narrator'
    lore.value.tasks = ['narration']
  }
  else delete lore.value.audience
}
function toggleTask(t: TaskId) {
  if (!lore.value) return
  const list = (lore.value.tasks ??= ['narration'])
  const i = list.indexOf(t)
  if (i >= 0) list.splice(i, 1)
  else list.push(t)
}

// ---- 角色 ----
const chars = computed(() => Object.values(merged.value.characters))
const ch = ref<CharacterDef | null>(null)
const chTags = ref('')
const chAliases = ref('')
const chError = ref('')
/** 正在看的停用角色（只能恢復，不能改） */
const offId = ref<string | null>(null)
const off = computed(() => world.disabledCharacters.find((c) => c.id === offId.value))
function editChar(c: CharacterDef) {
  offId.value = null
  ch.value = JSON.parse(JSON.stringify(c)) as CharacterDef
  chTags.value = (c.tags ?? []).join('、')
  chAliases.value = (c.aliases ?? []).join('、')
  chError.value = ''
}
function newChar() {
  let n = chars.value.length + 1
  while (merged.value.characters[`npc_user${n}`] || world.disabledCharacters.some((c) => c.id === `npc_user${n}`)) n++
  editChar({ id: `npc_user${n}`, name: '', age: 20, description: '', tags: [] })
}

// 作息：星期、時段一個都沒勾＝每天、整天；存的時候照勾的（ADR 0077）
const dayNames = computed(() => weekdayNames(merged.value.calendar))
const dayParts = computed(() => merged.value.dayParts ?? DEFAULT_DAY_PARTS)
function addSlot() {
  if (!ch.value) return
  ;(ch.value.schedule ??= []).push({ locationId: ch.value.locationId ?? locations.value[0]?.id ?? '' })
}
function removeSlot(i: number) {
  ch.value?.schedule?.splice(i, 1)
  if (!ch.value?.schedule?.length) delete ch.value?.schedule
}
function toggleIn<K extends 'days' | 'parts'>(slot: ScheduleSlot, key: K, v: NonNullable<ScheduleSlot[K]>[number]) {
  const now = (slot[key] ?? []) as (typeof v)[]
  const next = now.includes(v) ? now.filter((x) => x !== v) : [...now, v].sort()
  if (next.length) slot[key] = next as ScheduleSlot[K]
  else delete slot[key]
}

function saveChar() {
  if (!ch.value) return
  if (!ch.value.name.trim()) {
    chError.value = '請填名字'
    return
  }
  ch.value.tags = chTags.value.split(/[、,，]/).map((k) => k.trim()).filter(Boolean)
  const al = chAliases.value.split(/[、,，]/).map((k) => k.trim()).filter(Boolean)
  if (al.length) ch.value.aliases = al
  else delete ch.value.aliases
  const err = world.saveCharacter(ch.value)
  chError.value = err ?? ''
  if (!err) {
    dirty.value = true
    ui.notify('已儲存角色（之後新開的遊戲用新的）')
  }
}
function resetChar(id: string) {
  world.resetCharacter(id)
  dirty.value = true
  const c = merged.value.characters[id]
  if (c) editChar(c)
  else ch.value = null
}

function showDisabled(id: string) {
  offId.value = id
  ch.value = null
}
function disableChar(id: string) {
  world.disableCharacter(id)
  dirty.value = true
  showDisabled(id)
}
function enableChar(id: string) {
  world.enableCharacter(id)
  dirty.value = true
  const c = merged.value.characters[id]
  if (c) editChar(c)
}

// 有問題的資料（引擎檢查）：句子裡被停用的人換成名字，其他 id 照原樣
const problems = computed(() =>
  world.problems.map(({ module, problem }) => {
    let text = problem
    for (const c of world.disabledCharacters) text = text.replace(new RegExp(`(?<![A-Za-z0-9_])${c.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_])`, 'g'), () => c.name)
    return { module, text }
  }),
)

const locations = computed(() => Object.values(merged.value.locations))
const locName = (id?: string) => (id ? merged.value.locations[id]?.name ?? id : '')

onBeforeUnmount(() => {
  if (dirty.value) game.refresh()
})
</script>

<template>
  <div class="page"><div class="page-inner">
    <header class="page-head"><h2><GameIcon name="globe" :size="20" />世界書</h2></header>
    <nav class="row tabs pages">
      <button v-for="p in PAGES" :key="p.id" :class="{ active: page === p.id }" @click="page = p.id"><GameIcon :name="p.icon" :size="15" />{{ p.label }}</button>
      <span class="grow" />
      <span class="muted small">{{ merged.meta.name }} · {{ merged.meta.city }}</span>
    </nav>

    <p v-if="world.saveFailed" class="warn-text small" data-testid="world-save-failed">瀏覽器存不下了：這次的修改關掉頁面就會不見。可以先匯出「玩家修改」。</p>

    <section v-if="page === 'packs'" class="grid">
      <p class="muted small">世界包依序疊加：base 包提供世界概述、地點與開局，addon 包增加或覆蓋條目、地點、角色與商品。「玩家修改」永遠疊在最上面。角色與完整世界的勾選只影響之後新開的遊戲：每個存檔用自己的。</p>
      <div v-for="p in world.slots" :key="p.id" class="item row">
        <label class="check"><input type="checkbox" :checked="p.enabled" @change="toggle(p.id, ($event.target as HTMLInputElement).checked)" /></label>
        <div class="grow">
          <strong>{{ p.name }}</strong>
          <span class="chip small">{{ p.kind === 'base' ? '完整世界' : '擴充' }}</span>
          <span v-if="p.builtin" class="chip small">內建</span>
          <div class="muted small">{{ p.counts.join(' · ') || '沒有內容' }}</div>
        </div>
        <button class="ghost small" @click="doExport(p.id, p.name)"><GameIcon name="download" :size="14" />匯出</button>
        <button v-if="!p.builtin" class="ghost small danger" @click="removePack(p.id, p.name)"><GameIcon name="trash" :size="14" /></button>
      </div>
      <div class="item row">
        <div class="grow">
          <strong>玩家修改</strong>
          <div class="muted small">{{ [...world.overrideCounts, ...(world.disabledCharacters.length ? [`停用 ${world.disabledCharacters.length} 人`] : [])].join(' · ') || '還沒有修改' }}</div>
        </div>
        <button class="ghost small" @click="doExport(world.OVERRIDES_ID, '玩家修改')"><GameIcon name="download" :size="14" />匯出</button>
        <button class="ghost small danger" @click="resetOverrides"><GameIcon name="undo" :size="14" />清除</button>
      </div>
      <details v-if="problems.length" class="item problems small" data-testid="world-problems">
        <summary><GameIcon name="warning" :size="14" />資料有 {{ problems.length }} 個地方要看一下</summary>
        <p class="muted">遊戲會略過這些地方，不會壞。</p>
        <ul>
          <li v-for="(p, i) in problems" :key="i">{{ p.module }}：{{ p.text }}</li>
        </ul>
      </details>
      <div class="row">
        <button @click="doImport"><GameIcon name="upload" :size="15" />匯入世界書或世界包</button>
        <Hint text="可以匯入 SillyTavern 的世界書（JSON，有 entries 欄位；簡體會轉成繁體，地名「上海」換成「滬海」），或本遊戲匯出的世界包。" />
      </div>
    </section>

    <section v-else-if="page === 'lore'" class="split">
      <div class="list">
        <div class="row"><input v-model="q" class="grow" placeholder="搜尋名稱、關鍵字、內容" /><button class="ghost small" title="新增條目" @click="newLore"><GameIcon name="plus" :size="14" /></button></div>
        <ul>
          <li v-for="e in loreList" :key="e.id" :class="{ active: lore?.id === e.id, off: !e.enabled }" @click="editLore(e)">
            <span class="grow">{{ e.name }}</span>
            <span v-if="world.isOverridden('lore', e.id)" class="chip small" title="玩家修改過">改</span>
            <span class="chip small">{{ e.constant ? '常駐' : catName(e.category) }}</span>
          </li>
        </ul>
      </div>
      <div v-if="lore" class="editor grid">
        <div class="row">
          <input v-model="lore.name" class="grow" />
          <label class="check small"><input v-model="lore.enabled" type="checkbox" />啟用</label>
          <label class="check small"><input v-model="lore.constant" type="checkbox" />常駐</label>
          <label class="check small" title="敘事可以拿來寫伏筆，主角不知道；只送給正文"><input type="checkbox" data-testid="lore-audience" :checked="lore.audience === 'narrator'" @change="toggleAudience(($event.target as HTMLInputElement).checked)" />只給敘事（主角不知道）</label>
        </div>
        <div class="row">
          <label class="lab">分類<select v-model="lore.category"><option v-for="c in CATEGORIES" :key="c.id" :value="c.id">{{ c.name }}</option></select></label>
          <label class="lab">排序<input v-model.number="lore.order" type="number" class="num" /></label>
          <div class="lab">送給<div class="row"><label v-for="t in TASK_IDS" :key="t" class="check small" :title="lore.audience === 'narrator' ? '只給敘事的條目只送給正文' : undefined"><input type="checkbox" :data-testid="`lore-task-${t}`" :disabled="lore.audience === 'narrator'" :checked="lore.audience === 'narrator' ? t === 'narration' : (lore.tasks ?? ['narration']).includes(t)" @change="toggleTask(t)" />{{ TASK_NAMES[t] }}</label></div></div>
        </div>
        <label class="lab">觸發關鍵字（用頓號或逗號分隔）<input v-model="loreKeys" :disabled="lore.constant" /></label>
        <label class="lab">內容<textarea v-model="lore.content" rows="14" /></label>
        <label class="lab">備註（不送給 AI）<input v-model="lore.note" /></label>
        <div class="row">
          <span v-if="lore.sourceEntry !== undefined" class="muted small">原世界書條目 #{{ lore.sourceEntry }}</span>
          <span class="grow" />
          <button v-if="world.isOverridden('lore', lore.id)" class="ghost" @click="resetLore(lore.id)"><GameIcon name="undo" :size="14" />還原</button>
          <button class="primary" @click="saveLore"><GameIcon name="check" :size="14" />儲存</button>
        </div>
      </div>
      <p v-else class="muted">選一條條目來檢視或修改。</p>
    </section>

    <section v-else-if="page === 'characters'" class="split">
      <div class="list">
        <div class="row"><span class="grow muted small">{{ chars.length }} 個角色</span><button class="ghost small" title="新增角色" @click="newChar"><GameIcon name="userPlus" :size="14" /></button></div>
        <ul>
          <li v-for="c in chars" :key="c.id" :class="{ active: ch?.id === c.id }" @click="editChar(c)">
            <span class="grow">{{ c.name }}</span>
            <span v-if="world.isOverridden('characters', c.id)" class="chip small">改</span>
            <span class="muted small">{{ c.age }}</span>
          </li>
          <li v-for="c in world.disabledCharacters" :key="c.id" class="off" :class="{ active: offId === c.id }" data-testid="char-disabled" @click="showDisabled(c.id)">
            <span class="grow">{{ c.name }}</span>
            <span class="chip small">已停用</span>
          </li>
        </ul>
      </div>
      <div v-if="ch" class="editor grid">
        <div class="row">
          <label class="lab grow name-field">名字<input v-model="ch.name" /></label>
          <label class="lab">年齡<input v-model.number="ch.age" type="number" min="18" class="num" /></label>
          <label class="lab">所在地<select v-model="ch.locationId"><option :value="undefined">（不固定）</option><option v-for="l in locations" :key="l.id" :value="l.id">{{ l.name }}</option></select></label>
        </div>
        <div class="lab" data-testid="char-schedule">作息（什麼時候平常在哪裡；都不勾＝每天、整天。沒寫到的時間在所在地）
          <div v-for="(x, i) in ch.schedule ?? []" :key="i" class="item slot">
            <div class="row">
              <select v-model="x.locationId" class="grow" :aria-label="`作息第 ${i + 1} 段的地點`"><option v-for="l in locations" :key="l.id" :value="l.id">{{ l.name }}</option></select>
              <button class="ghost small danger" :title="`刪除作息第 ${i + 1} 段`" @click="removeSlot(i)"><GameIcon name="trash" :size="14" /></button>
            </div>
            <div class="row"><label v-for="(d, k) in dayNames" :key="d" class="check small"><input type="checkbox" :checked="x.days?.includes(k)" @change="toggleIn(x, 'days', k)" />{{ d }}</label></div>
            <div class="row"><label v-for="p in dayParts" :key="p.id" class="check small"><input type="checkbox" :checked="x.parts?.includes(p.id)" @change="toggleIn(x, 'parts', p.id)" />{{ p.name }}</label></div>
          </div>
          <div class="row"><button class="ghost small" @click="addSlot"><GameIcon name="plus" :size="14" />加一段作息</button></div>
        </div>
        <label class="lab">標籤（身分、職業…）<input v-model="chTags" /></label>
        <label class="lab">別名（正文裡的其他稱呼，頓號或逗號分開）<input v-model="chAliases" data-testid="char-aliases" /></label>
        <label class="lab">描述（外貌、個性、背景）<textarea v-model="ch.description" rows="10" /></label>
        <p class="muted small">停用與修改只影響之後新開的遊戲。進行中的遊戲，人物登場後在人物框裡改或移除。</p>
        <div class="row">
          <span v-if="chError" class="warn-text small">{{ chError }}</span>
          <span class="grow" />
          <button v-if="world.isOwnCharacter(ch.id)" class="ghost danger" @click="resetChar(ch.id)"><GameIcon name="trash" :size="14" />刪除</button>
          <template v-else-if="merged.characters[ch.id]">
            <button class="ghost" title="新的遊戲不會有這個人；資料留著，隨時可以恢復" @click="disableChar(ch.id)"><GameIcon name="eyeOff" :size="14" />停用</button>
            <button v-if="world.isOverridden('characters', ch.id)" class="ghost" @click="resetChar(ch.id)"><GameIcon name="undo" :size="14" />還原</button>
          </template>
          <button class="primary" @click="saveChar"><GameIcon name="check" :size="14" />儲存</button>
        </div>
      </div>
      <div v-else-if="off" class="editor grid" data-testid="char-off">
        <strong>{{ off.name }}</strong>
        <p class="desc">{{ off.description || '（還沒有描述）' }}</p>
        <p class="muted small">已停用：新的遊戲不會有這個人，資料留著。</p>
        <div class="row"><button class="primary" @click="enableChar(off.id)"><GameIcon name="undo" :size="14" />恢復</button></div>
      </div>
      <p v-else class="muted">選一個角色，或新增角色。</p>
    </section>

    <GoodsPage v-else-if="page === 'goods'" @dirty="dirty = true" />

    <section v-else class="grid">
      <div v-for="l in locations" :key="l.id" class="item">
        <div class="row"><strong>{{ l.name }}</strong><span v-if="l.parentId" class="muted small">在 {{ locName(l.parentId) }}</span><span v-for="t in l.tags ?? []" :key="t" class="chip small">{{ t }}</span></div>
        <p v-if="l.aliases?.length" class="muted small" data-testid="loc-aliases">又叫：{{ l.aliases.join('、') }}</p>
        <p class="small">{{ l.description }}</p>
        <p v-if="l.links?.length" class="muted small">通往：{{ l.links.map((x) => `${locName(x.to)}（${x.minutes} 分）`).join('、') }}</p>
      </div>
    </section>
  </div></div>
</template>

<style scoped>
.pages { margin-bottom: 12px; }
.grid { gap: 10px; }
.item { padding: 8px 10px; border: 1px solid var(--border); border-radius: var(--radius); background: #ffffff05; }
.item p { margin: 4px 0 0; }
.split { display: grid; grid-template-columns: 260px minmax(0, 1fr); gap: 14px; min-height: 420px; }
.list { display: flex; flex-direction: column; gap: 6px; min-height: 0; }
.list ul { list-style: none; margin: 0; padding: 0; overflow: auto; max-height: 60vh; border: 1px solid var(--border); border-radius: var(--radius); }
.list li { display: flex; gap: 6px; align-items: center; padding: 6px 8px; cursor: pointer; border-bottom: 1px solid #ffffff0a; }
.list li:hover { background: #ffffff08; }
.list li.active { background: #ff5fa21c; color: var(--accent); }
.list li.off { opacity: 0.5; }
.editor textarea { width: 100%; resize: vertical; }
.slot { display: grid; gap: 6px; }
.slot select { min-width: 0; }
.num { width: 80px; }
/* 名字欄不讓年齡欄蓋住：窄畫面放不下時後面的欄位換行 */
.name-field { min-width: 10em; }
.name-field input { width: 100%; }
.editor { align-content: start; }
.desc { white-space: pre-wrap; overflow-wrap: anywhere; margin: 0; }
.problems summary { cursor: pointer; color: var(--warn); display: flex; align-items: center; gap: 6px; }
.problems ul { margin: 4px 0 0; padding-left: 1.2em; overflow-wrap: anywhere; }
@media (max-width: 720px) { .split { grid-template-columns: 1fr; } }
</style>
