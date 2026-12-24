// contract 給人看與給 AI 看的東西：查詢用的 view / preview、prompt 片段、狀態欄、面板（工單 §7）。
// 介面、prompt、確認卡都只用看得到的條款（INV-63）：隱藏的條款沒細讀、沒見過、還沒發作時，只算數量。

import type { ModuleContext, PanelButtonDef, PanelRow, PanelSection, StatusItem } from '../../../kernel'
import { formatDay } from '../../../kernel'
import { templateOf } from './data'
import { DEFAULT_TERMS, buildClauses, findContract, findOffer, isSeen, monthlyOf, nameOfParty, payOf, positionLine, renewedEnd, replacedBy, signClauses, stateOf, termsOf, upfrontOf, visibleOf } from './rules'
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

/** numbered：條文前寫編號（記違反條款要用；正文不帶） */
const joinClauses = (c: ClauseView[], folded: number, numbered: boolean) => [...c.map((x) => `${numbered ? `${x.number} ` : ''}${x.text}${x.triggered !== undefined ? '（已生效）' : ''}`), ...(folded ? [`還有 ${folded} 條附件沒細讀`] : [])].join('；')

/** 有期限的合約寫到期日 */
const endsPart = (ctx: ModuleContext, c: Contract) => (c.endsAt === undefined ? '' : `，${formatDay(ctx.world.calendar, c.endsAt)}到期`)

/** 續約的邀約寫簽了租到哪天 */
function renewPart(ctx: ModuleContext, o: Offer): string {
  const c = o.renews === undefined ? undefined : stateOf(ctx).contracts.find((x) => x.id === o.renews)
  return c ? `，續租到${formatDay(ctx.world.calendar, renewedEnd(c))}，不另收押金、不用預付` : ''
}

/** 狀態區的合約與邀約（只有看得到的條款）。ids：意圖解析與萃取要看到 id */
export function stateLines(ctx: ModuleContext, ids: boolean): string[] {
  const s = stateOf(ctx)
  const lines: string[] = []
  const idPart = (id: string) => (ids ? `，${id}` : '')
  for (const c of s.contracts.filter((x) => x.status === 'active')) {
    const v = clauseViews(ctx, c)
    const body = joinClauses(v.clauses, v.folded, ids)
    lines.push(`合約：${c.title}（和${nameOfParty(c)}${idPart(c.id)}${endsPart(ctx, c)}）${body ? `：${body}` : ''}`)
  }
  for (const o of s.offers) {
    const v = clauseViews(ctx, o)
    const pay = payOf(ctx, o)
    const body = [joinClauses(v.clauses, v.folded, false), pay ? `薪水：${pay}` : ''].filter(Boolean).join('；')
    lines.push(`邀約（等主角回覆）：${o.title}（${nameOfParty(o)}${idPart(o.id)}，到${formatDay(ctx.world.calendar, o.expires)}${renewPart(ctx, o)}）${body ? `：${body}` : ''}`)
  }
  return lines
}

export const INTENT_TEXT =
  '合約：簽約 sign_contract { offer }、細讀 read_contract { target }、拒絕 decline_offer { offer }、解約 terminate_contract { contract }。' +
  '玩家回覆邀約分三種。要（說要租、要簽，或付這份的押金、訂金、首月）→ sign_contract，只有一份或看得出哪一份就不標 ask。' +
  '不要（不租、不簽、不用了、回絕對方，話裡順帶道謝也一樣）→ decline_offer。' +
  '還在考慮（再想想、改天再說、只是看房問價）→ 都不送；偏向要但猶豫（「好像也行」「要不要……」）→ sign_contract 標 ask。' +
  '付別的錢（仲介服務費、看房費、還錢……）不是簽，照那筆錢自己的指令送；租房押金簽約時一起付，不另送 spend。狀態區「邀約」裡沒有的，不要送 sign_contract；正文裡談好的借錢，玩家說要簽、要借時照借錢的指令送。' +
  '解約是主角自己的決定，玩家明確說了才送，猶豫標 ask。換約（新邀約取代現有合約）與解約只能由玩家在話裡說，面板沒有按鈕。多份同名邀約看玩家最後細讀、提到的那份，分不出就標 ask。'

export const EXTRACTION_TEXT =
  '正文寫主角簽了「邀約」那一份：sign_contract（offer 寫 id），押金首月不另送 spend。簽了不在邀約裡的協議（兼職、代言、公約都算；只談沒簽不算）：一定送 note_contract（party 工作或人物 id，沒有寫名字；title；terms 照正文一條一句；months），note_job、錢照樣另送。' +
  '主角解約：terminate_contract。end_contract 限對方明確說出終止、已經生效；威脅、警告、商量不算。不要把正文提到的條款內容記成事實（條款以合約為準）。'

/** 清單上有正文談成的協議時才帶（沒有時不占字）：改條文與續約怎麼送 */
export const STORY_TEXT = '清單上的協議改了條文或續約時再送 note_contract：party 寫它的 id、title 照舊，續約加 renew（幾個月）；改條文時 terms 寫改完的全部條文；只是提到不送。'

// ---- 狀態欄與面板 ----

export function statusItems(ctx: ModuleContext): StatusItem[] | null {
  const s = stateOf(ctx)
  const items: StatusItem[] = []
  for (const o of s.offers) items.push({ label: '邀約', text: `${o.title}（${nameOfParty(o)}，到${formatDay(ctx.world.calendar, o.expires)}${renewPart(ctx, o)}）` })
  for (const c of s.contracts.filter((x) => x.status === 'active')) items.push({ label: '合約', text: `${c.title}（${nameOfParty(c)}${endsPart(ctx, c)}）` })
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

/** 換約的邀約：簽下去會取代現有的合約 */
const REPLACE_HINT = '要換約請在正文裡說'

export function panelSections(ctx: ModuleContext): PanelSection[] | null {
  const s = stateOf(ctx)
  const sections: PanelSection[] = []
  const readButton = (id: string, folded: number): PanelButtonDef[] => (folded ? [btn('細讀', 'read_contract', { target: id }, '花一點時間，附件裡摺疊的條款會攤開')] : [])
  for (const o of s.offers) {
    // 續約是玩家自己向房東提的，可以直接簽
    const replace = !o.renews && replacedBy(ctx, o).length > 0
    const buttons: PanelButtonDef[] = [
      ...readButton(o.id, visibleOf(ctx, o.clauses, o.party).folded.length),
      // 換約是玩家在正文裡的決定（使用者決定 5）：不給「簽字」；一般邀約的簽字、拒絕留著
      ...(replace ? [] : [btn('簽字', 'sign_contract', { offer: o.id }, '簽約是重大決定，簽下後條款生效')]),
      btn('拒絕', 'decline_offer', { offer: o.id }),
    ]
    sections.push({
      id: `offer:${o.id}`,
      title: `邀約：${o.title}`,
      note: `${nameOfParty(o)}｜到${formatDay(ctx.world.calendar, o.expires)}${renewPart(ctx, o)}`,
      rows: [
        { id: 'act', name: o.title, text: o.positionTitle ? positionLine(ctx, o) : '等你回覆', buttons },
        ...(replace ? [{ id: 'replace', text: REPLACE_HINT, muted: true }] : []),
        ...clauseRows(ctx, o, 'c'),
      ],
    })
  }
  for (const c of s.contracts.filter((x) => x.status === 'active')) {
    // 解約也是玩家在正文裡的決定（使用者決定 5）：面板只讀，沒有「解約」
    const buttons = readButton(c.id, visibleOf(ctx, c.clauses, c.party).folded.length)
    sections.push({ id: `contract:${c.id}`, title: c.title, note: `${nameOfParty(c)}${endsPart(ctx, c)}`, rows: [{ id: 'act', name: c.title, text: c.positionTitle ? `職位：${c.positionTitle}` : '生效中', ...(buttons.length ? { buttons } : {}) }, ...clauseRows(ctx, c, 'c')] })
  }
  return sections.length ? sections : null
}
