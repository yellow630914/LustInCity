<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import FormBlock from '@/components/device/blocks/FormBlock.vue'
import type { AppButton } from '@engine/kernel/device'
import type { PanelButtonView, PanelRowView, PanelSectionView } from '@engine/kernel/types'
import { useGame } from '@/stores/game'
import { useUi } from '@/stores/ui'
import { usePopup, useInDevice } from '@/composables/usePopup'
import { useDevice } from '@/stores/device'
import { useCrowd } from '@/stores/crowd'

// 通用的面板內容（ADR 0030）：畫引擎給的 PanelSectionView[]，不認得任何模組。
// 哪些列、哪些按鈕、能不能按都來自引擎；按鈕只是把指令排進下一輪（輸入框上方的小標籤）。
// 面板對話框與人物對話框共用。
// editing：改資料的按鈕（b.instant；ADR 0046）只在打開「編輯」時顯示，按了立刻執行
const props = defineProps<{ sections: PanelSectionView[]; editing?: boolean }>()
const game = useGame()
const ui = useUi()
const inDevice = useInDevice()
const device = useDevice()
const crowd = useCrowd()
/** 這一列是某個人：裝置裡開聯絡人頁，其他地方開人物對話框 */
const openPerson = (id: string) => (inDevice ? device.openContact(id) : ui.open('character', { id }))

/** 正在填值的按鈕（節 / 列 / 第幾個）與輸入的字 */
const asking = ref('')
const askText = ref('')
/** 灰掉的按鈕被按時顯示的那一行（列的鍵 → 文字） */
const refused = ref<Record<string, string>>({})

usePopup(() => !!asking.value, () => (asking.value = ''))

/** App 動作（b.app）：立刻執行；有 then 的接著請 AI 補。回傳不能做的理由 */
function act(rk: string, b: PanelButtonView, params: Record<string, unknown>): string | null {
  const why = game.instant({ type: b.command.type, params })
  const next = b.then
  // 上一次的還在寫：先停下，再要新的
  if (why === null && next) {
    asked.value = new Set([...asked.value, rk])
    void crowd.settle(feedKey(rk)).then(() => crowd.load(feedKey(rk), { crowd: next, params }))
  }
  return why
}
const feedKey = (rk: string) => `panel:${rk}`
/** 這一列正在請 AI 補、或沒補成的理由 */
const asked = ref(new Set<string>())
const extra = (rk: string) => (asked.value.has(rk) ? crowd.feed(feedKey(rk)) : null)

const shown = (b: PanelButtonView) => !b.instant || !!props.editing
const hasButtons = (r: PanelRowView) => !!r.buttons?.some(shown)
/** 文字至少留這麼寬（短的照字數，長的十個字）：放不下時是按鈕換行，不是文字被擠成一欄一個字 */
const roomFor = (text: string) => ({ minWidth: `min(100%, ${Math.min(text.length, 10)}em)` })
watch(
  () => props.editing,
  () => {
    asking.value = ''
    refused.value = {}
  },
)

// 不在編輯時，只有改資料按鈕、又沒東西可看的列不畫（沒填的欄位、和節標題重複的名稱）；整節都沒有可看的就不畫
function visibleRow(s: PanelSectionView, r: PanelRowView): boolean {
  if (props.editing || !r.buttons?.length || !r.buttons.every((b) => b.instant)) return true
  if (r.kind === 'meter' || r.tags?.length || r.sub) return true
  return !!r.text && r.text !== '—' && r.text !== s.title
}
const visible = computed(() =>
  props.sections.map((s) => ({ ...s, rows: s.rows.filter((r) => visibleRow(s, r)) })).filter((s) => s.rows.length || s.title || s.note),
)

const rowKey = (s: PanelSectionView, r: PanelRowView) => `${s.id}/${r.id}`
const btnKey = (s: PanelSectionView, r: PanelRowView, i: number) => `${rowKey(s, r)}/${i}`

function pct(r: PanelRowView): number {
  const min = r.min ?? 0
  const max = r.max ?? 100
  return max > min ? Math.max(0, Math.min(1, ((r.value ?? 0) - min) / (max - min))) : 0
}
/** 有負值的數值條：從中間往兩邊畫 */
const signed = (r: PanelRowView) => (r.min ?? 0) < 0
const fillStyle = (r: PanelRowView) => {
  if (!signed(r)) return { width: `${pct(r) * 100}%` }
  const min = r.min!
  const max = r.max ?? 100
  const zero = max > min ? (0 - min) / (max - min) : 0
  const at = pct(r)
  return { left: `${Math.min(zero, at) * 100}%`, width: `${Math.abs(at - zero) * 100}%` }
}
const numText = (r: PanelRowView) => `${r.value ?? 0}${r.max !== undefined && !signed(r) ? `/${r.max}` : ''}`

function cancelAsk(rk: string) {
  asking.value = ''
  refused.value = { ...refused.value, [rk]: '' }
}

function press(s: PanelSectionView, r: PanelRowView, b: PanelButtonView, i: number) {
  const rk = rowKey(s, r)
  if (b.disabled) {
    refused.value = { ...refused.value, [rk]: game.rejectionOf(b) }
    return
  }
  refused.value = { ...refused.value, [rk]: '' }
  if (b.fields) {
    asking.value = asking.value === btnKey(s, r, i) ? '' : btnKey(s, r, i)
    return
  }
  if (b.ask) {
    asking.value = asking.value === btnKey(s, r, i) ? '' : btnKey(s, r, i)
    askText.value = b.ask.value === undefined ? '' : String(b.ask.value)
    return
  }
  if (b.instant || b.app) {
    const why = act(rk, b, { ...b.command.params })
    refused.value = { ...refused.value, [rk]: why ?? '' }
    return
  }
  if (!game.stage(b)) ui.notify('這件事已經排進下一輪了')
}

/** 要填好幾格的按鈕（fields）：畫成一張表，沒填的欄位不送 */
const formBlock = (b: PanelButtonView) => ({ kind: 'form' as const, id: b.command.type, fields: b.fields!, submit: { label: '確定', run: 'app' as const, command: b.command.type, params: b.command.params, tone: 'primary' as const } })
function submitForm(rk: string, b: PanelButtonView, filled: AppButton, done: () => void) {
  const why = act(rk, b, { ...filled.params })
  refused.value = { ...refused.value, [rk]: why ?? '' }
  if (why !== null) return
  done()
  asking.value = ''
}

/** 點現成的答案＝填進去再按確定 */
function choose(s: PanelSectionView, r: PanelRowView, b: PanelButtonView, o: string) {
  askText.value = o
  confirmAsk(s, r, b)
}

function confirmAsk(s: PanelSectionView, r: PanelRowView, b: PanelButtonView) {
  // 改資料的照原樣交給引擎（文字可以清空；數字欄留空或看不懂，理由由引擎給）；排進下一輪的要有值
  const value = String(askText.value).trim()
  if (!b.instant && !(b.ask?.optional && !value)) {
    if (!value) return
    if (b.ask?.kind === 'number' && !Number.isFinite(Number(value))) {
      ui.notify('請輸入數字')
      return
    }
  }
  if (b.instant || b.app) {
    const sent = b.ask!.kind === 'number' && value ? Number(value) : value
    const why = act(rowKey(s, r), b, { ...b.command.params, [b.ask!.param]: sent })
    refused.value = { ...refused.value, [rowKey(s, r)]: why ?? '' }
    if (why !== null) return
  } else if (!game.stage(value || !b.ask?.optional ? b : { ...b, ask: undefined }, value)) ui.notify('這件事已經排進下一輪了')
  asking.value = ''
  askText.value = ''
}
</script>

<template>
  <div class="sections">
    <component
      :is="s.collapsed ? 'details' : 'section'"
      v-for="s in visible"
      :key="s.id"
      class="psec"
      data-testid="panel-section"
      :data-id="s.id"
    >
      <component :is="s.collapsed ? 'summary' : 'h4'" v-if="s.title || s.collapsed" class="phead">
        {{ s.title ?? '更多' }}<span v-if="s.note" class="muted small pnote">{{ s.note }}</span>
      </component>
      <p v-else-if="s.note" class="muted small pnote">{{ s.note }}</p>
      <div v-for="r in s.rows" :key="r.id" class="prow" :class="[r.emphasis, { muted: r.muted }]" data-testid="panel-row" :data-id="r.id">
        <div class="line">
          <button v-if="r.label && r.person && (inDevice || !r.text)" type="button" class="ghost plabel person small" data-testid="panel-person" @click="openPerson(r.person)">{{ r.label }}</button>
          <span v-else-if="r.label" class="plabel muted small">{{ r.label }}</span>
          <template v-if="r.kind === 'meter'">
            <span class="meter" :class="{ signed: signed(r) }"><span :style="fillStyle(r)" /></span>
            <span class="num small">{{ numText(r) }}</span>
          </template>
          <span v-else-if="r.kind === 'tags'" class="ptags"><span v-for="t in r.tags ?? []" :key="t" class="chip small">{{ t }}</span></span>
          <button v-else-if="r.text && r.person && !(inDevice && r.label)" type="button" class="ghost ptext person" data-testid="panel-person" @click="openPerson(r.person)">{{ r.text }}</button>
          <span v-else-if="r.text" class="ptext" :style="hasButtons(r) ? roomFor(r.text) : undefined">{{ r.text }}</span>
          <span v-if="r.kind !== 'tags' && r.tags?.length" class="ptags extra"><span v-for="t in r.tags" :key="t" class="chip small">{{ t }}</span></span>
          <span v-if="hasButtons(r)" class="pbtns">
            <template v-for="(b, i) in r.buttons" :key="i">
            <button
              v-if="shown(b)"
              class="small"
              :class="{ off: !!b.disabled }"
              :aria-disabled="b.disabled ? 'true' : undefined"
              :title="b.disabled ? `不能按：${b.disabled}` : b.hint"
              data-testid="panel-button"
              @click="press(s, r, b, i)"
            >{{ b.label }}</button>
            </template>
          </span>
        </div>
        <p v-if="r.sub" class="sub muted small">{{ r.sub }}</p>
        <p v-if="extra(rowKey(s, r))?.loading" class="sub muted small" data-testid="panel-more">再多找幾款…</p>
        <p v-else-if="extra(rowKey(s, r))?.reason" class="sub muted small" data-testid="panel-more-why">沒有多找到：{{ extra(rowKey(s, r))!.reason }}</p>
        <p v-if="refused[rowKey(s, r)]" class="refused small" data-testid="panel-refused">{{ refused[rowKey(s, r)] }}</p>
        <template v-for="(b, i) in r.buttons ?? []" :key="`ask${i}`">
          <div v-if="b.fields && shown(b) && asking === btnKey(s, r, i)" class="fields" data-testid="panel-form">
            <FormBlock :id="`panel:${btnKey(s, r, i)}`" :block="formBlock(b)" @submit="(filled, done) => submitForm(rowKey(s, r), b, filled, done)" />
            <button class="small ghost" type="button" @click="cancelAsk(rowKey(s, r))">取消</button>
          </div>
          <form v-if="b.ask && shown(b) && asking === btnKey(s, r, i)" class="ask" data-testid="panel-ask" @submit.prevent="confirmAsk(s, r, b)">
            <span v-if="b.ask.options?.length" class="opts">
              <button v-for="o in b.ask.options" :key="o" type="button" class="small" data-testid="panel-option" @click="choose(s, r, b, o)">{{ o }}</button>
            </span>
            <input v-model="askText" :type="b.ask.kind === 'number' ? 'number' : 'text'" :placeholder="b.ask.placeholder ?? b.ask.label" :aria-label="b.ask.label" autofocus />
            <button class="small primary" type="submit" :disabled="b.instant ? game.busy : !b.ask.optional && !String(askText).trim()">確定</button>
            <button class="small ghost" type="button" @click="cancelAsk(rowKey(s, r))">取消</button>
          </form>
        </template>
      </div>
    </component>
  </div>
</template>

<style scoped>
.sections { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; }
.psec { border: 1px solid var(--border); border-radius: 10px; padding: 8px 12px; background: var(--panel); }
.phead { margin: 0 0 6px; color: var(--title); font-size: var(--fs-sm); font-weight: 700; cursor: default; }
summary.phead { cursor: pointer; }
.pnote { margin-left: 8px; font-weight: 400; }
p.pnote { margin: 0 0 6px; }
.prow { padding: 4px 0; }
.prow + .prow { border-top: 1px solid #ffffff0a; }
.line { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }
.plabel { min-width: 3em; }
.ptext { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.plabel.person, .ptext.person { border: none; padding: 0; justify-content: flex-start; text-align: left; white-space: normal; text-decoration: underline dotted; text-underline-offset: 3px; }
.ptags.extra { flex: none; }
.ptags { display: flex; flex-wrap: wrap; gap: 4px; flex: 1; }
.meter { position: relative; flex: 1; min-width: 80px; height: 8px; border-radius: 4px; background: #ffffff14; overflow: hidden; }
.meter > span { position: absolute; top: 0; bottom: 0; left: 0; background: linear-gradient(90deg, var(--accent-2), var(--accent)); }
.meter.signed::after { content: ''; position: absolute; top: 0; bottom: 0; left: 50%; width: 1px; background: #ffffff55; }
.num { font-variant-numeric: tabular-nums; min-width: 3em; text-align: right; }
.sub { margin: 2px 0 0; overflow-wrap: anywhere; }
.muted { color: var(--muted); }
.prow.muted .ptext { opacity: 0.6; }
.warn .ptext, .warn .num, .warn .plabel { color: var(--warn); }
.good .ptext, .good .num, .good .plabel { color: var(--good); }
.pbtns { display: flex; gap: 4px; flex-wrap: wrap; margin-left: auto; }
button.off { opacity: 0.45; cursor: not-allowed; }
.refused { margin: 4px 0 0; color: var(--warn); }
.fields { display: grid; justify-items: start; gap: 6px; margin-top: 6px; padding: 8px; border: 1px solid var(--border); border-radius: var(--radius); }
.fields > .form { justify-self: stretch; }
.ask { display: flex; gap: 6px; margin-top: 6px; flex-wrap: wrap; }
.opts { display: flex; gap: 6px; flex-wrap: wrap; flex-basis: 100%; }
.ask input { flex: 1; min-width: 0; }
@media (max-width: 720px) { .ask input { flex-basis: 100%; } }
</style>
