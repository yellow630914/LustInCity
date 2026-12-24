// 給 AI 與玩家看的內容。沒有情趣用品時全部是空的。

import { clipText } from '../../../kernel'
import type { ExtractionHint, ModuleContext, PanelButtonDef, PanelDef, PanelRow, PromptFragment } from '../../../kernel'
import { LEVELS, personName, statusText, toysOf, USE_NAMES, type ToyUse, type ToyView } from './logic'

const near = (ctx: ModuleContext) => toysOf(ctx).filter((t) => t.near)
const bare = (s: string) => clipText(s.trim().replace(/。$/, ''), 40)
const described = (t: ToyView) => `${t.name}${t.description ? `——${bare(t.description)}` : ''}`

/** 玩家這一輪說到它：名稱裡連續三個字，或最後兩個字（「拿按摩棒來用」對得到「星空按摩棒」） */
function mentioned(ctx: ModuleContext, t: ToyView): boolean {
  const chars = [...t.name.replace(/（.*$/, '')]
  const words = [...chars.slice(2).map((_, i) => chars.slice(i, i + 3).join('')), chars.slice(-2).join('')]
  return ctx.query<boolean>('core.turn.mentions', words) === true
}

/** 意圖解析與萃取：帶 id 的清單 */
function idLine(ctx: ModuleContext): string | null {
  const list = near(ctx)
  if (!list.length) return null
  return `身邊的情趣用品：${list.map((t) => `[${t.id}] ${t.name}（${[USE_NAMES[t.use], t.worn ? '戴著' : '', t.power ? statusText(ctx, t) || '有開關，關著' : '沒有開關'].filter(Boolean).join('，')}）`).join('、')}`
}

export const toyPrompt: PromptFragment[] = [
  {
    id: 'toys.now',
    title: '情趣用品',
    tasks: ['narration'],
    placement: 'state',
    order: 37,
    render(ctx) {
      const list = near(ctx)
      const lines: string[] = []
      for (const t of list.filter((x) => x.level || (x.remote && x.ready))) {
        lines.push(`${t.worn ? '戴在身上的' : ''}${t.name}：${statusText(ctx, t)}${t.level ? '' : '，現在關著'}`)
      }
      if (lines.length) lines.push('開著的寫出主角身體的感覺；旁人不知道，除非主角露出破綻。遙控器在誰手上，由那個人照自己的性格決定什麼時候開、開多強。')
      // 戴在身上的由衣櫃寫描述；手持與大件在開著、或玩家說到時附上
      const using = list.filter((t) => !t.worn && t.description && (t.level || mentioned(ctx, t)))
      if (using.length) lines.push(`用到的樣子：${using.map(described).join('；')}`)
      const fixed = list.filter((t) => t.use === 'fixed' && !using.includes(t) && !t.level)
      if (fixed.length) lines.push(`這裡放著（沒有用到就不用寫）：${fixed.map(described).join('；')}`)
      return lines.length ? lines.join('\n') : null
    },
  },
  {
    id: 'toys.intent',
    title: '情趣用品',
    tasks: ['intent'],
    placement: 'state',
    order: 37,
    render(ctx) {
      const line = idLine(ctx)
      return line && `${line}\n玩家要戴上、拿下 → equip、unequip；打開、關掉、調強弱 → toy_power { item, level: 關／弱／強（沒說多強就不寫 level） }；把遙控器交給別人、要回來 → toy_remote { item, to（要回來時省略） }；自己用 → use_toy { item }。親密場景裡用到時不用另外送 use_toy。`
    },
  },
  {
    id: 'toys.extraction',
    group: 'look',
    title: '情趣用品',
    tasks: ['extraction'],
    placement: 'state',
    order: 37,
    render(ctx) {
      const line = idLine(ctx)
      return line && `${line}\n正文寫到開了、關了、調了強弱（不管是誰按的）→ toy_power { item, level: 關／弱／強 }；遙控器換了人拿 → toy_remote { item, to（回到主角手上時省略） }。遙控器只有主角自己交出去、或答應借出才記；被搶走、偷拿、主角還在要回來的不記。`
    },
  },
]

const TOY_ITEM = '情趣用品（跳蛋、肛塞、按摩棒、情趣椅……）用 create_item，kind 寫「情趣用品」、use 寫用法'

export const toyExtraction: ExtractionHint[] = [
  {
    id: 'toys',
    group: 'deals',
    segment: 'events',
    text: `${TOY_ITEM}；戴在身上的另外寫 wear。身上還沒戴的，主角答應了才記戴上。`,
    grouped: `${TOY_ITEM}。`,
  },
  { id: 'toys.worn', segment: 'events', group: 'look', text: '', grouped: '情趣用品戴在身上的用 wear；身上還沒戴的，主角答應了才記戴上。' },
]

const HINTS: Record<ToyUse, string> = { worn: '戴在身上', held: '拿在手上用', fixed: '大件，放在這裡，搬不走' }

function row(ctx: ModuleContext, t: ToyView): PanelRow {
  const buttons: PanelButtonDef[] = []
  if (t.use === 'worn' && ctx.has('wardrobe')) buttons.push(t.worn ? { label: '拿下', command: 'unequip', params: { item: t.id } } : { label: '戴上', command: 'equip', params: { item: t.id } })
  if (t.use !== 'worn' || t.worn) buttons.push({ label: '使用', command: 'use_toy', params: { item: t.id } })
  if (t.power && (t.ready || t.level)) {
    LEVELS.forEach((l, i) => i !== t.level && buttons.push({ label: l, command: 'toy_power', params: { item: t.id, level: l } }))
    if (t.remote) buttons.push({ label: '拿回遙控器', command: 'toy_remote', params: { item: t.id } })
    else {
      const here = (ctx.state.scene?.participants ?? []).map((id) => personName(ctx, id))
      buttons.push({ label: '交出遙控器', command: 'toy_remote', params: { item: t.id }, ask: { param: 'to', label: '交給誰', placeholder: '名字', ...(here.length ? { options: here } : {}) } })
    }
  }
  const tags = [...(t.worn ? ['戴著'] : []), ...statusText(ctx, t).split('，').filter(Boolean)]
  return { id: t.id, name: t.name, label: t.name, ...(tags.length ? { tags } : {}), ...(t.description ? { sub: t.description } : {}), buttons }
}

export const toyPanel: PanelDef = {
  id: 'toys.items',
  title: '情趣用品',
  icon: 'heart',
  toolbar: true,
  order: 41,
  tab: 'items',
  when: (ctx) => near(ctx).length > 0,
  render(ctx) {
    const list = near(ctx)
    return (['worn', 'held', 'fixed'] as const).flatMap((use) => {
      const rows = list.filter((t) => t.use === use).map((t) => row(ctx, t))
      return rows.length ? [{ id: use, title: USE_NAMES[use], note: HINTS[use], rows }] : []
    })
  },
}
