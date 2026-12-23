// M10 邊界測試共用的舞台與不變式檢查（M10-boundary*.test.ts、scripts/longrun.ts 用）。
// 魔都迷途的世界包、全部題材模組、假 AI；隨機一律用自己的小亂數（mulberry32），不碰引擎的擲骰。

import { MINUTES_PER_DAY } from '../src/kernel'
import type { GameModule } from '../src/kernel/types'
import type { FakeReply } from '../src/ai/fake'
import type { Command, CommandSource } from '../src/core/types'
import { resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { runTurn, type TurnOptions } from '../src/pipeline/turn'
import { applyStart } from '../src/world/start'
import type { World } from '../src/world/types'
import { lustincity } from '../src/worlds/lustincity'
import { testSession } from './helpers'

export const any = (x: unknown) => x as any
export const DAY = MINUTES_PER_DAY
export const MAX = Number.MAX_SAFE_INTEGER
export const XQ = 'org_xingqiao'
export const STUDIO = 'fsic_15f_studio'
export const HOME = 'old_compound'
export const SCENARIOS = ['poor_student', 'fresh_graduate', 'laid_off', 'newcomer', 'in_debt'] as const
export const DOUYIN = { id: 'dy', platform: 'douyin', name: '小夏', fans: 5000 }

export type Cmd = { type: string; params?: Record<string, unknown> }

/** 小亂數：同一個種子每次都一樣，和引擎的擲骰無關 */
export function dice(seed: number) {
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1))
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]!
  return { next, int, pick, chance: (p: number) => next() < p }
}

export interface FullOpt {
  /** 開局劇本；省略＝一般開局 */
  scenario?: string
  picks?: { id: string; picks?: string[] }[]
  /** 銀行卡的餘額（其他帳戶歸零） */
  bank?: number
  time?: number
  at?: string
  /** 平台帳號 */
  accounts?: object[]
  /** 途中的意外、偶遇照資料擲（預設都不擲） */
  risks?: boolean
  patch?: (w: any) => void
  seed?: number
  without?: string[]
  replies?: Record<string, FakeReply>
}

const SUMMARY = '{"parts":[],"facts":[],"courses":[],"direction":"","text":"摘要。","keyFacts":[]}'

export function full(o: FullOpt = {}) {
  const world = (w: World): World => {
    const x = structuredClone(any(w))
    const chosen = o.picks ?? (o.scenario ? [{ id: o.scenario }] : [])
    if (chosen.length) x.start = applyStart(x, chosen)
    const start = x.start.modules
    if (o.bank !== undefined) for (const a of start.economy.accounts) a.balance = a.id === 'bank' ? o.bank : 0
    if (o.time !== undefined) x.start.time = o.time
    if (o.at) x.start.locationId = o.at
    if (o.accounts) start.platform = { ...start.platform, accounts: o.accounts }
    if (!o.risks) {
      for (const e of x.modules.organization.events) e.chance = 0
      for (const e of x.modules.courses.interruptions) e.chance = 0
      for (const l of Object.values<any>(x.modules.organization.raid.levels)) l.chance = 0
      for (const t of x.modules.encounters.tables) t.chance = 0
      x.modules.livestream.events = []
      x.modules.phone.proactive = { ...x.modules.phone.proactive, perDay: 0 }
    }
    o.patch?.(x)
    return x
  }
  /** raw 有寫就整份照送（對抗性回應）；沒有就送 commands */
  const next: { intent: unknown[]; extraction: unknown[]; rawIntent?: string; rawExtraction?: string; body: string } = { intent: [], extraction: [], body: '補光燈亮了一整晚，街上慢慢安靜下來。' }
  const { session: s, fake } = testSession(
    {
      intent: () => {
        const raw = next.rawIntent
        delete next.rawIntent
        return raw ?? JSON.stringify({ commands: next.intent.splice(0) })
      },
      narration: () => next.body,
      extraction: () => {
        const raw = next.rawExtraction
        delete next.rawExtraction
        return raw ?? JSON.stringify({ narrativeLine: '過了一會兒', facts: [], commands: next.extraction.splice(0) })
      },
      summarization: SUMMARY,
      crowd: '{"n":1,"who":"路人甲","text":"來了"}',
      ...o.replies,
    },
    (lustincity.modules as GameModule[]).filter((m) => !o.without?.includes(m.id)),
    { world, ...(o.seed !== undefined ? { seed: o.seed } : {}) },
  )
  const opening = accountsOf(s)
  /** 玩家打字；意圖與萃取各送這些 */
  const say = (intent: unknown[] = [], extraction: unknown[] = [], opts: TurnOptions = {}) => {
    next.intent = [...intent]
    next.extraction = [...extraction]
    return runTurn(s, '照自己的步調做事', opts)
  }
  const raw = (extraction?: string, intent?: string) => {
    next.intent = []
    next.extraction = []
    if (extraction !== undefined) next.rawExtraction = extraction
    if (intent !== undefined) next.rawIntent = intent
    return runTurn(s, '照自己的步調做事')
  }
  /** 按鈕；quiet：不叫 AI */
  const ui = (type: string, params: Record<string, unknown> = {}, opts: TurnOptions = {}) => runTurn(s, '', { commands: [{ type, params: any(params) }], intent: false, quiet: true, ...opts })
  return { s, fake, next, opening, say, raw, ui }
}

export const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
export const evs = (s: Session, type: string) => s.state.events.filter((e) => e.type === type).map((e) => any(e.payload))
export const cmd = (type: string, params: Record<string, unknown> = {}): Cmd => ({ type, params })

let n = 0
/** 只跑判定（系統或萃取來源），不寫正文 */
export function send(s: Session, type: string, params: object = {}, source: CommandSource = 'system') {
  return resolveCommands(s, [{ id: `b${n++}`, type, params: any(params), source, tier: 2 } as Command], { ambient: false })
}

/** 系統送邀約、介面簽下 */
export async function hire(s: Session, position: 'assistant' | 'streamer' = 'assistant') {
  const o = q(s, 'organization.get', XQ)
  const p = o.positions.find((y: any) => y.id === position)
  send(s, 'offer_contract', { template: p.contract, party: XQ, partyName: o.name, position, positionTitle: p.title, terms: q(s, 'organization.terms', XQ) })
  await runTurn(s, '', { commands: [{ type: 'sign_contract', params: { offer: q(s, 'contract.offers').find((y: any) => y.party === XQ).id } }] })
  if (q(s, 'organization.memberOf', XQ)?.position !== position) throw new Error('沒有簽成')
}

export type Balances = Record<string, number>
export const accountsOf = (s: Session): Balances => Object.fromEntries((any(s.state.modules.economy)?.accounts ?? []).map((a: any) => [a.id, a.balance]))

/** 總帳對不起來的帳戶：餘額≠開局＋每一筆收支的合計（用 BigInt 算，不受浮點影響） */
export function offBooks(s: Session, opening: Balances): string[] {
  const eco = any(s.state.modules.economy)
  const sums = new Map<string, bigint>()
  for (const t of eco.ledger) for (const p of t.parts) sums.set(p.account, (sums.get(p.account) ?? 0n) + BigInt(p.amount))
  return eco.accounts.flatMap((a: any) => {
    const want = BigInt(opening[a.id] ?? 0) + (sums.get(a.id) ?? 0n)
    return want === BigInt(a.balance) ? [] : [`${a.id}：餘額 ${a.balance}，照明細應該是 ${want}`]
  })
}

/** 第一個不是有限數字的欄位在哪裡 */
function strange(v: unknown, path = 'modules'): string | undefined {
  if (typeof v === 'number') return Number.isFinite(v) ? undefined : path
  if (!v || typeof v !== 'object') return undefined
  for (const [k, x] of Object.entries(v)) {
    const found = strange(x, `${path}.${k}`)
    if (found) return found
  }
  return undefined
}

/** 不管做了什麼都要成立的事；回傳違反的句子（空的就是都成立） */
export function broken(s: Session, opening?: Balances): string[] {
  const out: string[] = []
  const st = s.state
  const m = any(st.modules)
  const say = (bad: boolean, text: string) => void (bad && out.push(text))
  say(!Number.isSafeInteger(st.time) || st.time < 0, `時間 ${st.time}`)
  let last = -Infinity
  for (const e of st.events) {
    if (e.at < last) out.push(`事件 ${e.type} 的時間倒退：${last} → ${e.at}`)
    last = e.at
  }
  for (const a of m.economy?.accounts ?? []) say(!Number.isSafeInteger(a.balance) || a.balance < 0, `帳戶 ${a.id} ${a.balance}`)
  for (const t of m.economy?.ledger ?? []) say(!Number.isSafeInteger(t.amount), `明細 ${t.what} ${t.amount}`)
  if (opening) out.push(...offBooks(s, opening))
  if (m.body) {
    say(!(Number.isInteger(m.body.stamina) && m.body.stamina >= 0 && m.body.stamina <= 100), `精力 ${m.body.stamina}`)
    say(!(Number.isInteger(m.body.stress) && m.body.stress >= 0 && m.body.stress <= 100), `壓力 ${m.body.stress}`)
  }
  for (const [id, p] of Object.entries<any>(st.npcs)) say(p.age !== undefined && !(typeof p.age === 'number' && p.age >= 18), `人物 ${id} 的年齡 ${JSON.stringify(p.age)}`)
  say(!(typeof st.protagonist.age === 'number' && st.protagonist.age >= 18), `主角的年齡 ${JSON.stringify(st.protagonist.age)}`)
  for (const a of m.platform?.accounts ?? []) say(!Number.isSafeInteger(a.fans) || a.fans < 0, `帳號 ${a.id} 的粉絲 ${a.fans}`)
  const live = m.livestream?.live
  for (const x of live?.segments ?? []) for (const k of Object.keys(x)) say(typeof x[k] === 'number' && (!Number.isFinite(x[k]) || x[k] < 0), `直播一段的 ${k} ${x[k]}`)
  for (const k of m.skills?.items ?? []) for (const b of k.bonus ?? []) say(![1, 2, 3].includes(b.level), `技能 ${k.name} 的程度 ${b.level}`)
  // 存得下來、讀得回來
  try {
    say(JSON.stringify(JSON.parse(JSON.stringify(st.modules))) !== JSON.stringify(st.modules), '存檔再讀不一樣')
    const odd = strange(st.modules)
    say(odd !== undefined, `${odd} 是 NaN 或 Infinity`)
  } catch (e) {
    out.push(`存不下來：${String(e)}`)
  }
  return out
}

/** 結構檢查用的人物：賀安、林予合資格；後三個年齡不符或不是數字 */
export const people = (w: any) => {
  for (const [id, name, age] of [['t_he', '賀安', 31], ['t_lin', '林予', 28], ['t_under', '丁一', 17], ['t_text', '丁二', '30'], ['t_nan', '丁三', NaN], ['t_none', '丁四', undefined]] as const)
    w.characters[id] = { id, name, aliases: [], ...(age === undefined ? {} : { age }), description: '話不多。', locationId: HOME }
}
/** 玩家在問怎麼寫的那一格挑 option，價錢填 field */
export const choosing = (option: string, field?: number) => ({ onChoice: async () => ({ option, ...(field !== undefined ? { field } : {}) }) })
