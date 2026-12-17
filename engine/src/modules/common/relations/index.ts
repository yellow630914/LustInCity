// relations：主角和人物的關係（12 章 §1；ADR 0031 §14）。
//
// - 每個人兩個數值（好感 affinity、信任 trust，−100–100 整數）＋一句態度（attitude，對方怎麼看主角、想要什麼、主角是否依賴對方）。
//   沒有紀錄的人視為 0 / 0（不預先建檔）；內容回到 0 / 0 且沒有態度時紀錄一起拿掉。
// - 籌碼（leverage）是衍生值，沒有指令能改（12 §1）：收集貢獻點 `leverage`，加總後夾在 0–100。
//   貢獻點 `leverage`（這個模組收集；ADR 0030）：參數 npcId；值 `{ value: number; why: string }`（例：economy 的欠款、之後 social 的秘密）。
//   value 不是有限數字的略過；why 是給人看的理由，空白的不列。
// - 一次變多少不設上限（照正文的程度，一般範圍寫在參數說明），程式只把值夾在值域；態度「60 字內」寫在參數說明與萃取提示，
//   程式只截到安全網 ATTITUDE_MAX（ADR 0019、0021）。
// - 關係是主角對人物的，所以人物 id 一律是人物實體（core.people）；主角本身拒絕。世界包還沒登場的角色也能有關係。
// - 貢獻 `personProfile`（core.people 收集）：人物檔案的一行「關係：……」，在場人物的檔案與不在場人物的記憶段共用。
// - 訂閱 `npc_removed`（撤銷新人物）：關係一起清掉。
// - 查詢：get（單一人物）、leverage（籌碼與理由）、all（全部紀錄的複本）。economy 的借錢門檻等其他模組用它們，不直接 import。

import type { GameModule, ModuleContext, StatusItem } from '../../../kernel'
import { clipText } from '../../../kernel'
import { ATTITUDE_MAX, RELATIONS_ID, attitudeOf, clampValue, numberOf, startProblems, startRelations, type Relation, type RelationsState } from './data'

export { ATTITUDE_MAX, RELATIONS_ID }
export type { Relation, RelationsState }

/** 貢獻點：籌碼的一份（這個模組收集）。值 { value: number; why: string } */
export const LEVERAGE_POINT = 'leverage'
/** 變化原因的長度安全網（字） */
const REASON_MAX = 100

export interface LeverageInfo {
  value: number
  why: string[]
}

const slice = (state: { modules: Record<string, unknown> }) => state.modules[RELATIONS_ID] as RelationsState
const stateOf = (ctx: ModuleContext): RelationsState => ctx.slice<RelationsState>(RELATIONS_ID) ?? {}
const nameOf = (ctx: ModuleContext, id: string) => ctx.query<string>('core.people.label', id) ?? ctx.state.npcs[id]?.name ?? ctx.world.characters[id]?.name ?? id
const signed = (n: number) => (n > 0 ? `+${n}` : `${n}`)
const text = (v: unknown, max: number) => (typeof v === 'string' ? clipText(v.replace(/\s+/g, ' ').trim(), max) : '')

/** 籌碼（衍生）：貢獻點加總，四捨五入後夾在 0–100；理由是每一份的 why */
export function leverageOf(ctx: ModuleContext, npcId: string): LeverageInfo {
  let sum = 0
  const why: string[] = []
  for (const c of ctx.gather<{ value?: unknown; why?: unknown }>(LEVERAGE_POINT, npcId)) {
    const v = c.value
    if (typeof v !== 'object' || v === null || typeof v.value !== 'number' || !Number.isFinite(v.value)) continue
    sum += v.value
    const w = typeof v.why === 'string' ? v.why.trim() : ''
    if (w) why.push(w)
  }
  return { value: Math.max(0, Math.min(100, Math.round(sum))) + 0, why }
}

/** 一個人的關係（沒有紀錄是 0 / 0），含籌碼 */
function view(ctx: ModuleContext, id: string) {
  const r = stateOf(ctx)[id]
  return { affinity: r?.affinity ?? 0, trust: r?.trust ?? 0, leverage: leverageOf(ctx, id).value, ...(r?.attitude ? { attitude: r.attitude } : {}) }
}

type Found = { ok: true; id: string } | { ok: false; reason: string }

/** 人物參照（id、名字或別名）→ 剛好一個人物；主角、找不到、同名好幾個都是拒絕 */
function findNpc(ctx: ModuleContext, ref: unknown): Found {
  if (typeof ref !== 'string' || !ref.trim()) return { ok: false, reason: '沒有這個人' }
  const found = ctx.entities.find('npc', ref)
  const exact = found.find((e) => e.id === ref)
  if (exact) return { ok: true, id: exact.id }
  if (ref.trim() === 'pc' || ctx.query<boolean>('core.people.isProtagonist', ref)) return { ok: false, reason: '不能和自己建立關係' }
  if (found.length === 0) return { ok: false, reason: '沒有這個人' }
  if (found.length > 1) return { ok: false, reason: `有好幾個〈${ref.trim()}〉，請用 id` }
  return { ok: true, id: found[0]!.id }
}

/** 好感、信任的變化量（沒給或看不懂的是 undefined；四捨五入） */
function deltasOf(p: Record<string, unknown>): { affinity?: number; trust?: number } {
  const a = numberOf(p.affinity)
  const t = numberOf(p.trust)
  return { ...(a !== undefined ? { affinity: Math.round(a) + 0 } : {}), ...(t !== undefined ? { trust: Math.round(t) + 0 } : {}) }
}

/** 紀錄是不是空的（回到 0 / 0 且沒有態度）：空的拿掉，沒有紀錄的人就是 0 / 0 */
function tidy(state: RelationsState, id: string) {
  const r = state[id]
  if (r && !r.affinity && !r.trust && !r.attitude) delete state[id]
}

const sortKey = (ctx: ModuleContext, id: string, r: Relation) => ({ seen: ctx.state.npcs[id]?.lastSeenTurn ?? -1, weight: Math.abs(r.affinity) + Math.abs(r.trust) })

export const relationsModule: GameModule<RelationsState> = {
  id: RELATIONS_ID,
  name: '人際關係',
  tier: 'common',
  chapter: '12 章',
  initState: (world) => startRelations(world),
  checkData: (world) => startProblems(world),
  events: {
    /** { npc, affinity, trust, reason? }：實際的變化量（resolve 先夾好值），撤銷時反向才精確 */
    relation_changed: {
      reduce(state, e) {
        const s = slice(state)
        const id = String(e.payload.npc)
        const r = (s[id] ??= { affinity: 0, trust: 0 })
        r.affinity = clampValue(r.affinity + (numberOf(e.payload.affinity) ?? 0))
        r.trust = clampValue(r.trust + (numberOf(e.payload.trust) ?? 0))
        tidy(s, id)
      },
      summary(e, ctx) {
        const a = numberOf(e.payload.affinity) ?? 0
        const t = numberOf(e.payload.trust) ?? 0
        const parts = [...(a ? [`好感 ${signed(a)}`] : []), ...(t ? [`信任 ${signed(t)}`] : [])]
        if (!parts.length) return null
        const reason = text(e.payload.reason, REASON_MAX)
        return `${nameOf(ctx, String(e.payload.npc))}：${parts.join('、')}${reason ? `（${reason}）` : ''}`
      },
      icon: 'heart',
      undo: (ctx, e) =>
        void ctx.emit('relation_changed', {
          npc: e.payload.npc,
          affinity: -(numberOf(e.payload.affinity) ?? 0) + 0,
          trust: -(numberOf(e.payload.trust) ?? 0) + 0,
        }),
      canUndo: (ctx, e) => !!stateOf(ctx)[String(e.payload.npc)],
    },
    /** { npc, attitude, previous? }：attitude 空白時拿掉態度（撤銷第一次設定） */
    attitude_set: {
      reduce(state, e) {
        const s = slice(state)
        const id = String(e.payload.npc)
        const attitude = attitudeOf(e.payload.attitude)
        if (!attitude && !s[id]) return
        const r = (s[id] ??= { affinity: 0, trust: 0 })
        if (attitude) r.attitude = attitude
        else delete r.attitude
        tidy(s, id)
      },
      summary(e, ctx) {
        const attitude = attitudeOf(e.payload.attitude)
        return attitude ? `${nameOf(ctx, String(e.payload.npc))}的態度：${attitude}` : null
      },
      icon: 'message',
      undo: (ctx, e) => void ctx.emit('attitude_set', { npc: e.payload.npc, attitude: typeof e.payload.previous === 'string' ? e.payload.previous : '', previous: e.payload.attitude }),
      canUndo: (ctx, e) => !!stateOf(ctx)[String(e.payload.npc)],
    },
    /** { npc, previous }：人物被移除（撤銷新人物）時關係一起清掉；流程性的事件，不顯示、不能撤銷 */
    relation_cleared(state, e) {
      delete slice(state)[String(e.payload.npc)]
    },
  },
  commands: [
    {
      type: 'adjust_relation',
      tier: 2,
      label: '關係變化',
      description: '正文中某個人物對主角的好感、信任明顯改變時記下',
      params: {
        npc: '人物 id 或名字',
        affinity: '好感的變化（正負；一般一次 ±10 以內，重大事件 ±20）',
        trust: '信任的變化（同上）',
        reason: '一句原因（可省略）',
      },
      validate(ctx, cmd) {
        const found = findNpc(ctx, cmd.params.npc)
        if (!found.ok) return { ok: false, severity: 'reject', reason: found.reason }
        const d = deltasOf(cmd.params)
        if (d.affinity === undefined && d.trust === undefined) return { ok: false, severity: 'reject', reason: '好感與信任都沒有有效的數字' }
        return { ok: true }
      },
      resolve(ctx, cmd) {
        const found = findNpc(ctx, cmd.params.npc)
        if (!found.ok) return
        const d = deltasOf(cmd.params)
        const cur = stateOf(ctx)[found.id]
        // 事件記實際的變化量（夾值後），撤銷時反向才精確
        const affinity = clampValue((cur?.affinity ?? 0) + (d.affinity ?? 0)) - (cur?.affinity ?? 0)
        const trust = clampValue((cur?.trust ?? 0) + (d.trust ?? 0)) - (cur?.trust ?? 0)
        if (!affinity && !trust) return
        const reason = text(cmd.params.reason, REASON_MAX)
        ctx.emit('relation_changed', { npc: found.id, affinity, trust, ...(reason ? { reason } : {}) })
      },
    },
    {
      type: 'set_attitude',
      tier: 2,
      label: '態度',
      description: '正文中某個人物對主角的看法、想要什麼有了新的變化時記下',
      params: {
        npc: '人物 id 或名字',
        attitude: '對方現在怎麼看主角、想要什麼、主角是否依賴對方（60 字內，一句話）',
      },
      validate(ctx, cmd) {
        const found = findNpc(ctx, cmd.params.npc)
        if (!found.ok) return { ok: false, severity: 'reject', reason: found.reason }
        if (!attitudeOf(cmd.params.attitude)) return { ok: false, severity: 'reject', reason: '沒有寫態度' }
        return { ok: true }
      },
      resolve(ctx, cmd) {
        const found = findNpc(ctx, cmd.params.npc)
        const attitude = attitudeOf(cmd.params.attitude)
        if (!found.ok || !attitude) return
        const previous = stateOf(ctx)[found.id]?.attitude
        if (previous === attitude) return
        ctx.emit('attitude_set', { npc: found.id, attitude, ...(previous ? { previous } : {}) })
      },
    },
  ],
  subscribe: [
    {
      id: 'relations.cleanup',
      events: ['npc_removed'],
      run(ctx, e) {
        const id = String(e.payload.npcId)
        const previous = stateOf(ctx)[id]
        if (previous) ctx.emit('relation_cleared', { npc: id, previous: structuredClone(previous) })
      },
    },
  ],
  extraction: [
    {
      id: 'relations',
      segment: 'people',
      text: '人物對主角的好感、信任明顯改變時用 adjust_relation（幅度照參數說明）；對方怎麼看主角有了新的變化時用 set_attitude，寫一句話。',
    },
  ],
  // 分頁（ADR 0035）：狀態欄群組與人物頁的「關係」都在「人際」
  tabs: [{ id: 'social', title: '人際', icon: 'users', order: 50 }],
  status: [
    {
      id: 'relations',
      title: '人際',
      icon: 'users',
      order: 40,
      tab: 'social',
      collapsed: true,
      render(ctx) {
        const rows = Object.entries(stateOf(ctx)).map(([id, r]) => ({ id, r, ...sortKey(ctx, id, r) }))
        if (!rows.length) return null
        // 最近在場的在前（lastSeenTurn 大的在前，沒有的在後），再依 |好感|＋|信任| 大到小；最後依 id（確定的順序）
        rows.sort((a, b) => b.seen - a.seen || b.weight - a.weight || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        return rows.map(({ id, r }): StatusItem => ({ label: nameOf(ctx, id), text: `好感 ${r.affinity}｜信任 ${r.trust}` }))
      },
    },
  ],
  panels: [
    {
      id: 'relations.person',
      title: '關係',
      icon: 'users',
      scope: 'person',
      tab: 'social',
      when: (_ctx, subject) => typeof subject === 'string' && subject !== 'pc',
      render(ctx, subject) {
        if (typeof subject !== 'string' || subject === 'pc') return null
        const v = view(ctx, subject)
        const lev = leverageOf(ctx, subject)
        return [
          {
            id: 'relation',
            title: '關係',
            rows: [
              { id: 'affinity', label: '好感', kind: 'meter', value: v.affinity, min: -100, max: 100 },
              { id: 'trust', label: '信任', kind: 'meter', value: v.trust, min: -100, max: 100 },
              { id: 'leverage', label: '籌碼', kind: 'meter', value: lev.value, min: 0, max: 100, ...(lev.why.length ? { sub: lev.why.join('；') } : {}) },
            ],
          },
          {
            id: 'attitude',
            title: '對方怎麼看你',
            rows: [v.attitude ? { id: 'attitude', text: v.attitude } : { id: 'attitude', text: '還不清楚', muted: true }],
          },
        ]
      },
    },
  ],
  contributes: {
    /** 人物檔案的一行（core.people 收集 personProfile）：有紀錄或籌碼 > 0 時才有 */
    personProfile(ctx, npcId) {
      const id = String(npcId)
      const r = stateOf(ctx)[id]
      const lev = leverageOf(ctx, id)
      if (!r && lev.value <= 0) return null
      const parts = [`好感 ${r?.affinity ?? 0}`, `信任 ${r?.trust ?? 0}`]
      if (lev.value > 0) parts.push(`籌碼 ${lev.value}${lev.why.length ? `（${lev.why.join('；')}）` : ''}`)
      const attitude = r?.attitude ? text(r.attitude, ATTITUDE_MAX) : ''
      return `關係：${parts.join('、')}${attitude ? `；對方怎麼看你：${attitude}` : ''}`
    },
  },
  queries: {
    /** (npc id) → { affinity, trust, leverage, attitude? }；沒有紀錄的人 0 / 0 */
    get: (ctx, id) => view(ctx, String(id)),
    /** (npc id) → { value, why: string[] }：籌碼（貢獻點衍生，0–100）與理由 */
    leverage: (ctx, id) => leverageOf(ctx, String(id)),
    /** → Record<人物 id, Relation>（複本） */
    all: (ctx) => structuredClone(stateOf(ctx)),
  },
}
