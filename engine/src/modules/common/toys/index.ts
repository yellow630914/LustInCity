// toys（題材模組）：情趣用品（05 章 §3.4）。
//
// - 東西本身是物品：inventory 的 create_item（kind「情趣用品」）給組件 toy { use, power? }；穿戴的另有 wearable（衣櫃照平常穿脫），
//   大件另有 bulky（搬不走，人在那裡才用得到）。沒有另外的「設施」。
// - 這裡只記開關（關、弱、強）與遙控器在誰手上，寫給正文。只影響描寫：不動精力、壓力與親密場景的數值，也不擋任何事。
// - 開著的一定用得到：拿下來、離開、東西沒了就自動關掉；沒戴著的被打開（萃取寫的、撤銷「關」）也馬上關回去。
// - 東西沒了，或那個人不在了（撤銷新人物、玩家移除）：遙控器回到主角手上。
// 不 import 其他模組：只用查詢（inventory.*、wardrobe.isWorn、core.people.*）。貢獻 itemStatus（物品後面的「開著：弱」）。

import type { EventDef, GameModule, GameState } from '../../../kernel'
import { toyCommands } from './commands'
import { LEVELS, personName, stateOf, statusText, TOYS_ID, toyOf, whyNotReady, type ToysState } from './logic'
import { toyExtraction, toyPanel, toyPrompt } from './present'

export { TOYS_ID } from './logic'
export type { ToysState } from './logic'

const slice = (state: Pick<GameState, 'modules'>) => (state.modules[TOYS_ID] ??= { on: {}, remote: {} }) as ToysState

const events: Record<string, EventDef> = {
  /** { id, name, level, previous, auto?, why? }：auto 是自動關掉，不列出來；剛打開就關回去的寫 why，才看得懂為什麼沒開 */
  toy_set: {
    reduce(state, e) {
      const st = slice(state)
      const level = Number(e.payload.level)
      if (level) st.on[String(e.payload.id)] = level
      else delete st.on[String(e.payload.id)]
    },
    summary: (e) => (e.payload.auto && !e.payload.why ? null : `${String(e.payload.name)}：${LEVELS[Number(e.payload.level)]}${e.payload.why ? `（${String(e.payload.why)}）` : ''}`),
    icon: 'heart',
    undo: (ctx, e) => void ctx.emit('toy_set', { ...e.payload, level: e.payload.previous, previous: e.payload.level }),
    // 撤銷「關」等於再打開：現在戴著、在身邊才行
    canUndo(ctx, e) {
      const t = e.payload.auto ? null : toyOf(ctx, e.payload.id)
      const why = t && Number(e.payload.previous) ? whyNotReady(t) : ''
      return why ? `${t!.name}${why}` : !!t
    },
  },
  /** { id, name, to, previous }：to 空的＝在主角手上 */
  toy_remote_set: {
    reduce(state, e) {
      const st = slice(state)
      if (e.payload.to) st.remote[String(e.payload.id)] = String(e.payload.to)
      else delete st.remote[String(e.payload.id)]
    },
    summary: (e, ctx) => (e.payload.auto ? null : e.payload.to ? `${String(e.payload.name)}的遙控器在${personName(ctx, String(e.payload.to))}手上` : `拿回${String(e.payload.name)}的遙控器`),
    icon: 'heart',
    undo: (ctx, e) => void ctx.emit('toy_remote_set', { ...e.payload, to: e.payload.previous, previous: e.payload.to }),
    canUndo: (ctx, e) => !e.payload.auto && !!toyOf(ctx, e.payload.id),
  },
}

export const toysModule: GameModule<ToysState> = {
  id: TOYS_ID,
  extractionGroup: 'look',
  name: '情趣用品',
  tier: 'common',
  chapter: '05 章 §3.4',
  dependencies: ['core.people', 'inventory'],
  initState: () => ({ on: {}, remote: {} }),
  events,
  commands: toyCommands,
  subscribe: [
    {
      id: 'toys.off',
      events: ['toy_set', 'outfit_changed', 'moved', 'item_moved', 'item_removed', 'item_given', 'item_used', 'npc_removed', 'npc_dismissed'],
      run(ctx, e) {
        const st = stateOf(ctx)
        for (const id of Object.keys(st.on)) {
          const t = toyOf(ctx, id)
          if (t?.ready) continue
          const why = t && e.type === 'toy_set' && e.payload.id === id ? whyNotReady(t) : ''
          ctx.emit('toy_set', { id, name: t?.name ?? '', level: 0, previous: st.on[id], auto: true, ...(why ? { why } : {}) })
        }
        for (const [id, who] of Object.entries(st.remote))
          if (!toyOf(ctx, id) || ctx.query<boolean>('core.people.active', who) === false) ctx.emit('toy_remote_set', { id, name: '', to: '', previous: who, auto: true })
      },
    },
  ],
  contributes: {
    itemStatus: (ctx, id) => {
      const st = stateOf(ctx)
      const text = statusText(ctx, { level: st.on[String(id)] ?? 0, ...(st.remote[String(id)] ? { remote: st.remote[String(id)] } : {}) })
      return text ? { text } : null
    },
  },
  prompt: toyPrompt,
  extraction: toyExtraction,
  tabs: [{ id: 'items', title: '物品', icon: 'backpack', order: 35 }],
  panels: [toyPanel],
}
