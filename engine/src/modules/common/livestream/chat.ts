// 聊天室（dev/work/M9-livestream.md §5、§6；dev/work/M9-prompt.md 的 C5、C6）。
// 禮物、訂閱、平台的訊息、正文引用的留言由引擎排進去（CrowdBrief.fixed），AI 只寫其他人打的字。
// 材料只從這一局的狀態與這一輪的正文算（和名字有關的抽法用 stableUnit），所以讀回應時算得出同一份。

import { clipText, type CrowdDef, type ModuleContext, type NarrativeSide, type SideLine } from '../../../kernel'
import { dataOf } from './data'
import { accountOf, clamp, isObj, isProtagonist, money, platformOf, regularsOf, stateOf, str, unit, type Platform } from './logic'
import type { Live, LiveSegment } from './types'

const AUDIENCE = 10
const PREVIOUS = 6
const QUOTES = 5
const TEXT_MAX = 40

interface Fixed {
  after: number
  item: SideLine
  /** 給 AI 看的一行（不寫金額） */
  shown: string
}

interface Material {
  role: 'host' | 'watch'
  account: string
  /** AI 要寫幾則 */
  n: number
  viewers: number
  names: string[]
  regulars: string[]
  previous: SideLine[]
  fixed: Fixed[]
  event: boolean
  /** 主角自己開播時：鏡頭前看得到的穿著（遮住的不在裡面） */
  dressed?: boolean
  context: string[]
}

export const spoken = (l: SideLine) => `${l.who}：${l.text}`

/** 上一段的聊天（最後幾則）。entry：那一段正文；turn 對不上就是開播前的，不拿 */
export function previousLines(entry: { turn: number; side?: NarrativeSide } | undefined, turn: number | undefined): SideLine[] {
  return entry && turn !== undefined && entry.turn === turn ? (entry.side?.lines ?? []).slice(-PREVIOUS) : []
}

/** 認識的人：在場過的與通訊錄裡的 */
function acquaintances(ctx: ModuleContext): string[] {
  const seen = Object.values(ctx.state.npcs)
    .filter((n) => n.lastSeenTurn !== undefined && n.id !== 'pc')
    .map((n) => n.id)
  const ids = [...new Set([...(ctx.has('phone') ? (ctx.query<string[]>('phone.contacts') ?? []) : []), ...seen])]
  return ids.map((id) => ctx.query<string>('core.people.label', id) ?? id)
}

const known = (ctx: ModuleContext, name: string) => (ctx.query<unknown[]>('core.people.find', name) ?? []).length > 0

/** 名單補到十個 */
function audience(ctx: ModuleContext, first: string[], key: string): string[] {
  const rest = dataOf(ctx.world)
    .names.filter((n) => !first.includes(n) && !isProtagonist(ctx, n))
    .map((n) => ({ n, at: unit(ctx, `${key}:${n}`) }))
    .sort((a, b) => a.at - b.at)
    .map((x) => x.n)
  return [...new Set([...first, ...rest])].slice(0, Math.max(AUDIENCE, first.length))
}

/** 正文裡引用的留言（「> 暱稱：留言」），主角的不要 */
function quotes(ctx: ModuleContext, body: string): { who: string; text: string }[] {
  return body
    .split('\n')
    .flatMap((line) => {
      const m = /^\s*>\s*([^：:\n]{1,20})[：:]\s*(\S.*)$/.exec(line)
      return m && !isProtagonist(ctx, m[1]!.trim()) ? [{ who: m[1]!.trim(), text: m[2]!.trim() }] : []
    })
    .slice(0, QUOTES)
}

const total = (viewers: number) => clamp(Math.round(4 + Math.sqrt(viewers) / 2), 6, 16)

/** 這一輪新播的那幾段（剛下播時照結算裡的） */
function played(ctx: ModuleContext): { live: Live | null; account: string; platform: string; kind: string; segments: LiveSegment[] } | null {
  const st = stateOf(ctx)
  const live = st.live?.role === 'host' ? st.live : null
  const src = live ?? (st.live ? null : st.last)
  return src?.segments.at(-1)?.turn === ctx.state.turn ? { live, account: src.account, platform: src.platform, kind: src.kind, segments: src.segments } : null
}

const header = (ctx: ModuleContext, p: Platform | undefined, account: string | undefined) => {
  const people = acquaintances(ctx)
  return [
    `主角：${ctx.state.protagonist.name}${account ? `（帳號「${account}」）` : ''}。認識的人：${people.join('、') || '沒有'}。`,
    `平台：${p?.name ?? ''}。${p?.description ?? ''}`,
  ]
}

const shownFixed = (fixed: Fixed[]) =>
  fixed.length ? ['遊戲會自己顯示的：', ...[...fixed].sort((a, b) => a.after - b.after).map((f) => `${f.after ? `第 ${f.after} 則後面` : '最前面'}：${f.shown}`)] : []

const ending = (previous: SideLine[], body: string) => [
  ...(previous.length ? ['上一段最後，聊天室裡（已經顯示過）：', ...previous.map(spoken)] : []),
  `正文：\n${body}`,
]

function hostMaterial(ctx: ModuleContext, body: string): Material | null {
  const got = played(ctx)
  if (!got) return null
  const { segments } = got
  const fresh = segments.filter((s) => s.turn === ctx.state.turn)
  const latest = fresh.at(-1)!
  const a = accountOf(ctx, got.account)
  const p = platformOf(ctx, got.platform)
  const regulars = regularsOf(a)
  const viewers = latest.viewers[1]
  const quoted = quotes(ctx, body)
  const n = Math.max(4, total(viewers) - quoted.length)
  const key = `${ctx.state.turn}:${segments.length}`
  const spread = (k: string, lo: number) => lo + Math.floor(unit(ctx, `at:${key}:${k}`) * (n - lo + 1))
  const joined = p && a ? (ctx.query<{ joined: string } | null>('platform.paid', a.id, a.fans)?.joined ?? '訂閱了') : '訂閱了'
  const fixed: Fixed[] = []
  let event = false

  for (const [i, s] of fresh.entries()) {
    for (const [j, t] of s.tips.entries()) {
      const gift = t.gift ? `送了${t.gift}` : '打賞了'
      fixed.push({
        after: spread(`tip:${i}:${j}`, 1),
        item: { who: t.who, text: gift, kind: 'gift', amount: money(ctx, t.amount), value: t.amount, ...(t.regular ? { regular: true as const } : {}), ...(t.amount >= 20 && t.amount >= s.revenue * 0.4 ? { hot: true as const } : {}) },
        shown: `${t.who} ${gift}`,
      })
    }
    for (const [j, who] of (s.joins ?? []).entries())
      fixed.push({ after: spread(`join:${i}:${j}`, 1), item: { who, text: joined, kind: 'event', hot: true }, shown: `${who} ${joined}` })
    // 平台的訊息排在後半
    for (const [j, note] of (s.notes ?? []).entries())
      fixed.push({ after: spread(`note:${i}:${j}`, Math.ceil(n / 2)), item: { who: p?.name ?? '平台', text: note, kind: 'event' }, shown: note })
    if (s.event) {
      event = true
      fixed.push({ after: spread(`event:${i}`, 1), item: { who: p?.name ?? '平台', text: s.event.text, kind: 'event' }, shown: s.event.text })
    }
  }
  // 引用的照出現的順序
  const places = quoted.map((_, j) => spread(`quote:${j}`, 1)).sort((x, y) => x - y)
  for (const [j, q] of quoted.entries())
    fixed.push({ after: places[j]!, item: { ...q, ...(regulars.includes(q.who) ? { regular: true as const } : {}) }, shown: spoken(q) })

  const here = audience(ctx, [...new Set(fresh.flatMap((s) => [...s.tips.map((t) => t.who), ...(s.joins ?? [])]))], `who:${key}`)
  const before = segments[segments.length - fresh.length - 1]
  const previous = previousLines(ctx.state.narrative.at(-2), before?.turn)
  const kind = dataOf(ctx.world).kinds.find((k) => k.id === got.kind)?.label ?? got.kind
  const outfit = ctx.query<string[]>('wardrobe.seen') ?? []
  return {
    role: 'host', account: got.account, n, viewers, names: here, regulars, previous, fixed, event, ...(outfit.length ? { dressed: true } : {}),
    context: [
      ...header(ctx, p, a?.name),
      ...(outfit.length ? [`主角的穿著與外表：${outfit.join('；')}`] : []),
      `播什麼：${kind}；第 ${segments.length} 段；觀眾約 ${viewers} 人`,
      `常來的人：${regulars.join('、') || '還沒有'}`,
      `這次來的觀眾：${here.join('、')}`,
      ...shownFixed(fixed),
      ...ending(previous, body),
    ],
  }
}

function watchMaterial(ctx: ModuleContext, body: string): Material | null {
  const live = stateOf(ctx).live
  if (live?.role !== 'watch') return null
  const p = platformOf(ctx, live.platform)
  const viewers = live.viewers ?? 0
  const n = total(viewers)
  const me = ctx.state.protagonist.name
  const fixed: Fixed[] = (live.sent ?? [])
    // 上一輪之後按鈕送的排在最前面；打字送的只在這一輪
    .filter((g) => (g.typed ? g.turn === ctx.state.turn : g.turn === ctx.state.turn - 1))
    .map((g, i) => ({
      after: g.typed ? 1 + Math.floor(unit(ctx, `sent:${ctx.state.turn}:${i}`) * n) : 0,
      item: { who: me, text: `送了${g.gift}`, kind: 'me', amount: money(ctx, g.amount), value: g.amount },
      shown: `主角送了${g.gift}`,
    }))
  const here = audience(ctx, [], `watch:${live.account}:${ctx.state.turn}`)
  const entry = ctx.state.narrative.at(-2)
  const previous = previousLines(entry, entry && entry.turn >= (live.since ?? 0) ? entry.turn : undefined)
  const said = ctx.state.narrative.at(-1)?.playerInput ?? ''
  return {
    role: 'watch', account: live.account, n, viewers, names: here, regulars: [], previous, fixed, event: false,
    context: [
      ...header(ctx, p, undefined),
      `主播：${live.name}；播什麼：${live.kind}；觀眾約 ${viewers} 人`,
      ...(said ? [`主角的留言：${said}`] : []),
      `這次來的觀眾：${here.join('、')}`,
      ...shownFixed(fixed),
      ...ending(previous, body),
    ],
  }
}

/** 穿著只是背景（使用者決定 2026-12-24）：正文寫到了才當話題 */
const DRESSED =
  '「主角的穿著與外表」只是畫面背景：正文沒寫到時，最多一則順口提到，其他照正文聊；正文寫了換衣服、展示，或有人在談衣服，才照細節聊。和正文不同時照正文；正文寫鏡頭關著、只有聲音時，觀眾看不到。'

const hostTask = (n: number, dressed: boolean) =>
  [
    `照上面的正文與資料，寫這三十分鐘聊天室裡觀眾打的字，照時間順序，剛好 ${n} 則，一行一則：{"n":1,"who":"暱稱","text":"留言"}`,
    '「遊戲會自己顯示的」不要寫出來，前後的人可以接它的話。上一段最後那幾則已經顯示過了，也不要再寫。',
    '觀眾只看得到鏡頭拍到的、聽得到麥克風收到的：正文裡的比喻、主角心裡想的、手機上的私人訊息，觀眾都不知道；也不知道室友叫什麼名字。',
    '補的留言要雜：接主角的話、吐槽、問東西、聊自己、幾個人互相聊；場面尷尬時有人打圓場、有人起鬨；照正文裡發生的事自然反應。不替主播說話，不寫送了多少錢。',
    ...(dressed ? [DRESSED] : []),
    '常來的人至少有一個開口，說話像老朋友；其他人從「這次來的觀眾」挑。一個人最多三則。二十字以內居多，也有人只打一個字。',
  ].join('\n')

const watchTask = (n: number, host: string) =>
  [
    `照上面的正文與資料，寫這十五分鐘「${host}」的聊天室裡其他觀眾打的字，照時間順序，剛好 ${n} 則，一行一則：{"n":1,"who":"暱稱","text":"留言"}`,
    `正文裡寫出來的觀眾留言，每一句都要在這 ${n} 則裡：照原句或意思一樣，沒寫是誰的，挑一個人說。主角的留言已經顯示了，不要重寫。其他的再補別的留言。`,
    `大家看的是「${host}」的畫面：主角這邊的房間、室友、手機都沒有人看得到；正文裡的比喻也是寫給玩家看的，觀眾不知道。`,
    '補的留言要雜：接主播的話、吐槽、問東西、聊自己、幾個人互相聊。不替主播和主角說話。',
    '暱稱從「這次來的觀眾」挑，一個人最多三則。二十字以內居多，也有人只打一個字。',
  ].join('\n')

function parse(ctx: ModuleContext, raw: unknown, m: Material | null): (SideLine & { id: string }) | null {
  if (!m || !isObj(raw)) return null
  const n = Number(raw.n)
  const who = str(raw.who)
  const text = clipText(str(raw.text), TEXT_MAX)
  if (!Number.isInteger(n) || n < 1 || n > m.n || !who || !text) return null
  const regular = m.regulars.includes(who)
  if (isProtagonist(ctx, who) || (!regular && known(ctx, who)) || m.previous.some((l) => l.text === text)) return null
  return { id: String(n), who, text, ...(regular ? { regular: true as const } : {}) }
}

/** 通用留言：只在玩家關掉「聊天室由 AI 寫」時用 */
function filler(ctx: ModuleContext, m: Material | null): SideLine[] {
  const pool = dataOf(ctx.world)
    .filler.map((t) => ({ t, at: unit(ctx, `filler:${ctx.state.turn}:${t}`) }))
    .sort((a, b) => a.at - b.at)
  if (!m?.names.length) return []
  return pool.slice(0, Math.ceil(m.n / 2)).map(({ t }) => ({ who: m.names[Math.floor(unit(ctx, `filler-who:${ctx.state.turn}:${t}`) * m.names.length)]!, text: t }))
}

function crowd(id: string, material: (ctx: ModuleContext, body: string) => Material | null, task: (ctx: ModuleContext, m: Material) => string): CrowdDef {
  const of = (ctx: ModuleContext, params: Record<string, unknown>) => material(ctx, typeof params.body === 'string' ? params.body : '')
  return {
    id,
    kind: 'chat',
    build(ctx, params) {
      const m = of(ctx, params)
      if (!m) return null
      return {
        task: task(ctx, m),
        context: m.context.join('\n'),
        max: m.n,
        fixed: m.fixed.map(({ after, item }) => ({ after, item })),
        pace: clamp(m.viewers / 300, 0.1, 1) + (m.event ? 0.2 : 0),
      }
    },
    parse: (ctx, raw, params) => parse(ctx, raw, of(ctx, params)),
    fallback: (ctx, params) => filler(ctx, of(ctx, params)),
  }
}

export const chatCrowds: CrowdDef[] = [
  crowd('livestream.chat', hostMaterial, (_, m) => hostTask(m.n, !!m.dressed)),
  crowd('livestream.watch', watchMaterial, (ctx, m) => watchTask(m.n, stateOf(ctx).live?.name ?? '')),
]
