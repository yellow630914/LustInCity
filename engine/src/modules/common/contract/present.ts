// contract 給人看與給 AI 看的東西：查詢用的 view / preview、prompt 片段、狀態欄、面板（工單 §7）。
// 介面、prompt、確認卡都只用看得到的條款（INV-63）：隱藏的條款沒細讀、沒見過、還沒發作時，只算數量。

import type { ModuleContext, PanelButtonDef, PanelRow, PanelSection, StatusItem } from '../../../kernel'
import { formatDay } from '../../../kernel'
import { templateOf } from './data'
import { DEFAULT_TERMS, buildClauses, findContract, findOffer, isSeen, monthlyOf, nameOfParty, signClauses, stateOf, termsOf, upfrontOf, visibleOf } from './rules'
import type { Clause, ClauseView, OfferClause, Contract, ContractPreview, ContractView, Offer } from './types'

// ---- 查詢 ----

interface Doc {
  id: string
  title: string
  party: string
  partyName?: string
  kind: string
  clauses: (Clause | OfferClause)[]
}

function clauseViews(ctx: ModuleContext, doc: Doc): { clauses: ClauseView[]; folded: number } {
  const { shown, folded, insight } = visibleOf(ctx, doc.clauses, doc.party)
  return {
    folded: folded.length,
    clauses: shown.map((c) => {
      const triggered = (c as Clause).triggered
      return { number: c.number, ...(c.type ? { type: c.type } : {}), text: c.text, ...(isSeen(c as Clause, insight) ? { seen: true } : {}), ...(triggered !== undefined ? { triggered } : {}) }
    }),
  }
}

export function viewOf(ctx: ModuleContext, ref: unknown): ContractView | null {
  const offer = findOffer(ctx, ref)
  const doc: Doc | undefined = offer ?? findContract(ctx, ref, true)
  if (!doc) return null
  const isOffer = 'expires' in doc
  return {
    id: doc.id,
    title: doc.title,
    party: doc.party,
    ...(doc.partyName ? { partyName: doc.partyName } : {}),
    kind: doc.kind,
    status: isOffer ? 'offer' : (doc as Contract).status,
    ...(isOffer ? { expires: (doc as Offer).expires } : {}),
    ...clauseViews(ctx, doc),
  }
}

/** 照範本試算（不建立邀約）：給看房的提示與地圖註記 */
export function previewOf(ctx: ModuleContext, template: unknown, terms?: unknown): ContractPreview | null {
  const t = templateOf(ctx.world, template)
  if (!t) return null
  const clauses = signClauses(buildClauses(t, terms === undefined ? DEFAULT_TERMS : termsOf(terms)), 'preview', ctx.state.time, ctx.state.seed)
  return { title: t.title, kind: t.kind, clauses, upfront: upfrontOf(clauses), monthly: monthlyOf(clauses) }
}

// ---- prompt ----

const joinClauses = (c: ClauseView[], folded: number) => [...c.map((x) => (x.triggered !== undefined ? `${x.text}（已生效）` : x.text)), ...(folded ? [`還有 ${folded} 條附件沒細讀`] : [])].join('；')

/** 狀態區的合約與邀約（只有看得到的條款）。ids：意圖解析與萃取要看到 id */
export function stateLines(ctx: ModuleContext, ids: boolean): string[] {
  const s = stateOf(ctx)
  const lines: string[] = []
  const idPart = (id: string) => (ids ? `，${id}` : '')
  for (const c of s.contracts.filter((x) => x.status === 'active')) {
    const v = clauseViews(ctx, c)
    const body = joinClauses(v.clauses, v.folded)
    lines.push(`合約：${c.title}（和${nameOfParty(c)}${idPart(c.id)}）${body ? `：${body}` : ''}`)
  }
  for (const o of s.offers) {
    const v = clauseViews(ctx, o)
    const body = joinClauses(v.clauses, v.folded)
    lines.push(`邀約（等主角回覆）：${o.title}（${nameOfParty(o)}${idPart(o.id)}，到${formatDay(ctx.world.calendar, o.expires)}）${body ? `：${body}` : ''}`)
  }
  return lines
}

export const INTENT_TEXT =
  '合約：簽約 sign_contract { offer }、細讀 read_contract { target }、拒絕 decline_offer { offer }、解約 terminate_contract { contract }。簽約與解約是主角自己的決定，只有玩家的話明確說了才寫；玩家話裡有猶豫（「好像也行」「要不要……」）時標 ask。'

export const EXTRACTION_TEXT =
  '簽約、解約是主角的重大決定：萃取不要記。對方終止合約（開除、趕走、收回房子）用 end_contract；主角做了違反條文的事（缺席、拒絕條文要求的事）用 note_breach，clause 寫條款編號。'

// ---- 狀態欄與面板 ----

export function statusItems(ctx: ModuleContext): StatusItem[] | null {
  const s = stateOf(ctx)
  const items: StatusItem[] = []
  for (const o of s.offers) items.push({ label: '邀約', text: `${o.title}（${nameOfParty(o)}，到${formatDay(ctx.world.calendar, o.expires)}）` })
  for (const c of s.contracts.filter((x) => x.status === 'active')) items.push({ label: '合約', text: `${c.title}（${nameOfParty(c)}）` })
  return items.length ? items : null
}

const btn = (label: string, command: string, params: Record<string, unknown>, hint?: string): PanelButtonDef => ({ label, command, params, ...(hint ? { hint } : {}) })

function clauseRows(ctx: ModuleContext, doc: Doc, prefix: string): PanelRow[] {
  const v = clauseViews(ctx, doc)
  const rows: PanelRow[] = v.clauses.map((c) => ({
    id: `${prefix}${c.number}`,
    label: `第 ${c.number} 條`,
    text: c.text,
    ...(c.triggered !== undefined ? { sub: '已生效', emphasis: 'warn' as const } : c.seen ? { sub: '你見過這條' } : {}),
  }))
  if (v.folded) rows.push({ id: `${prefix}folded`, text: `附件：還有 ${v.folded} 條沒細讀`, muted: true })
  return rows
}

export function panelSections(ctx: ModuleContext): PanelSection[] | null {
  const s = stateOf(ctx)
  const sections: PanelSection[] = []
  for (const o of s.offers) {
    const read: PanelButtonDef[] = o.clauses.every((c) => c.read) ? [] : [btn('細讀', 'read_contract', { target: o.id }, '花一點時間，附件裡摺疊的條款會攤開')]
    sections.push({
      id: `offer:${o.id}`,
      title: `邀約：${o.title}`,
      note: `${nameOfParty(o)}｜到${formatDay(ctx.world.calendar, o.expires)}`,
      rows: [
        { id: 'act', text: o.positionTitle ? `職位：${o.positionTitle}` : '等你回覆', buttons: [...read, btn('簽字', 'sign_contract', { offer: o.id }, '簽約是重大決定，簽下後條款生效'), btn('拒絕', 'decline_offer', { offer: o.id })] },
        ...clauseRows(ctx, o, 'c'),
      ],
    })
  }
  for (const c of s.contracts.filter((x) => x.status === 'active')) {
    const folded = visibleOf(ctx, c.clauses, c.party).folded.length
    const buttons: PanelButtonDef[] = [...(folded ? [btn('細讀', 'read_contract', { target: c.id }, '花一點時間，附件裡摺疊的條款會攤開')] : []), btn('解約', 'terminate_contract', { contract: c.id }, '解約是重大決定，違約金與沒扣完的墊付會一次結清')]
    sections.push({ id: `contract:${c.id}`, title: c.title, note: nameOfParty(c), rows: [{ id: 'act', text: c.positionTitle ? `職位：${c.positionTitle}` : '生效中', buttons }, ...clauseRows(ctx, c, 'c')] })
  }
  return sections.length ? sections : null
}
