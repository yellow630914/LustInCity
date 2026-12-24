// contract 的指令（工單 §4）。簽約與解約是主角的重大決定（INV-61）：介面、意圖解析（玩家自己的話）與萃取（正文寫主角做了，
// ADR 0068）直接執行，意圖解析標 ask 的先問，系統與導演不能自己起頭（sign_contract 的 system 只給故事引起的後續；被拒絕）。對方終止（end_contract）不是主角的決定。
// 錢的後果（付款、扣款、退款、房租）一律是系統送的後續指令，只在有 economy 時送。

import type { Command, CommandHandler, ConfirmationDraft, ModuleContext, Resolution, Standing, ValidationResult } from '../../../kernel'
import { MINUTES_PER_DAY, clipText, formatDay, moot, sameName } from '../../../kernel'
import { DEFAULT_OFFER_DAYS, DEFAULT_READ_MINUTES, NAME_MAX, OFFER_DAYS_MAX, templateOf } from './data'
import { desksHere, takenReason } from './desks'
import {
  activeContracts, buildClauses, describeClause, findContract, findOffer, monthOf, money, nameOfParty, ofType, owedOf, param, prepayMonths, renewedEnd, replacedBy, signClauses, stateOf, termsOf, upfrontOf, visibleOf,
  positionLine,
} from './rules'
import { breachText, offerChangedText } from './events'
import { STORY_KIND, type ClauseBase, type Contract, type Offer, type Parties } from './types'

const reject = (reason: string): ValidationResult => ({ ok: false, reason, severity: 'reject' })
const str = (v: unknown, max = NAME_MAX) => (typeof v === 'string' ? clipText(v.trim(), max) : '')
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const optional = (k: string, v: string) => (v ? { [k]: v } : {})

const SIGN_SOURCES = ['ui', 'intent', 'extraction'] as const
const CATEGORY = '合約'

/** 邀約與合約共有的對象欄位 */
const partiesOf = (x: Parties): Parties => ({ party: x.party, ...optional('partyName', x.partyName ?? ''), ...optional('subject', x.subject ?? ''), ...optional('position', x.position ?? ''), ...optional('positionTitle', x.positionTitle ?? '') })

// ---- 錢的連動（工單 §3；只在有 economy 時送） ----

const clauseWhat = (c: Contract, number: string, what: string) => `${c.title}第 ${number} 條${what}`

/** 固定支出的名稱（給人看，也會進 prompt）：標的是地點 id，換成地點名稱；查不到名稱或標題已經寫了就不帶，不露 id */
function rentName(ctx: ModuleContext, c: Contract) {
  const place = c.subject ? ctx.query<{ name?: string }>('core.space.find', c.subject)?.name : undefined
  const where = place && !c.title.includes(place) ? `・${place}` : ''
  return `${c.title}月租（${nameOfParty(c)}${where}）`
}

/** 簽約：fee、rent（預付、鎖住的月租）、deposit */
function startEffects(ctx: ModuleContext, c: Contract) {
  if (!ctx.has('economy')) return
  for (const k of ofType(c.clauses, 'fee')) ctx.dispatch('charge', { amount: Math.round(param(k, 'amount')), what: clauseWhat(c, k.number, '簽約費'), category: CATEGORY, order: 'bill', to: nameOfParty(c) })
  for (const k of ofType(c.clauses, 'rent')) {
    const amount = Math.round(param(k, 'amount'))
    const prepay = prepayMonths(k)
    if (prepay > 0) ctx.dispatch('charge', { amount: amount * prepay, what: clauseWhat(c, k.number, `預付 ${prepay} 個月房租`), category: CATEGORY, order: 'bill', to: nameOfParty(c) })
    ctx.dispatch('add_expense', { name: rentName(ctx, c), amount, every: 'month', locked: true, ref: c.id, start: c.signedAt + prepay * 30 * MINUTES_PER_DAY, category: '租金' })
  }
  for (const k of ofType(c.clauses, 'deposit')) ctx.dispatch('charge', { amount: Math.round(param(k, 'amount')), what: clauseWhat(c, k.number, '押金'), category: CATEGORY, order: 'bill', to: nameOfParty(c) })
}

/** 結束：rent 停（對開局的合約也一樣）；deposit 退（主角自己解約時不退）；主角解約時付違約金與沒扣完的墊付（付不起由 economy 記成逾期帳單） */
function endEffects(ctx: ModuleContext, c: Contract, reason: 'replaced' | 'player' | 'party') {
  if (!ctx.has('economy')) return
  // 有 rent 條款一律停（開局的合約沒有 expense 旗標，房租由開局資料帶 ref 指向它）；economy 對沒有這個 ref 的 end_expense 什麼都不做
  if (c.expense || ofType(c.clauses, 'rent').length) ctx.dispatch('end_expense', { ref: c.id })
  if (reason !== 'player') for (const k of ofType(c.clauses, 'deposit')) ctx.dispatch('earn', { amount: Math.round(param(k, 'amount')), what: clauseWhat(c, k.number, '押金退回'), category: '押金' })
  if (reason === 'player') {
    for (const k of ofType(c.clauses, 'penalty')) ctx.dispatch('charge', { amount: Math.round(param(k, 'amount')), what: clauseWhat(c, k.number, '違約金'), category: CATEGORY, order: 'bill', to: nameOfParty(c) })
    if (c.owed > 0) {
      const k = ofType(c.clauses, 'debt_offset')[0]
      ctx.dispatch('charge', { amount: c.owed, what: k ? clauseWhat(c, k.number, '墊付款結清') : `${c.title}墊付款結清`, category: CATEGORY, order: 'bill', to: nameOfParty(c) })
    }
  }
}

/** 發 contract_ended（完整的 Contract 複本）並做結束的連動 */
export function endContract(ctx: ModuleContext, c: Contract, reason: 'replaced' | 'player' | 'party', note?: string) {
  // c 是狀態裡的物件，事件一發出 reducer 就改它（owed 歸零）：先複製，連動用結束前的樣子
  const before: Contract = structuredClone(c)
  const copy: Contract = structuredClone(c)
  copy.status = 'ended'
  copy.endedAt = ctx.state.time
  copy.endReason = reason
  if (reason === 'player') for (const k of copy.clauses) k.read = true
  ctx.emit('contract_ended', { id: c.id, reason, ...(note ? { note } : {}), contract: copy })
  endEffects(ctx, before, reason)
  revokeItems(ctx, before)
}

// ---- 發卡與收卡（範本的 grants；只在有 inventory 時） ----

function grantItems(ctx: ModuleContext, c: Contract) {
  if (!ctx.has('inventory')) return
  for (const def of templateOf(ctx.world, c.template)?.grants ?? []) ctx.dispatch('grant_item', { def, ref: c.id, from: nameOfParty(c) })
}

/** 只收這份合約發過的（範本沒有 grants 的不動：租約的卡由住處模組收） */
function revokeItems(ctx: ModuleContext, c: Contract) {
  if (!ctx.has('inventory') || !templateOf(ctx.world, c.template)?.grants?.length) return
  if ((ctx.query<{ ref?: string }[]>('inventory.items') ?? []).some((i) => i.ref === c.id)) ctx.dispatch('revoke_item', { ref: c.id })
}

// ---- 指令 ----

/** 可以續的合約：生效中、有期限 */
const renewing = (ctx: ModuleContext, id: unknown): Contract | undefined => activeContracts(ctx).find((c) => c.id === id && c.endsAt !== undefined)

/** 續約的邀約：條款照原合約（只給人看；簽了也只是往後延），原合約到期時一起失效 */
function offerRenewal(ctx: ModuleContext, c: Contract, out: Resolution) {
  const offer: Offer = {
    id: `of${ctx.state.nextSeq}`,
    template: c.template,
    kind: c.kind,
    title: c.title,
    ...partiesOf(c),
    renews: c.id,
    at: ctx.state.time,
    expires: c.endsAt!,
    clauses: c.clauses.map(({ trigger: _trigger, triggered: _triggered, ...k }) => structuredClone(k)),
  }
  ctx.emit('offer_made', { offer })
  out.facts.push(`${nameOfParty(offer)}同意續租${offer.title}（${formatDay(ctx.world.calendar, offer.expires)}前回覆）`)
}

const offerContract: CommandHandler = {
  type: 'offer_contract',
  tier: 2,
  label: '合約邀約',
  description: '對方提出一份合約邀約（工作、租約）；只有引擎與導演用，主角在合約分頁細讀、簽字或拒絕（換約只能在正文裡說）',
  sources: ['system', 'director'],
  params: {
    template: '合約範本 id',
    party: '對方（組織、房東等）的 id',
    partyName: '對方給人看的名稱（可省略）',
    subject: '合約的標的（例：哪一間房；可省略）',
    position: '職位 id（可省略）',
    positionTitle: '職位名稱（可省略）',
    from: '誰提出的（人物 id，可省略）',
    days: '幾天內有效（1 到 30；省略用範本的）',
    terms: '條件：{ tilt: 0 到 1，條款的數值偏向哪一邊；transparency: 0 到 100，對方有多坦白 }',
    renews: '續約的合約 id：照原條件續一期（可省略）',
    title: '這份邀約叫什麼（省略用範本的）',
    amounts: '蓋掉範本條款的數字：{ 條款類型: { 參數: 數字 } }；某一類給 null 是整條不寫（可省略）',
    update: 'true：同範本、同標的還沒簽的邀約換成這一份（可省略）',
  },
  validate(ctx, cmd) {
    const p = cmd.params
    if (p.renews) {
      const c = renewing(ctx, p.renews)
      if (!c) return reject('沒有可以續的合約')
      return stateOf(ctx).offers.some((o) => o.renews === c.id) ? reject('已經有續約的邀約') : { ok: true }
    }
    const t = templateOf(ctx.world, p.template)
    if (!t) return reject('沒有這個合約範本')
    const party = typeof p.party === 'string' ? p.party.trim() : ''
    if (!party || [...party].length > 60) return reject('對方要寫 1 到 60 個字')
    // 整數以外拒絕；超出 1 到 30 夾值（故事上的長短不是程式的上限）
    if (p.days !== undefined && !(typeof p.days === 'number' && Number.isInteger(p.days))) return reject('有效天數要是整數')
    const subject = str(p.subject)
    const taken = takenReason(ctx, t.id, party, subject, p.update === true)
    return taken ? reject(taken) : { ok: true }
  },
  resolve(ctx, cmd, out) {
    const p = cmd.params
    if (p.renews) return offerRenewal(ctx, renewing(ctx, p.renews)!, out)
    const t = templateOf(ctx.world, p.template)!
    const days = typeof p.days === 'number' ? Math.min(OFFER_DAYS_MAX, Math.max(1, p.days)) : (t.days ?? DEFAULT_OFFER_DAYS)
    const now = ctx.state.time
    const subject = str(p.subject)
    const old = p.update === true ? stateOf(ctx).offers.find((o) => o.template === t.id && (o.subject ?? '') === subject && !o.renews) : undefined
    const offer: Offer = {
      id: `of${ctx.state.nextSeq}`,
      template: t.id,
      kind: t.kind,
      title: str(p.title) || t.title,
      ...partiesOf({ party: str(p.party), ...optional('partyName', str(p.partyName)), ...optional('subject', str(p.subject)), ...optional('position', str(p.position)), ...optional('positionTitle', str(p.positionTitle)) }),
      ...optional('from', str(p.from)),
      at: now,
      expires: now + days * MINUTES_PER_DAY,
      clauses: buildClauses(t, termsOf(p.terms), p.amounts),
    }
    ctx.emit('offer_made', { offer, ...(old ? { instead: old.id } : {}) })
    out.facts.push(`${old ? offerChangedText(offer) : `${nameOfParty(offer)}提出${offer.title}`}（${days} 天內回覆）`)
  },
}

/** 玩家在這裡要的那一張櫃台：範本 id、範本名稱或按鈕上的字；同一份有好幾張時取還沒要過的第一張 */
function deskFor(ctx: ModuleContext, ref: unknown) {
  const t = str(ref)
  if (!t) return undefined
  const found = desksHere(ctx).filter((d) => d.template === t || sameName(d.label, t) || sameName(templateOf(ctx.world, d.template)?.title ?? '', t))
  return found.find((d) => !takenReason(ctx, d.template, d.party, d.subject ?? '')) ?? found[0]
}

const askContract: CommandHandler = {
  type: 'ask_contract',
  tier: 1,
  label: '要合約',
  description: '主角在櫃台要一份合約看看（只拿到邀約，不會簽字；只有可以要合約的地點能用）',
  sources: ['ui', 'intent'],
  // 只有櫃台能用：用法跟著櫃台清單出現（desks.ts 的 deskLine）
  unlisted: ['intent'],
  params: { template: '合約範本 id' },
  validate(ctx, cmd) {
    const d = deskFor(ctx, cmd.params.template)
    if (!d) return reject('這裡不能要這份合約')
    const taken = takenReason(ctx, d.template, d.party, d.subject ?? '')
    return taken ? reject(taken) : { ok: true }
  },
  resolve(ctx, cmd) {
    const d = deskFor(ctx, cmd.params.template)!
    const partyName = d.partyName ?? ctx.query<string>('core.people.label', d.party)
    ctx.dispatch('offer_contract', { template: d.template, party: d.party, ...optional('partyName', partyName ?? ''), ...optional('subject', d.subject ?? '') })
  },
}

/** 細讀的事實：條文全文（原本摺疊的標「附件」）。正文只能照這些寫，不能自己編條號與內容（工單 §4.2） */
const fullTextLine = (title: string, clauses: ClauseBase[], folded: Set<ClauseBase>) =>
  `${title}的條文全文：${clauses.map((c) => `第 ${c.number} 條${folded.has(c) ? '（附件）' : ''}${c.text}`).join('；')}。正文只寫這些條款，不要自己編條號與內容`

const readContract: CommandHandler = {
  type: 'read_contract',
  tier: 1,
  label: '細讀合約',
  description: '主角細讀一份合約或邀約（花時間，附件裡摺疊的條款會攤開）',
  sources: ['ui', 'intent'],
  params: { target: '合約或邀約的 id 或名稱（見狀態區的「合約」「邀約」）' },
  validate(ctx, cmd) {
    const t = findOffer(ctx, cmd.params.target) ?? findContract(ctx, cmd.params.target)
    if (!t) return reject('沒有這份合約')
    return t.clauses.every((c) => c.read) ? reject('已經細讀過了') : { ok: true }
  },
  resolve(ctx, cmd, out) {
    const offer = findOffer(ctx, cmd.params.target)
    const t = offer ?? findContract(ctx, cmd.params.target)!
    const all: ClauseBase[] = t.clauses
    const hidden = new Set<ClauseBase>(visibleOf(ctx, all, t.party).folded)
    const minutes = templateOf(ctx.world, t.template)?.readMinutes ?? DEFAULT_READ_MINUTES
    ctx.emit('time_advanced', { minutes })
    ctx.emit('contract_read', { target: t.id, kind: offer ? 'offer' : 'contract' })
    if (ctx.has('body')) ctx.dispatch('modify_stamina', { delta: -5, reason: '細讀合約' })
    out.facts.push(`細讀了${t.title}`)
    out.facts.push(fullTextLine(t.title, all, hidden))
  },
}

// ---- 簽約 ----

const signConfirm = (ctx: ModuleContext, offer: Offer): ConfirmationDraft => {
  const { shown, folded } = visibleOf(ctx, offer.clauses, offer.party)
  const lines = shown.map((c) => describeClause(ctx, c, offer.clauses))
  // 簽下去當場要付的合計（簽約費、預付、押金）
  const upfront = upfrontOf(offer.clauses)
  if (upfront > 0 && ctx.has('economy')) lines.unshift(`簽約時一起付 ${money(ctx, upfront)}`)
  const old = replacedBy(ctx, offer)
  for (const c of old) lines.push(`取代${c.title}`)
  // 舊合約沒扣完的墊付併進這份（06 §6.9）
  for (const c of old) if (c.owed > 0) lines.push(`${c.title}沒扣完的墊付 ${money(ctx, c.owed)} 併進這份合約`)
  if (offer.positionTitle) lines.push(positionLine(ctx, offer))
  if (folded.length) lines.push(`還有 ${folded.length} 條附件沒細讀`)
  return { title: `簽下${nameOfParty(offer)}的${offer.title}`, summary: `和${nameOfParty(offer)}簽${offer.title}`, consequences: lines }
}

const renewConfirm = (ctx: ModuleContext, offer: Offer, c: Contract): ConfirmationDraft => ({
  title: `續租${offer.title}`,
  summary: `和${nameOfParty(offer)}續租${offer.title}`,
  consequences: [
    `租期延到${formatDay(ctx.world.calendar, renewedEnd(c))}`,
    ...ofType(c.clauses, 'rent').map((k) => `房租照舊 ${money(ctx, param(k, 'amount'))}`),
    '條件照原租約，不另收押金，也不用預付租金',
  ],
})

/** 同一方、同一個範本、還沒簽的那一份（不含續約） */
const openOffer = (ctx: ModuleContext, party: unknown, template: unknown): Offer | undefined =>
  stateOf(ctx).offers.find((o) => o.party === party && o.template === template && !o.renews)

/**
 * 查詢 contract.signDraft：簽下某一方某個範本的合約時的草稿（和 sign_contract 同一個標題）。
 * 給「正文寫主角簽了、還沒有邀約」的模組在送邀約之前用；已經有邀約就照那一份
 */
export function signDraft(ctx: ModuleContext, p: { template: string; party: string; partyName?: string; position?: string; positionTitle?: string; terms?: unknown }): ConfirmationDraft | null {
  const open = openOffer(ctx, p.party, p.template)
  if (open) return signConfirm(ctx, open)
  const t = templateOf(ctx.world, p.template)
  if (!t) return null
  const parties = partiesOf({ party: p.party, ...optional('partyName', p.partyName ?? ''), ...optional('position', p.position ?? ''), ...optional('positionTitle', p.positionTitle ?? '') })
  return signConfirm(ctx, { id: '', template: t.id, kind: t.kind, title: t.title, ...parties, at: ctx.state.time, expires: ctx.state.time, clauses: buildClauses(t, termsOf(p.terms)) })
}

/** 正文又送一次這一輪已經簽掉的那一份（例：另一個指令先簽了；寫 id、合約名稱或對方都算）：什麼都不做，不報錯 */
function signedNow(ctx: ModuleContext, cmd: Command): boolean {
  const ref = String(cmd.params.offer ?? '')
  return (
    cmd.source === 'extraction' &&
    ctx.state.events.some((e) => {
      if (e.turn !== ctx.state.turn || e.type !== 'contract_signed') return false
      const c = e.payload.contract as Contract
      return e.payload.offer === ref || [c.title, c.partyName, c.party].some((x) => !!x && sameName(x, ref)) || ref.includes(c.title)
    })
  )
}

const signContract: CommandHandler = {
  type: 'sign_contract',
  tier: 1,
  label: '簽約',
  description: '主角簽下一份合約邀約（玩家猶豫時標 ask）',
  // system：正文寫主角被錄用時，送邀約的模組接著送的（直接成立或出卡）。系統自己起頭的照重大決定拒絕
  sources: [...SIGN_SOURCES, 'system'],
  params: { offer: '邀約的 id 或名稱（見狀態區的「邀約」）' },
  validate(ctx, cmd) {
    // party、template：送邀約的模組接著要簽時用（那時還不知道邀約的 id）；換成 id，和玩家按的是同一個指令
    if (cmd.params.party !== undefined) {
      const o = openOffer(ctx, cmd.params.party, cmd.params.template)
      return o ? { ok: false, severity: 'clamp', reason: '', fixed: { ...cmd, params: { offer: o.id } } } : reject('沒有這份邀約')
    }
    const offer = findOffer(ctx, cmd.params.offer)
    if (!offer) return signedNow(ctx, cmd) ? { ok: true } : reject('沒有這份邀約')
    // 玩家這一輪打字拒絕過：正文又寫成簽了（同一份，或同一件重新開出來的）不算
    const same = (o: Offer) => (o.subject || offer.subject ? o.subject === offer.subject : o.party === offer.party && o.template === offer.template)
    if (cmd.source === 'extraction' && declinedOffers(ctx).some((o) => o.id === offer.id || same(o))) return reject('主角這一輪決定不簽')
    return offer.renews && !renewing(ctx, offer.renews) ? reject('原來的合約已經結束') : { ok: true }
  },
  plausibility(ctx, cmd) {
    const offer = findOffer(ctx, cmd.params.offer)
    // 續約不收簽約的錢
    if (!offer || offer.renews || !ctx.has('economy')) return { ok: true }
    const upfront = upfrontOf(offer.clauses)
    const have = ctx.query<number>('economy.balance') ?? 0
    return upfront > have ? reject(`錢不夠：簽約時要先付 ${money(ctx, upfront)}`) : { ok: true }
  },
  confirm: (ctx, cmd) => {
    const offer = findOffer(ctx, cmd.params.offer)
    if (!offer) return null
    const c = offer.renews ? renewing(ctx, offer.renews) : undefined
    const draft = c ? renewConfirm(ctx, offer, c) : signConfirm(ctx, offer)
    // 故事引起、主角還沒簽的（後續指令）：出卡讓玩家簽（ADR 0063）
    return cmd.parentCommandId === undefined ? draft : { ...draft, card: true, unanswered: `不回答也可以：${formatDay(ctx.world.calendar, offer.expires)}前都能在「合約」分頁簽` }
  },
  resolve(ctx, cmd, out) {
    const offer = findOffer(ctx, cmd.params.offer)
    if (!offer) return
    if (offer.renews) {
      const c = renewing(ctx, offer.renews)!
      const endsAt = renewedEnd(c)
      ctx.emit('contract_renewed', { id: c.id, endsAt, offer: offer.id })
      out.facts.push(`續租了${c.title}，租到${formatDay(ctx.world.calendar, endsAt)}`)
      return
    }
    const id = `ct${ctx.state.nextSeq}`
    const now = ctx.state.time
    const clauses = signClauses(offer.clauses, id, now, ctx.state.seed)
    const old = replacedBy(ctx, offer)
    const contract: Contract = {
      id,
      template: offer.template,
      kind: offer.kind,
      title: offer.title,
      ...partiesOf(offer),
      signedAt: now,
      status: 'active',
      clauses,
      owed: owedOf(clauses) + old.reduce((n, c) => n + c.owed, 0),
      breaches: [],
      ...(ctx.has('economy') && ofType(clauses, 'rent').length ? { expense: true as const } : {}),
    }
    // 換約：舊的先結束（rent 停、deposit 退，墊付併進新合約），再簽新的
    for (const c of old) endContract(ctx, c, 'replaced')
    ctx.emit('contract_signed', { contract, offer: offer.id, replaces: old.map((c) => c.id) })
    startEffects(ctx, contract)
    grantItems(ctx, contract)
    out.facts.push(`簽下${contract.title}`)
  },
}

/** 玩家這一輪打字（或按鈕）拒絕掉的邀約 */
export const declinedOffers = (ctx: ModuleContext): Offer[] =>
  ctx.state.events.flatMap((e) => (e.type === 'offer_declined' && e.turn === ctx.state.turn ? [e.payload.offer as Offer] : []))

const declineOffer: CommandHandler = {
  type: 'decline_offer',
  tier: 1,
  label: '拒絕邀約',
  description: '主角拒絕一份合約邀約',
  // system：打字說不去那個組織時，occupation 接著送
  sources: ['ui', 'intent', 'system'],
  params: { offer: '邀約的 id 或名稱（見狀態區的「邀約」）' },
  validate: (ctx, cmd) => (findOffer(ctx, cmd.params.offer) ? { ok: true } : reject('沒有這份邀約')),
  resolve(ctx, cmd, out) {
    const offer = findOffer(ctx, cmd.params.offer)!
    ctx.emit('offer_declined', { offer: structuredClone(offer) })
    out.facts.push(`拒絕了${nameOfParty(offer)}的${offer.title}`)
  },
}

// ---- 解約與對方終止 ----

const terminateConfirm = (ctx: ModuleContext, c: Contract): ConfirmationDraft => {
  const lines: string[] = []
  // 決定之前只列看得到的後果（INV-63）：沒細讀、沒見過的隱藏條款不列，只提醒可能還有；一旦解約就一切攤開、照條文結算
  const { shown, folded } = visibleOf(ctx, c.clauses, c.party)
  for (const k of ofType(shown, 'penalty')) lines.push(`要賠 ${money(ctx, param(k, 'amount'))}（第 ${k.number} 條）`)
  const debts = ofType(c.clauses, 'debt_offset')
  if (c.owed > 0 && (!debts.length || ofType(shown, 'debt_offset').length)) lines.push(`還沒扣完的墊付 ${money(ctx, c.owed)} 一次付清`)
  for (const k of ofType(shown, 'deposit')) lines.push(`押金 ${money(ctx, param(k, 'amount'))} 不退`)
  if (ofType(c.clauses, 'rent').length) lines.push('房租停止')
  if (folded.length) lines.push('可能還有你沒細讀的條款')
  return { title: `解除${c.title}`, summary: `和${nameOfParty(c)}解除${c.title}`, consequences: lines }
}

const terminateContract: CommandHandler = {
  type: 'terminate_contract',
  tier: 1,
  label: '解約',
  description: '主角自己解除一份生效中的合約（玩家猶豫時標 ask）',
  sources: [...SIGN_SOURCES],
  // 違約金、墊付由它扣：同一批把那筆寫成花費、把解約寫成收入的排在後面，才認得出是同一筆
  early: true,
  params: { contract: '合約的 id 或名稱（見狀態區的「合約」）' },
  validate: (ctx, cmd) => (findContract(ctx, cmd.params.contract) ? { ok: true } : reject('沒有這份合約')),
  confirm: (ctx, cmd) => {
    const c = findContract(ctx, cmd.params.contract)
    return c ? terminateConfirm(ctx, c) : null
  },
  resolve(ctx, cmd, out) {
    const c = findContract(ctx, cmd.params.contract)!
    endContract(ctx, c, 'player')
    out.facts.push(`解除了${c.title}`)
  },
}

const endContractCmd: CommandHandler = {
  type: 'end_contract',
  tier: 2,
  label: '合約終止',
  description: '對方終止了主角的合約（開除、趕走、到期）；主角自己解約不是這個，要玩家開口',
  sources: ['extraction', 'system', 'director'],
  params: { contract: '合約的 id 或名稱（見狀態區的「合約」）', note: '原因（可省略）' },
  validate: (ctx, cmd) => (findContract(ctx, cmd.params.contract) ? { ok: true } : reject('沒有這份合約')),
  resolve(ctx, cmd, out) {
    const c = findContract(ctx, cmd.params.contract)!
    const note = str(cmd.params.note, 120)
    endContract(ctx, c, 'party', note || undefined)
    out.facts.push(`${c.title}被對方終止${note ? `（${note}）` : ''}`)
  },
}

const noteBreach: CommandHandler = {
  type: 'note_breach',
  tier: 2,
  label: '違反條款',
  description: '主角做了違反合約條文的事（缺席、違規、拒絕條文要求的事）',
  sources: ['intent', 'extraction', 'system', 'director'],
  params: { contract: '合約的 id 或名稱（見狀態區的「合約」）', clause: '條款編號（例：6.3）', note: '違反了什麼（一句話）' },
  validate(ctx, cmd) {
    const c = findContract(ctx, cmd.params.contract)
    if (!c) return reject('沒有這份合約')
    const number = String(cmd.params.clause ?? '').trim()
    if (!c.clauses.some((k) => k.number === number)) return reject('沒有這一條')
    return str(cmd.params.note, 120) ? { ok: true } : reject('缺少說明')
  },
  resolve(ctx, cmd, out) {
    const c = findContract(ctx, cmd.params.contract)!
    const number = String(cmd.params.clause).trim()
    // 存當時的條文：之後條文改了，紀錄不會指到別條
    const e = ctx.emit('clause_breached', { contract: c.id, number, text: c.clauses.find((k) => k.number === number)!.text, note: str(cmd.params.note, 120), period: monthOf(ctx, ctx.state.time) })
    out.facts.push(breachText(ctx, e))
  },
}

// ---- 正文談成的協議（提案 A；ADR 0068）：只存條文、引擎不執行，錢與班表照各自的指令 ----

/** 條文最多幾條、一條幾個字、期限最長幾個月：擋失控輸出的安全網 */
const TERMS_MAX = 30
const TERM_MAX = 200
const MONTHS_MAX = 600

interface Who {
  party: string
  partyName: string
}

/** 對方：清單裡那一件的 id（工作、合約、欠款……）換成它的對象；認得是哪個人、哪個組織就記 id（邀約也是用這個） */
function partyOf(ctx: ModuleContext, raw: unknown): Who | undefined {
  const ref = str(raw)
  if (!ref) return undefined
  const known = ctx.gather<Standing[]>('standing').flatMap((c) => c.value as Standing[]).find((x) => x.id === ref)
  const name = known?.who ?? ref
  const person = ctx.query<{ id: string }[]>('core.people.find', name)?.[0]?.id
  if (person) return { party: person, partyName: ctx.query<string>('core.people.label', person) ?? name }
  const org = ctx.query<{ id: string; name: string } | null>('organization.get', name)
  if (org) return { party: org.id, partyName: org.name }
  // 寫了地點 id 的換成名稱（不讓 id 出現在畫面上）
  const shown = ctx.query<{ name?: string }>('core.space.find', name)?.name ?? name
  return { party: shown, partyName: shown }
}

const sameParty = (x: Parties, p: Who) => x.party === p.party || sameName(nameOfParty(x), p.partyName)
const titleArg = (v: unknown) => str(v).replace(/^《([^《》]*)》$|^「([^「」]*)」$/, '$1$2').trim()

/** 條文：字串清單（也收分行的一段字） */
function termsArg(v: unknown): string[] {
  const list: unknown[] = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/\n+/) : []
  const terms = list.flatMap((x) => str(x, TERM_MAX) || []).slice(0, TERMS_MAX)
  // 照清單抄回來的常帶著條號：每一條都是自己的順序時拿掉
  const numbered = terms.map((t, i) => new RegExp(`^${i + 1}(\\s+|[、)）]\\s*|[.．](?!\\d)\\s*)`).exec(t))
  return numbered.every((m) => m) ? terms.map((t, i) => t.slice(numbered[i]![0].length)) : terms
}

/** 期限幾個月；沒寫或看不懂是沒有期限 */
function monthsArg(v: unknown): number | undefined {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? Math.min(n, MONTHS_MAX) : undefined
}

/** 續約幾個月：renew 寫數字；寫 true 的照 months */
const renewArg = (p: Command['params']) => monthsArg(p.renew === true ? p.months : p.renew)

/** 到期的時刻：from 那一天起算幾個月（一個月 30 天） */
const endOf = (from: number, months: number) => (Math.floor(from / MINUTES_PER_DAY) + Math.max(1, Math.round(months * 30))) * MINUTES_PER_DAY

const storyClauses = (terms: string[]) => terms.map((text, i) => ({ number: String(i + 1), text, params: {}, hidden: false, read: true }))

/** 這一輪已經照邀約簽了這一方的 */
const signedWith = (ctx: ModuleContext, p: Who) =>
  ctx.state.events.some((e) => e.turn === ctx.state.turn && e.type === 'contract_signed' && (e.payload.contract as Contract).kind !== STORY_KIND && sameParty(e.payload.contract as Contract, p))

/** 續約後的到期日：還沒到期的從原到期日往後加（和租約的續租一樣），沒有期限的從現在起算 */
const storyRenewedEnd = (c: Contract, now: number, months: number) => endOf(Math.max(now, c.endsAt ?? 0), months)

/**
 * 正文說的是清單裡生效中的哪一張（怎麼簽的都算）：同一方而且同名；party 寫合約 id 時就是那一張，
 * 正文談成的那種還要同名或在續約，免得另一份協議蓋掉它
 */
function cardOf(ctx: ModuleContext, params: Command['params']): Contract | undefined {
  const title = titleArg(params.title)
  const ref = str(params.party)
  const byId = activeContracts(ctx).find((c) => c.id === ref)
  if (byId && (byId.kind !== STORY_KIND || sameName(byId.title, title) || renewArg(params))) return byId
  const p = partyOf(ctx, ref)
  return p && activeContracts(ctx).find((c) => sameParty(c, p) && sameName(c.title, title))
}

/** 新的一張和同一方的哪一張可能是同一份（ADR 0068 的 maybeSame）：最近的正文協議，沒有才看別的 */
function likeOf(ctx: ModuleContext, p: Who) {
  const others = activeContracts(ctx).filter((c) => sameParty(c, p))
  const like = others.filter((c) => c.kind === STORY_KIND).at(-1) ?? others.at(-1)
  if (!like) return {}
  const signed = ctx.state.events.find((e) => e.type === 'contract_signed' && (e.payload.contract as Contract).id === like.id)
  const when = !signed ? '' : signed.turn === ctx.state.turn ? '這一輪的' : `第 ${signed.turn} 輪的`
  return { like: like.id, maybeSame: signed?.id ?? like.id, maybeSameWas: `${when}「${like.title}」` }
}

const noteContract: CommandHandler = {
  type: 'note_contract',
  tier: 1,
  label: '簽下協議',
  description: '正文寫主角簽下邀約以外的協議（只存條文，不扣款）',
  sources: ['extraction'],
  // 用法寫在合約的萃取說明裡
  unlisted: true,
  params: { party: '對方（或那張合約的 id）', title: '協議名稱', terms: '條文（一條一句的清單）', months: '期限幾個月（可省略）', renew: '續約：再幾個月（可省略）' },
  validate(ctx, cmd) {
    const p = partyOf(ctx, cmd.params.party)
    if (!p) return reject('缺少簽約的對方')
    if (!titleArg(cmd.params.title)) return reject('缺少協議名稱')
    const card = cardOf(ctx, cmd.params)
    // 照邀約簽的已經在清單上，不多開一張
    if (card) return card.kind === STORY_KIND ? { ok: true } : moot('這一份已經在合約清單上')
    if (signedWith(ctx, p)) return moot('和對方的合約這一輪已經簽好了')
    if (declinedOffers(ctx).some((o) => sameParty(o, p))) return reject('主角這一輪決定不簽')
    // 有邀約的照邀約簽（條件與要付的錢在那一份上）
    return stateOf(ctx).offers.some((o) => sameParty(o, p)) ? reject(`${p.partyName}的邀約還沒簽，要在邀約上簽`) : { ok: true }
  },
  // 第一次簽與續約是主角的重大決定（正文寫的照記、通知、同一件只記一次）；換條文不是
  confirm: (ctx, cmd) => {
    const card = cardOf(ctx, cmd.params)
    if (card) {
      const months = renewArg(cmd.params)
      return months ? { title: `續約${nameOfParty(card)}的${card.title}`, summary: `和${nameOfParty(card)}續約${card.title}`, consequences: [`到${formatDay(ctx.world.calendar, storyRenewedEnd(card, ctx.state.time, months))}`] } : null
    }
    const p = partyOf(ctx, cmd.params.party)
    if (!p) return null
    const title = titleArg(cmd.params.title)
    return { title: `簽下${p.partyName}的${title}`, summary: `和${p.partyName}簽${title}`, consequences: termsArg(cmd.params.terms) }
  },
  resolve(ctx, cmd, out) {
    const terms = termsArg(cmd.params.terms)
    const renew = renewArg(cmd.params)
    const card = cardOf(ctx, cmd.params)
    if (card) {
      // 沒寫的照舊：正文只是又提到，不洗掉條文；沒說續約的，期限不變
      const clauses = terms.length ? storyClauses(terms) : card.clauses
      const endsAt = renew ? storyRenewedEnd(card, ctx.state.time, renew) : card.endsAt
      const renewed = endsAt !== card.endsAt // 先算好：emit 之後 card 就是改過的
      if (!renewed && clauses.map((c) => c.text).join('\n') === card.clauses.map((c) => c.text).join('\n')) return
      ctx.emit('contract_revised', { id: card.id, title: card.title, clauses: structuredClone(clauses), ...(endsAt !== undefined ? { endsAt } : {}), ...(renewed ? { renewed: true, partyName: nameOfParty(card) } : {}) })
      out.facts.push(renewed ? `續約了${card.title}，到${formatDay(ctx.world.calendar, endsAt!)}` : `${card.title}的條文改了`)
      return
    }
    const p = partyOf(ctx, cmd.params.party)!
    const title = titleArg(cmd.params.title)
    const months = monthsArg(cmd.params.months) ?? renew
    const contract: Contract = {
      id: `ct${ctx.state.nextSeq}`,
      template: '',
      kind: STORY_KIND,
      title,
      ...p,
      signedAt: ctx.state.time,
      status: 'active',
      ...(months ? { endsAt: endOf(ctx.state.time, months) } : {}),
      clauses: storyClauses(terms),
      owed: 0,
      breaches: [],
    }
    ctx.emit('contract_signed', { contract, offer: '', replaces: [], ...likeOf(ctx, p) })
    out.facts.push(`簽下${title}`)
  },
}

export const contractCommands: CommandHandler[] = [offerContract, askContract, readContract, signContract, declineOffer, terminateContract, endContractCmd, noteBreach, noteContract]

