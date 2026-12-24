// encounters：移動中的偶遇（04 章 §6.3、§7；工單 M4-encounters；ADR 0039 §6、0038 §5–6）。
// 題材模組，不寫世界觀名詞：表、條目、文字、交通方式、時段全在 world.modules.encounters（世界包）；沒有資料時不擲。
//
// - 訂閱 core.space 的 moved，只處理有 legs 的（判定的移動：介面與意圖解析的 move）。萃取的到達（arrive）與撤銷的反向移動
//   沒有 legs，不擲（INV-58）；重播與讀檔只套用日誌裡的 encounter_happened，不再執行訂閱。
// - 依路段順序、表的順序：符合 on 的表，候選條目（時段、once、冷卻、npc 存在）不是空的，擲 chance；中了依權重抽一則。
//   一次移動最多一則（INV-58）。結果（條目、文字、人物）寫進事件。
// - vignette：一兩句事實（out.facts）。scene：進入場景模式「偶遇」（enter: 'engine'，100–300 字，下一輪結束），鉤子進判定摘要；
//   被擋時（例：玩家自己進的場景）當成小插曲。
// - 不做：效果（曝光、傳聞、關係；之後的模組訂閱 encounter_happened）、路途中停在中途。
//
// 事件：encounter_happened { table, entry, text, npc?, form, at, leg }（引擎判定，不能撤銷）；form 是實際發生的形式（短場景被擋下時是 vignette）。
// 查詢：encounters.seen(表 id, 條目 id) → { count, last } | null；encounters.tables() → 解析後的表（複本）。

import { dayPartOf, type GameModule, type ModuleContext } from '../../../kernel'
import { encounterDataProblems, tablesOf, textsOf } from './data'
import { ENCOUNTER_LENGTH, ENCOUNTER_SCENE, ENCOUNTERS_ID } from './types'
import type { EncounterEntry, EncounterHappened, EncounterState, EncounterTable } from './types'

export { ENCOUNTER_LENGTH, ENCOUNTER_SCENE, ENCOUNTERS_ID } from './types'
export type { EncounterData, EncounterEntry, EncounterHappened, EncounterState, EncounterTable } from './types'

interface Leg {
  from: string
  to: string
  minutes?: number
  via?: string
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const keyOf = (table: string, entry: string) => `${table}:${entry}`
const stateOf = (ctx: ModuleContext) => ctx.slice<EncounterState>(ENCOUNTERS_ID)!

function legsOf(payload: Record<string, unknown>): Leg[] {
  if (!Array.isArray(payload.legs)) return []
  return payload.legs.filter(isObj).filter((l) => typeof l.from === 'string' && typeof l.to === 'string') as unknown as Leg[]
}

/** 這一段符不符合表的條件（都要符合；省略的不限） */
function matches(ctx: ModuleContext, table: EncounterTable, leg: Leg): boolean {
  const on = table.on
  if (!on) return true
  if (on.via && !(leg.via && on.via.includes(leg.via))) return false
  const inside = (id: string, areas: string[]) => areas.some((a) => ctx.query<boolean>('core.space.within', id, a) === true)
  if (on.from && !inside(leg.from, on.from)) return false
  if (on.to && !inside(leg.to, on.to)) return false
  return true
}

function candidates(ctx: ModuleContext, table: EncounterTable): EncounterEntry[] {
  const now = ctx.state.time
  const part = dayPartOf(ctx.world.dayParts, now).id
  const seen = stateOf(ctx).seen
  return table.entries.filter((e) => {
    if (e.parts && !e.parts.includes(part)) return false
    const s = seen[keyOf(table.id, e.id)]
    if (s && e.once) return false
    if (s && e.cooldown !== undefined && now - s.last < e.cooldown) return false
    // 世界包沒有這個人、或玩家移除了他：不抽這一條（ADR 0046 §4、§6）
    if (e.npc && !ctx.query<boolean>('core.people.active', e.npc)) return false
    return true
  })
}

export const encountersModule: GameModule<EncounterState> = {
  id: ENCOUNTERS_ID,
  name: '偶遇',
  tier: 'common',
  chapter: '04 章',
  dependencies: ['core.space', 'core.people', 'core.time'],
  initState: () => ({ seen: {} }),
  checkData: encounterDataProblems,
  events: {
    /** { table, entry, text, npc?, form, at, leg }：偶遇發生（引擎判定，結果在 payload；不能撤銷） */
    encounter_happened: {
      reduce(state, e) {
        const st = state.modules[ENCOUNTERS_ID] as EncounterState
        const k = keyOf(String(e.payload.table), String(e.payload.entry))
        const prev = st.seen[k]
        st.seen[k] = { count: (prev?.count ?? 0) + 1, last: e.at }
      },
      summary: (e) => String(e.payload.text ?? '') || null,
      icon: 'sparkles',
    },
  },
  subscribe: [
    {
      id: 'encounters.moved',
      events: ['moved'],
      run(ctx, e, out) {
        const legs = legsOf(e.payload)
        if (!legs.length) return
        // 自己走不動的時候（被帶去留置）路上不會遇到事
        if (ctx.query<{ blocks?: string[] }[]>('body.statuses')?.some((t) => t.blocks?.includes('move'))) return
        const tables = tablesOf(ctx.world)
        for (const [i, leg] of legs.entries()) {
          for (const table of tables) {
            if (!matches(ctx, table, leg)) continue
            const pool = candidates(ctx, table)
            if (!pool.length) continue
            if (!ctx.rng.chance(table.chance)) continue
            const entry = ctx.rng.weighted(pool.map((value) => ({ value, weight: value.weight ?? 1 })))
            if (!entry) continue
            const raw = ctx.rng.pick(textsOf(entry)) ?? ''
            const name = entry.npc ? ctx.query<string>('core.people.label', entry.npc) ?? entry.npc : ''
            const text = raw.split('{npc}').join(name)
            const scene = entry.form === 'scene' && ctx.scene.blocked(ENCOUNTER_SCENE) === null
            // 實際發生的形式：短場景被擋下（例：玩家已在別的場景）時是小插曲（事件給之後的訂閱者看，不能謊報）
            // 先進場景再發事件（SceneControl.enter 的慣例）
            if (scene) ctx.scene.enter(ENCOUNTER_SCENE, { participants: entry.npc ? [entry.npc] : [] })
            const payload: EncounterHappened = {
              table: table.id,
              entry: entry.id,
              text,
              ...(entry.npc ? { npc: entry.npc } : {}),
              form: scene ? 'scene' : 'vignette',
              at: leg.to,
              leg: i,
            }
            ctx.emit('encounter_happened', { ...payload })
            out.facts.push(text)
            if (scene && entry.hook) out.hooks.push({ ai: entry.hook.split('{npc}').join(name), player: text })
            return
          }
        }
      },
    },
  ],
  scenes: [
    {
      id: ENCOUNTER_SCENE,
      label: '偶遇',
      enter: 'engine',
      length: { ...ENCOUNTER_LENGTH },
      prompt: [
        {
          id: 'encounters.scene_rule',
          title: '偶遇中',
          placement: 'state',
          tasks: ['narration'],
          render: () => '偶遇的短場景：只寫這一段相遇，停在可以接話或錯身而過的地方，不替主角決定接下來怎麼做。',
        },
      ],
      turn: (ctx) => ctx.scene.exit('偶遇結束'),
    },
  ],
  queries: {
    seen(ctx, table, entry) {
      const s = stateOf(ctx).seen[keyOf(String(table), String(entry))]
      return s ? { ...s } : null
    },
    tables: (ctx) => structuredClone(tablesOf(ctx.world)),
  },
}
