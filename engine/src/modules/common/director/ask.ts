// 請便宜的 AI 想方向（貢獻點 upkeepJobs，architecture §32）。輸入照工單 §3 的順序，空的整段略過。
// 角色說明與「要寫的」是試寫定稿（dev/reviews/whitebox-2026-12-23-M10-prompt.md；「要寫的」是改過的 D1）：
// 整理記憶的那一份是記錄員（過去式、不預告），和「想接下來的事」相衝，所以自己帶。
// "avoid" 是讓 AI 寫方向之前先列出要避開的人與事（AI-23，試過的原文）；遊戲不讀它。

import type { ModuleContext } from '../../../kernel'
import { calendarDate, formatDay, formatWorldTime, MINUTES_PER_DAY } from '../../../kernel'
import { themesOf } from './data'
import { removedFilter, shouldAsk, stateOf } from './logic'

export const DIRECTOR_ROLE =
  '你是《{{world}}》的劇情導演，舞台是架空城市{{city}}。閱讀提供的資料，替接下來幾輪想一件可以發生的事。只根據提供的內容，用{{language}}。\n只輸出一個 JSON 物件：{ "avoid": "…", "direction": "…" }'

export const DIRECTION_SPEC = `"avoid"：先把資料裡和【玩家不想看到的】有關的人與事列出來（誰、哪筆錢、哪個話題），沒有這一項就寫空字串。
"direction"：接下來幾輪可以發生的一件事，一兩句話，給寫正文的人看；現在不需要就寫空字串。
- 從已經有的東西長出來：某個人的打算或心情、還沒還的錢、快到的日子、提過又沒下文的事、誰可能聽說了什麼。不要憑空加意外、災難或陌生人。
- 寫別人會做什麼、周圍會怎麼變。主角只能是別人說話、做事的對象：不寫主角做什麼、注意到什麼、心情與臉色、怎麼選，也不寫結果。
- 平淡了一陣子，可以大一點；剛發生過大事，就給小的、溫和的，或空字串。好事、閒事、麻煩事輪流，不要每次都是壞消息。
- 誰知道什麼照資料寫：沒有管道知道的事，不要寫成他已經知道；要讓他知道，就寫他是怎麼聽說的。
- 【玩家想看到的】優先。不和【前幾次的方向】重複。
- 最後對照【玩家不想看到的】：相關的人、錢、話題，連別人順口提起、打聽、擔心也算。碰到了就整件換掉，改寫和它無關的人與事；換不到就寫空字串。資料裡有那件事，不代表要寫它。列在 "avoid" 裡的人與事，"direction" 裡一個都不能出現，也不要提到。`

/** 查緝的開關關掉時接在「要寫的」後面（這一句未試寫） */
export const NO_RAID_SPEC = '- 這一局不安排有人來查場子、臨檢、把主角帶走的事。'
const RAID_SWITCH = 'organization.raid'

/** 送給 AI 看的篇幅（工單 §3） */
const RECORDS = 15
const CHAPTERS = 2
const FACTS = 20
const PEOPLE = 12
const PEOPLE_DAYS = 30
const AHEAD_DAYS = 7

interface Chapter {
  fromTurn: number
  toTurn: number
  text: string
  keyFacts: string[]
}
interface Entry {
  title: string
  start: number
  location?: string
}

export function directorJob(ctx: ModuleContext) {
  if (!shouldAsk(ctx)) return null
  return {
    // 同一次沒問成的照同一個工作退避；問成了 asked 就往前
    key: `ask${stateOf(ctx).asked?.turn ?? 0}`,
    label: '故事的方向',
    input: inputOf(ctx),
    spec: !ctx.isOn(RAID_SWITCH) && raidWorld(ctx) ? `${DIRECTION_SPEC}\n${NO_RAID_SPEC}` : DIRECTION_SPEC,
    role: DIRECTOR_ROLE,
    command: 'note_direction',
  }
}

function inputOf(ctx: ModuleContext): { title: string; text: string }[] {
  const st = stateOf(ctx)
  const gone = removedFilter(ctx)
  const keep = (lines: string[]) => lines.filter((l) => l.trim() && !gone(l))
  const sections: [string, string[]][] = [
    ['現在', now(ctx)],
    ['最近的紀要', keep(ctx.state.records.slice(-RECORDS).map((r) => `重要度 ${r.importance ?? 2}：${r.text}`))],
    ['最近的章節', chapters(ctx, gone)],
    ['已知事實', keep(ctx.state.facts.slice(-FACTS)).map((f) => `- ${f}`)],
    ['認識的人', people(ctx)],
    ['接下來的日子', keep(ahead(ctx))],
    ['帳號與粉絲', keep(accounts(ctx))],
    ['場所的風聲', keep(heat(ctx))],
    ['放著沒回的訊息', unread(ctx)],
    ['這個世界常見的事', themesOf(ctx.world).map((t) => `- ${t}`)],
    ['玩家想看到的', st.wish ? [st.wish] : []],
    ['玩家不想看到的', st.avoid ? [st.avoid] : []],
    ['前幾次的方向', keep(st.past).map((t) => `- ${t}`)],
  ]
  return sections.filter(([, lines]) => lines.length).map(([title, lines]) => ({ title, text: lines.join(title === '認識的人' ? '\n\n' : '\n') }))
}

function placeName(ctx: ModuleContext, ref: string): string {
  return ctx.query<{ name: string }>('core.space.find', ref)?.name ?? ref
}

function now(ctx: ModuleContext): string[] {
  const { time, locationId, protagonist: pc } = ctx.state
  const date = calendarDate(ctx.world.calendar, time).label
  return [
    `時間：${formatWorldTime(ctx.world.calendar, time)}${date ? `，${date}` : ''}`,
    `地點：${placeName(ctx, locationId)}`,
    `主角：${pc.name}（${pc.age} 歲，${pc.pronouns}）`,
    ...(pc.description.trim() ? [pc.description.trim()] : []),
  ]
}

function chapters(ctx: ModuleContext, gone: (t: string) => boolean): string[] {
  return (ctx.query<Chapter[]>('core.memory.chapters') ?? []).slice(-CHAPTERS).map((c) => {
    const body = c.text
      .split(/(?<=[。！？\n])/)
      .filter((x) => !gone(x))
      .join('')
      .trim()
    return [`第 ${c.fromTurn}–${c.toTurn} 輪：${body}`, ...c.keyFacts.filter((f) => !gone(f)).map((f) => `- ${f}`)].join('\n')
  })
}

/** 聯絡人與最近出現過的人；移除的不列 */
function people(ctx: ModuleContext): string[] {
  const contacts = ctx.query<string[]>('phone.contacts') ?? []
  const since = ctx.state.time - PEOPLE_DAYS * MINUTES_PER_DAY
  const recent = Object.values(ctx.state.npcs)
    .filter((n) => n.lastSeenTime !== undefined && n.lastSeenTime >= since)
    .map((n) => n.id)
  return [...new Set([...recent, ...contacts])]
    .filter((id) => ctx.query<boolean>('core.people.active', id) !== false)
    .sort((a, b) => (ctx.state.npcs[b]?.lastSeenTurn ?? -1) - (ctx.state.npcs[a]?.lastSeenTurn ?? -1))
    .slice(0, PEOPLE)
    .flatMap((id) => ctx.query<string>('core.people.profile', id) ?? [])
}

/** 七天內的行程、下一筆帳單、欠款、下一次發薪與固定收入；沒有載入的模組略過 */
function ahead(ctx: ModuleContext): string[] {
  const cal = ctx.world.calendar
  const day = (t: number) => formatDay(cal, t)
  const out = (ctx.query<Entry[]>('core.calendar.upcoming', AHEAD_DAYS * MINUTES_PER_DAY) ?? []).map(
    (e) => `- ${formatWorldTime(cal, e.start)}　${e.title}${e.location ? `（${placeName(ctx, e.location)}）` : ''}`,
  )
  if (!ctx.has('economy')) return out
  const money = (n: number) => ctx.query<string>('economy.format', n) ?? String(n)
  const bill = ctx.query<{ name: string; amount: number; due: number } | null>('economy.nextBill')
  if (bill) out.push(`- 下一筆帳單：${bill.name} ${money(bill.amount)}（${day(bill.due)}）`)
  for (const d of ctx.query<{ creditor: string; amount: number; due?: number; note?: string }[]>('economy.debts') ?? []) {
    if (ctx.state.npcs[d.creditor]?.removed) continue
    const who = ctx.query<string>('core.people.label', d.creditor) ?? d.creditor
    out.push(`- 欠款：欠${who} ${money(d.amount)}${d.due !== undefined ? `，${day(d.due)}到期` : ''}${d.note ? `（${d.note}）` : ''}`)
  }
  // 發薪：有工作或還有待發的薪水才寫
  const jobs = ctx.query<{ key: string; org?: string }[]>('occupation.jobs') ?? []
  const refs = new Set(jobs.flatMap((j) => (j.org ? [j.key, j.org] : [j.key])))
  const owed = [...refs].reduce((n, ref) => n + (ctx.query<{ owed: number } | null>('economy.wage', ref)?.owed ?? 0), 0)
  const next = ctx.query<{ next: number | null }>('economy.payday')?.next
  if ((jobs.length || owed) && typeof next === 'number') out.push(`- 下一次發薪：${day(next)}${owed ? `（待發 ${money(owed)}）` : ''}`)
  for (const i of ctx.query<{ name: string; where?: string; next?: { at: number; amount: number } }[]>('economy.incomes') ?? []) {
    const when = i.next ? ` ${money(i.next.amount)}，下一次 ${day(i.next.at)}` : ''
    out.push(`- 固定收入：${i.where && !i.name.includes(i.where) ? `${i.where}・` : ''}${i.name}${when}`)
  }
  return out
}

/** 主角的社群帳號：平台、名稱、粉絲；被限制時照平台的說法 */
function accounts(ctx: ModuleContext): string[] {
  const list = ctx.query<{ id: string; platform: string; name: string; fans: number }[]>('platform.accounts') ?? []
  return list.map((a) => {
    const site = ctx.query<{ name: string }>('platform.find', a.platform)?.name ?? a.platform
    const standing = ctx.query<{ state: string; text: string }>('platform.standing', a.id)
    return `- ${site}帳號「${a.name}」：粉絲 ${a.fans}${standing && standing.state !== '正常' ? `（${standing.text}）` : ''}`
  })
}

/** 這個世界的場所有沒有風聲可言（查緝關掉時才需要叫 AI 別安排） */
const raidWorld = (ctx: ModuleContext) => (ctx.query<string[]>('organization.all') ?? []).some((id) => ctx.query<{ heat?: string }>('organization.get', id)?.heat)

/** 主角待的、和人在的地方的風聲（開關關掉時查詢回 null） */
function heat(ctx: ModuleContext): string[] {
  const mine = (ctx.query<{ org: string }[]>('organization.members') ?? []).map((m) => m.org)
  const here = ctx.query<string[]>('organization.at', ctx.state.locationId) ?? []
  return [...new Set([...mine, ...here])].flatMap((id) => {
    const label = ctx.query<string | null>('organization.heat', id)
    return label ? [`- ${ctx.query<{ name: string }>('organization.get', id)?.name ?? id}：風聲${label}`] : []
  })
}

/** 別人傳來、主角還沒看的訊息 */
function unread(ctx: ModuleContext): string[] {
  if (!ctx.has('phone')) return []
  const ids = new Set([...(ctx.query<string[]>('phone.contacts') ?? []), ...Object.keys(ctx.state.npcs)])
  return [...ids].flatMap((id) => {
    // 移除過的人 phone.unread 本來就是 0
    const n = ctx.query<number>('phone.unread', id) ?? 0
    return n > 0 ? [`- ${ctx.query<string>('core.people.label', id) ?? id}：${n} 則訊息還沒看`] : []
  })
}
