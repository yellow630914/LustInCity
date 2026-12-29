<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import GameIcon from '@/components/ui/GameIcon.vue'
import { seedProblem } from '@engine/modules/common/director/data'
import { DIRECTION_MAX, DIRECTOR_ID } from '@engine/modules/common/director/types'
import { startEntries } from '@engine/world/start'
import type { LoreEntry } from '@engine/world/types'
import { useWorld } from '@/stores/world'
import { useGame } from '@/stores/game'

// 世界書的「劇情」頁（ADR 0086）：劇情節點（第幾天、會發生什麼）與只給敘事的秘密。
// 這一局的立刻生效；新遊戲的照劇本分開，寫進「玩家修改」。
const world = useWorld()
const game = useGame()
const emit = defineEmits<{ lore: [entry: LoreEntry] }>()

const NOW = ' now'
const where = ref(game.session ? NOW : '')
const live = computed(() => where.value === NOW)
const scenarios = computed(() => (world.merged.start?.options ?? []).filter((o) => o.scenario))
const at = computed(() => ({ option: where.value, module: DIRECTOR_ID, list: 'seeds' }))

interface Row { id: string; day: number; text: string; state: 'same' | 'changed' | 'added' | 'removed' | 'used' }
const rows = computed<Row[]>(() => {
  const list: Row[] = live.value
    ? (game.seeds ?? []).map((s) => ({ id: s.id, day: s.day, text: s.text, state: s.used ? 'used' : 'same' }))
    : startEntries(world.merged, where.value, DIRECTOR_ID, 'seeds').map((e) => ({ id: e.id, day: Number(e.item.day), text: String(e.item.text ?? ''), state: e.state }))
  return list.sort((a, b) => a.day - b.day)
})
const STATE = { same: '', changed: '改', added: '新增', removed: '已刪掉', used: '已經給過' } as const
const locked = (r: Row) => r.state === 'used' || r.state === 'removed'

/** 打到一半的：id → 內容；新增中的 id 是空字串 */
const drafts = ref<Record<string, { day: number | ''; text: string }>>({})
const error = ref<{ id: string; text: string } | null>(null)
watch(where, () => {
  drafts.value = {}
  error.value = null
})
const value = (r: Row) => drafts.value[r.id] ?? r
function type(r: { id: string; day: number | ''; text: string }, patch: { day?: number | ''; text?: string }) {
  drafts.value[r.id] = { day: r.day, text: r.text, ...drafts.value[r.id], ...patch }
}
const dayOf = (e: Event) => {
  const v = (e.target as HTMLInputElement).value
  return v === '' ? '' : Number(v)
}
const textOf = (e: Event) => (e.target as HTMLTextAreaElement).value
function forget(id: string) {
  delete drafts.value[id]
  error.value = null
}

function save(id: string) {
  const d = drafts.value[id]!
  const why = seedProblem(d.day, d.text) ?? (live.value ? game.instant({ type: 'edit_seed', params: { ...(id ? { id } : {}), day: d.day, text: d.text } }) : null)
  if (why) {
    error.value = { id, text: why }
    return
  }
  if (!live.value) world.saveStartEntry(at.value, id || `mine_${Date.now().toString(36)}`, { day: d.day, text: d.text.trim() })
  forget(id)
}
function remove(r: Row) {
  if (live.value) {
    if (!confirm('刪掉這個劇情節點？這一局就不會再提示它。')) return
    const why = game.instant({ type: 'edit_seed', params: { id: r.id, remove: true } })
    if (why) {
      error.value = { id: r.id, text: why }
      return
    }
  } else if (r.state === 'added') world.resetStartEntry(at.value, r.id)
  else world.saveStartEntry(at.value, r.id, null)
  forget(r.id)
}
function restore(r: Row) {
  world.resetStartEntry(at.value, r.id)
  forget(r.id)
}
const add = () => (drafts.value[''] = { day: live.value ? today.value + 1 : 1, text: '' })
const today = computed(() => Math.floor((game.view?.state.time ?? 0) / 1440) + 1)
const off = computed(() => live.value && game.storyPrefs?.level === 'off')

const secrets = computed(() => world.merged.lore.filter((e) => e.audience === 'narrator'))
</script>

<template>
  <section class="grid plot">
    <h3>劇情節點</h3>
    <p class="muted small">到了那一天，提示寫正文的 AI 可以帶進這件事，只提示一次；不保證一定寫，也不擋 AI 提早寫到。</p>
    <label class="lab">哪一個開局
      <select v-model="where" data-testid="plot-where">
        <option v-if="game.session" :value="NOW">正在玩的這一局（第 {{ today }} 天）</option>
        <option value="">新遊戲：不選劇本</option>
        <option v-for="o in scenarios" :key="o.id" :value="o.id">新遊戲：{{ o.label }}</option>
      </select>
    </label>
    <p v-if="off" class="warn-text small">這一局的故事推力設成「關」，節點不會提示。</p>
    <p v-if="!rows.length" class="muted small">沒有劇情節點。</p>
    <div v-for="r in rows" :key="r.id" class="item" :class="{ off: locked(r) }" data-testid="plot-row">
      <div class="row">
        第<input type="number" min="1" class="num" aria-label="第幾天" :disabled="locked(r)" :value="value(r).day" @input="type(r, { day: dayOf($event) })" />天
        <span v-if="STATE[r.state]" class="chip small">{{ STATE[r.state] }}</span>
        <span class="grow" />
        <button v-if="r.state === 'changed' || r.state === 'removed'" class="ghost small" @click="restore(r)"><GameIcon name="undo" :size="14" />還原</button>
        <button v-if="!locked(r)" class="ghost small danger" title="刪除這個節點" @click="remove(r)"><GameIcon name="trash" :size="14" /></button>
      </div>
      <textarea rows="2" aria-label="會發生什麼" :maxlength="DIRECTION_MAX" :disabled="locked(r)" :value="value(r).text" @input="type(r, { text: textOf($event) })" />
      <div v-if="drafts[r.id]" class="row"><span v-if="error?.id === r.id" class="warn-text small">{{ error.text }}</span><span class="grow" /><button class="ghost small" @click="forget(r.id)">取消</button><button class="primary small" @click="save(r.id)">儲存</button></div>
    </div>
    <div v-if="drafts['']" class="item" data-testid="plot-draft">
      <div class="row">第<input type="number" min="1" class="num" aria-label="第幾天" :value="drafts[''].day" @input="drafts[''].day = dayOf($event)" />天</div>
      <textarea v-model="drafts[''].text" rows="2" aria-label="會發生什麼" :maxlength="DIRECTION_MAX" placeholder="例：房東打電話來，說要漲房租。" />
      <div class="row"><span v-if="error?.id === ''" class="warn-text small" data-testid="plot-error">{{ error.text }}</span><span class="grow" /><button class="ghost small" @click="forget('')">取消</button><button class="primary small" @click="save('')">儲存</button></div>
    </div>
    <div v-else class="row"><button data-testid="plot-new" @click="add"><GameIcon name="plus" :size="14" />新增劇情節點</button></div>

    <h3>主角不知道的秘密</h3>
    <p class="muted small">世界書裡標了「只給敘事」的條目：提到關鍵字時才送給寫正文的 AI。點了可以改內容、關鍵字。</p>
    <p v-if="!secrets.length" class="muted small">現在勾選的世界包沒有這種條目。</p>
    <button v-for="e in secrets" :key="e.id" class="item secret" data-testid="plot-secret" @click="emit('lore', e)">
      <strong>{{ e.name }}</strong><span class="muted small">{{ e.enabled ? '' : '（沒啟用）' }}{{ e.constant ? '每一輪都送' : `關鍵字：${e.keys.join('、')}` }}</span>
    </button>
  </section>
</template>

<style scoped>
.grid { gap: 10px; }
h3 { margin: 6px 0 0; }
p { margin: 0; }
.item { display: grid; gap: 6px; padding: 8px 10px; border: 1px solid var(--border); border-radius: var(--radius); background: #ffffff05; min-width: 0; }
.item > button { justify-self: start; }
.item.off { opacity: 0.6; }
.item textarea { width: 100%; resize: vertical; }
.secret { text-align: left; white-space: normal; overflow-wrap: anywhere; font-weight: normal; }
.num { width: 80px; }
</style>
