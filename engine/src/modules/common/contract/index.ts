// contract：合約系統（06 章 §6；08 章 §5.4–5.5；01 章 §3.6；ADR 0042 §2、§5、§6；決定 D6–D9；工單 M5-contract）。題材模組：範本都在世界包資料，預設沒有範本。
//
// - 所有合約都從邀約來（D6）：邀約有期限，可以細讀（花時間，攤開附件）、簽字（重大決定）、拒絕；拒絕與過期沒有引擎的後果。
//   例外：正文談成、沒有邀約的協議由萃取用 note_contract 記（kind story、沒有範本）：只存條文、引擎不執行，同一方只有一張（06 章 §6.10）。
// - 櫃台（desks）：玩家在指定的地點可以自己要一份邀約（ask_contract、地點動作）；範本的 grants 在簽約時發物品、結束收回。
// - 參數、隱藏與否在邀約時定下，發作的日子在簽約時定下（INV-62）；之後世界資料或組織文化改變不影響已提出的邀約與已簽的合約。
// - 引擎執行的條款（D7）：分成（shiftTerms）、每月時數、保底、墊付扣款、違約金、一次付清、預付租金與鎖住的月租、押金；其他都是敘事條款（照樣顯示、可以設幾天後發作）。
//   不做議約、合約期限、附件、行事曆排班、自動罰款或自動解約（D7、D8）。
// - 看得到的條款（INV-63）：隱藏的條款沒細讀、沒見過（貢獻點 contractInsight）、還沒發作時，不進介面、prompt、確認卡，只寫「還有 N 條附件沒細讀」。主角自己解約時一切攤開。
// - 簽約與解約是重大決定（INV-61）；對方終止（end_contract）不是。限制靠提示詞，程式只做結構檢查。
// - 不認得組織、住處、職業：只認得 party、subject、position 這些字串，與 shift_worked 的 payload（contract、minutes、pay）。
//   contract_signed.contract 與 contract_ended.contract 是完整的 Contract 複本，組織與住處模組訂閱它。
// - 查詢：contract.contracts、contract.get、contract.offers、contract.offer、contract.view、contract.active、contract.preview、contract.signDues。
// - 貢獻：shiftTerms（occupation 收集）、standing（生效中的合約；ADR 0068）、heldMoney（economy 收集）；收集：contractInsight（參數 party；值 { why }）。

import type { Command, GameModule } from '../../../kernel'
import { MINUTES_PER_DAY } from '../../../kernel'
import { contractCommands, declinedOffers, signDraft } from './commands'
import { contractDataProblems, startOf, templateOf } from './data'
import { deskActions, deskLine } from './desks'
import { contractEvents } from './events'
import { EXTRACTION_TEXT, INTENT_TEXT, STORY_TEXT, panelSections, previewOf, stateLines, statusItems, viewOf } from './present'
import { activeContracts, buildClauses, findContract, findOffer, money, monthlyOf, nameOfParty, renewableOf, signClauses, signDues, signParts, signSums, stateOf, ofType, param, sumsOf, totalOf, DEFAULT_TERMS } from './rules'
import { contractSubscriptions, contractTicks } from './ticks'
import { CONTRACT_ID, SHIFT_TERMS_POINT, STORY_KIND, type Contract, type ContractState, type Offer } from './types'

export { CONTRACT_ID, INSIGHT_POINT, SHIFT_TERMS_POINT } from './types'
export type { Amount, Clause, ClauseDef, ClauseView, Contract, ContractData, ContractDesk, ContractPreview, ContractStart, ContractState, ContractTemplate, ContractView, Offer, OfferClause } from './types'

const copy = <T>(x: T): T => structuredClone(x)

/** 開局的合約：tilt 0.5、透明度 100、signedAt 是開局時間，照樣定下觸發日子；不扣錢、不加支出 */
function initState(world: Parameters<NonNullable<GameModule['initState']>>[0], state: Parameters<NonNullable<GameModule['initState']>>[1]): ContractState {
  const contracts: Contract[] = []
  for (const s of startOf(world).contracts) {
    const t = templateOf(world, s.template)
    if (!t) continue
    const clauses = signClauses(buildClauses(t, DEFAULT_TERMS), s.id, state.time, state.seed)
    contracts.push({
      id: s.id,
      template: t.id,
      kind: t.kind,
      title: t.title,
      party: s.party,
      ...(s.partyName ? { partyName: s.partyName } : {}),
      ...(s.subject ? { subject: s.subject } : {}),
      ...(s.position ? { position: s.position } : {}),
      ...(s.positionTitle ? { positionTitle: s.positionTitle } : {}),
      signedAt: state.time,
      status: 'active',
      // 「剩 N 天」：第 N+1 天的開頭到期（開局那一天算第 1 天）
      ...(s.termDays ? { endsAt: (Math.floor(state.time / MINUTES_PER_DAY) + s.termDays) * MINUTES_PER_DAY, termDays: s.termDays } : {}),
      clauses,
      owed: clauses.reduce((n, c) => (c.type === 'debt_offset' ? n + Math.max(0, Math.round(c.params.total ?? 0)) : n), 0),
      breaches: [],
    })
  }
  return { contracts, offers: [], progress: {} }
}

export const contractModule: GameModule<ContractState> = {
  id: CONTRACT_ID,
  extractionGroup: 'deals',
  name: '合約',
  tier: 'common',
  chapter: '06 章 §6',

  initState,
  checkData: contractDataProblems,
  events: contractEvents,
  commands: contractCommands,
  ticks: contractTicks,
  subscribe: contractSubscriptions,
  actions: deskActions,

  contributes: {
    /** 生效中的合約（ADR 0068）：正文回頭提到時不再記一次 */
    standing: (ctx) =>
      activeContracts(ctx).map((c) => {
        const rent = monthlyOf(c.clauses)
        return { id: c.id, what: c.title, who: nameOfParty(c), ...(rent > 0 ? { amount: `每月 ${money(ctx, rent)}` } : {}) }
      }),
    /** 分成：job.contract 是這份生效中的合約，且有 revenue_share 條款 */
    [SHIFT_TERMS_POINT](ctx, job) {
      const id = (job as { contract?: unknown } | null)?.contract
      const c = typeof id === 'string' ? activeContracts(ctx).find((x) => x.id === id) : undefined
      const k = c?.clauses.find((x) => x.type === 'revenue_share')
      if (!c || !k || !Number.isFinite(k.params.share)) return null
      return { share: k.params.share, why: `${c.title}第 ${k.number} 條` }
    },
    /**
     * economy 收集：還沒決定或剛說不要的簽約、解約會扣多少、付給誰。cards 是確認卡上的指令；玩家打字拒絕的邀約另外照事件認
     */
    heldMoney(ctx, cards) {
      const signing = (o: Offer | undefined, refused: boolean, event?: string) => (o ? [{ amounts: signSums(o), total: totalOf(signParts(o)), to: nameOfParty(o), what: o.title, parts: signDues(o).map((d) => d.what), refused, event }] : [])
      const onCards = (cards as { command: Command; refused: boolean; event?: string }[]).flatMap(({ command: { type, params }, refused, event }) => {
        if (type === 'sign_contract') return signing(findOffer(ctx, params.offer), refused, event)
        const c = type === 'terminate_contract' ? findContract(ctx, params.contract) : undefined
        if (!c) return []
        const parts = [...ofType(c.clauses, 'penalty').map((k) => param(k, 'amount')), c.owed]
        return [{ amounts: sumsOf(parts), total: totalOf(parts), to: nameOfParty(c), what: c.title, parts: ['違約金', '墊付款'], refused, event }]
      })
      const turnedDown = ctx.state.events.flatMap((e) => (e.type === 'offer_declined' && e.turn === ctx.state.turn ? signing(e.payload.offer as Offer, true, e.id) : []))
      return [...onCards, ...turnedDown]
    },
  },

  queries: {
    /** ({ template, party, … }) → 簽下那一份的草稿（和 sign_contract 同一個標題）或 null */
    signDraft: (ctx, p) => signDraft(ctx, p as Parameters<typeof signDraft>[1]),
    /** 生效中的合約（複本） */
    contracts: (ctx) => copy(activeContracts(ctx)),
    /** 任一份合約（含已結束；id 或名稱，名稱只找生效中的）；沒有時 null */
    get: (ctx, ref) => {
      const c = findContract(ctx, ref, true)
      return c ? copy(c) : null
    },
    offers: (ctx) => copy(stateOf(ctx).offers),
    /** 還沒簽的邀約簽下去會扣的錢（簽約費、預付、押金）與它們的合計：經濟用來認「正文寫付了」的那一筆 */
    /** 還沒簽的邀約要付給誰、付多少：正文寫成簽字前就付了的那一筆，經濟照對象與金額認 */
    signDues: (ctx) => stateOf(ctx).offers.flatMap((o) => (o.renews ? [] : [{ to: nameOfParty(o), parts: signDues(o), total: totalOf(signParts(o)) }])),
    /** (標的) → 快到期、可以續的合約（複本）；沒有時 null */
    renewable: (ctx, subject) => {
      const c = renewableOf(ctx, String(subject))
      return c ? copy(c) : null
    },
    offer: (ctx, ref): Offer | null => {
      const o = findOffer(ctx, ref)
      return o ? copy(o) : null
    },
    view: (ctx, ref) => viewOf(ctx, ref),
    /** 這一方生效中的合約（複本） */
    active: (ctx, party, kind) => copy(activeContracts(ctx).filter((c) => c.party === party && (kind === undefined || c.kind === kind))),
    preview: (ctx, template, terms) => previewOf(ctx, template, terms),
  },

  prompt: [
    { id: 'contract.state', title: '合約', tasks: ['narration'], placement: 'state', order: 30, render: (ctx) => stateLines(ctx, false).join('\n') || null },
    { id: 'contract.state.ids', title: '合約', tasks: ['intent', 'extraction'], placement: 'state', order: 30, render: (ctx) => stateLines(ctx, true).join('\n') || null },
    { id: 'contract.extraction.story', group: 'deals', title: '已記下的協議', tasks: ['extraction'], placement: 'state', order: 31, render: (ctx) => (activeContracts(ctx).some((c) => c.kind === STORY_KIND) ? STORY_TEXT : null) },
    { id: 'contract.desks', title: '合約', tasks: ['intent'], placement: 'state', order: 31, render: deskLine },
    {
      id: 'contract.intent',
      title: '合約',
      tasks: ['intent'],
      placement: 'setting',
      order: 45,
      render: (ctx) => (stateOf(ctx).offers.length || activeContracts(ctx).length ? INTENT_TEXT : null),
    },
  ],

  extraction: [{ id: 'contract', segment: 'events', text: EXTRACTION_TEXT }],

  // 分頁（ADR 0035）：合約與（之後的）住處都放「合約」；同 id 以先載入的為準
  tabs: [{ id: 'contracts', title: '合約', icon: 'file', order: 28 }],

  status: [{ id: 'contract', title: '合約', icon: 'file', order: 28, tab: 'contracts', panel: 'contract.list', render: statusItems }],

  // 角標：等主角回覆的邀約
  panels: [{ id: 'contract.list', title: '合約', icon: 'file', order: 28, tab: 'contracts', render: (ctx) => panelSections(ctx), badge: (ctx) => stateOf(ctx).offers.length }],
}
