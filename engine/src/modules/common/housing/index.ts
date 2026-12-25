// housing：主角的住處（04 章 §4.2、§6.4–6.5、§9；06 章 §6.5、§6.8；07 章 §2.2；ADR 0042 §8；決定 D10；工單 M5-housing）。
//
// - 住處和租約綁在一起：看房（ask_lease）只是請 contract 送一份租約的邀約；簽約（contract_signed）才搬入、租約結束（contract_ended）才搬出。
//   房租、押金、先付的錢都是租約的條款，由 contract 做；這裡不扣錢、不加房租。
// - 搬入：成了住處（moved_in）、建立範本寫的容器、發卡（ref 是合約 id）。
// - 搬出：租約結束只是不再是住處，東西先留在舊家。主角真的搬（collect_belongings）或過了 MOVE_OUT_DAYS 天才併到現在住處的第一個容器，
//   這時才收回這份合約發過的物品（卡），所以留著東西的舊家一直進得去。舊家沒有東西時當場收回。
// - 主角可以同時有好幾個住處；最後一個住處不能自己退租（INV-69，合理性規則）；對方終止不擋（主角可以被趕出去）。
// - 不做室友、隱私、房況、搬家費、找房的搜尋（決定 D10）、設備欄（決定 D11）：交給描述。
// - 限制靠提示詞，程式只做結構檢查；搬入、退租跟著簽約與解約走（contract；正文寫主角做了也照記，ADR 0068）。
// - 故事裡的房子（ADR 0064、INV-128）：世界資料有 modules.housing.story 時，萃取用 note_lease 記下房東開的條件，只送出一份「一般租約」的邀約
//   （金額照正文，不做行情判斷）；玩家簽了才照現有的路扣錢、搬進去。出租清單上的地方照資料的條件，世界資料裡不出租的照舊租不到。
// - 貢獻：staminaRecovery（body 收集；住處的睡眠品質）、placeNote、placeFeatures（core.space 收集）。
// 不 import 其他模組：只用查詢（core.space.find / within、core.people.find / label / isProtagonist、core.turn.mentions、contract.*、inventory.*、
// economy.format）與事件（contract_signed、contract_ended、bill_overdue）、後續指令（create_location、note_lease、offer_contract、add_container、
// remove_container、grant_item、revoke_item）。

import type { ActionDef, GameModule, ModuleContext, PanelRow, PanelSection, ValidationResult } from '../../../kernel'
import { clipText, echo, formatDay, looksLikeId, MINUTES_PER_DAY, spaceAfter } from '../../../kernel'
import { dataOf, housingDataProblems, startHomes } from './data'
import { DEFAULT_LANDLORD, HOUSING_ID, MOVE_OUT_DAYS, type HousingPlace, type HousingState, type Leftover } from './types'

export { HOUSING_ID } from './types'
export type { HousingData, HousingPlace, HousingStart, HousingState, Leftover } from './types'

// ---- 小工具 ----

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const copy = <T>(x: T): T => structuredClone(x)
const reject = (reason: string): ValidationResult => ({ ok: false, severity: 'reject', reason })

const emptyState = (): HousingState => ({ homes: [] })
const stateOf = (ctx: ModuleContext): HousingState => ctx.slice<HousingState>(HOUSING_ID) ?? emptyState()
const slice = (state: { modules: Record<string, unknown> }) => state.modules[HOUSING_ID] as HousingState

const homesOf = (ctx: ModuleContext): string[] => stateOf(ctx).homes.map((h) => h.place)
const leftoversOf = (ctx: ModuleContext): Leftover[] => stateOf(ctx).leftovers ?? []
const within = (ctx: ModuleContext, loc: string, area: string) => ctx.query<boolean>('core.space.within', loc, area) === true
const isHome = (ctx: ModuleContext, loc: string) => homesOf(ctx).some((h) => within(ctx, loc, h))
const listing = (ctx: ModuleContext, loc: string): HousingPlace | null => dataOf(ctx.world).places[loc] ?? null
const placeName = (ctx: ModuleContext, id: string) => ctx.query<{ name: string }>('core.space.find', id)?.name ?? id

/** 遊戲裡建的地點（不在世界資料裡） */
const madeInGame = (ctx: ModuleContext, id: string) => !ctx.world.locations[id] && ctx.query<{ id: string }>('core.space.find', id)?.id === id

/** 搬進去時用的資料：出租清單上的；清單沒有、而且是遊戲裡建的地點時照 story 組一份（ADR 0064） */
function placeOf(ctx: ModuleContext, id: string): HousingPlace | null {
  const listed = listing(ctx, id)
  if (listed) return listed
  const story = dataOf(ctx.world).story
  if (!story || !madeInGame(ctx, id)) return null
  const name = spaceAfter(placeName(ctx, id))
  const card = story.cards?.find((c) => within(ctx, id, c.in))?.card
  return { lease: story.lease, containers: (story.containers ?? []).map((c) => ({ kind: c.kind, name: c.name.split('{place}').join(name) })), ...(card ? { card } : {}) }
}

const commas = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
const money = (ctx: ModuleContext, n: number): string => (ctx.has('economy') ? ctx.query<string>('economy.format', n) : undefined) ?? `${commas(n)} 元`

interface Preview {
  monthly: number
  upfront: number
  clauses: ClauseNumbers[]
}
interface ClauseNumbers {
  type?: string
  params: Record<string, number>
}
const previewOf = (ctx: ModuleContext, lease: string): Preview | null => (ctx.has('contract') ? (ctx.query<Preview | null>('contract.preview', lease) ?? null) : null)

/** 這個地點的住處租約（生效中、kind 是 lease、標的是這裡） */
const leasesOf = (ctx: ModuleContext, place: string) =>
  ctx.has('contract') ? (ctx.query<LeaseView[]>('contract.contracts') ?? []).filter((c) => c.kind === 'lease' && c.subject === place) : []

interface LeaseView {
  id: string
  title: string
  kind: string
  subject?: string
  clauses: { type?: string; params: Record<string, number> }[]
}

const monthlyOf = (c: LeaseView) => c.clauses.filter((k) => k.type === 'rent').reduce((n, k) => n + (Number.isFinite(k.params.amount) ? k.params.amount! : 0), 0)

/** 地點的參數：id 或名稱；省略時是目前地點 */
function targetOf(ctx: ModuleContext, params: Record<string, unknown>): { id: string; name: string } | null {
  const ref = str(params.place)
  if (!ref) return { id: ctx.state.locationId, name: placeName(ctx, ctx.state.locationId) }
  const def = ctx.query<{ id: string; name: string }>('core.space.find', ref)
  return def ? { id: def.id, name: def.name } : null
}

/** 住處的租約快到期、可以續的那一份（contract 判斷） */
interface Renewable {
  id: string
  template: string
  party: string
  partyName?: string
  endsAt: number
}
const renewableAt = (ctx: ModuleContext, place: string): Renewable | null => (ctx.has('contract') && homesOf(ctx).includes(place) ? (ctx.query<Renewable | null>('contract.renewable', place) ?? null) : null)

/** 看房的對象：目前地點出租、還不是住處、還沒有這裡的邀約；住處的租約快到期時是續租 */
function rentable(ctx: ModuleContext): { id: string; data: HousingPlace; renew?: Renewable } | null {
  const id = ctx.state.locationId
  const data = listing(ctx, id)
  if (!data) return null
  if (homesOf(ctx).includes(id)) {
    const renew = renewableAt(ctx, id)
    return renew ? { id, data, renew } : null
  }
  const offers = ctx.has('contract') ? (ctx.query<{ subject?: string }[]>('contract.offers') ?? []) : []
  return offers.some((o) => o.subject === id) ? null : { id, data }
}

// ---- 邀約 ----

interface OfferView {
  template: string
  subject?: string
  renews?: string
  party: string
  partyName?: string
  clauses: ClauseNumbers[]
}
/** 這個地點還沒回覆的租約邀約（續約的不算） */
const offersFor = (ctx: ModuleContext, place: string) =>
  ctx.has('contract') ? (ctx.query<OfferView[]>('contract.offers') ?? []).filter((o) => o.subject === place && !o.renews) : []

/** 出租清單上的地方：送它原本的邀約 */
function offerListed(ctx: ModuleContext, id: string) {
  const data = listing(ctx, id)!
  const landlord = data.landlord ?? DEFAULT_LANDLORD
  // landlord 是人物 id 或名稱；世界包沒有這個人物（例：玩家停用了他）時寫「房東」，不露出 id
  const partyName = ctx.query<string>('core.people.label', landlord) ?? (looksLikeId(landlord) ? DEFAULT_LANDLORD : landlord)
  ctx.dispatch('offer_contract', { template: data.lease, party: landlord, partyName, subject: id })
}

/** 正文寫的房東或仲介：認得的人用他的 id 與名字，不認得的照寫的稱呼；沒寫是「房東」 */
function landlordOf(ctx: ModuleContext, raw: unknown): { party: string; partyName: string } {
  const name = clipText(str(raw), 60)
  const other = name && !ctx.query<boolean>('core.people.isProtagonist', name) ? name : ''
  const found = other ? ctx.query<{ id: string; name: string }[]>('core.people.find', other)?.[0] : undefined
  if (found) return { party: found.id, partyName: ctx.query<string>('core.people.label', found.id) ?? found.name }
  const written = other && !looksLikeId(other) ? other : DEFAULT_LANDLORD
  return { party: written, partyName: written }
}

interface LeaseTerms {
  rent: number
  deposit: number
  prepay: number
}
const blank = (v: unknown) => v === undefined || v === null || v === ''
const whole = (v: unknown, min: number): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min

/** note_lease 的數字（只看結構，不看行情）：沒寫押金是一個月房租、沒寫先付是 1 個月；看不懂時 null */
function leaseTerms(p: Record<string, unknown>): LeaseTerms | null {
  if (!whole(p.rent, 1)) return null
  const deposit = blank(p.deposit) ? p.rent : p.deposit
  const prepay = blank(p.prepay) ? 1 : p.prepay
  return whole(deposit, 0) && whole(prepay, 0) ? { rent: p.rent, deposit, prepay } : null
}

/** 邀約上的數字和這次講的一樣嗎（只比範本本來就有的條款與參數） */
function sameTerms(ctx: ModuleContext, offer: OfferView, template: string, terms: LeaseTerms): boolean {
  const defs = previewOf(ctx, template)?.clauses ?? []
  const has = (type: string, key: string) => defs.some((c) => c.type === type && key in c.params)
  const num = (type: string, key: string) => offer.clauses.find((c) => c.type === type)?.params[key] ?? 0
  return (
    num('rent', 'amount') === terms.rent &&
    (!has('rent', 'prepay') || num('rent', 'prepay') === terms.prepay) &&
    (!has('deposit', 'amount') || num('deposit', 'amount') === terms.deposit)
  )
}

// ---- 舊家的東西 ----

const containersOf = (ctx: ModuleContext) => (ctx.has('inventory') ? (ctx.query<{ id: string; location?: string }[]>('inventory.containers') ?? []) : [])

/** 這個地點的容器裡有沒有東西 */
function stuffAt(ctx: ModuleContext, place: string): boolean {
  if (!ctx.has('inventory')) return false
  const mine = new Set(containersOf(ctx).flatMap((x) => (x.location === place ? [x.id] : [])))
  return (ctx.query<{ container: string }[]>('inventory.items') ?? []).some((i) => mine.has(i.container))
}

/** 舊家的東西併到哪個容器：舊家以外第一個住處的第一個容器；沒有是 null */
function roomFor(ctx: ModuleContext, place: string): { home: string; container: string } | null {
  const all = containersOf(ctx)
  for (const home of homesOf(ctx)) {
    const box = home === place ? undefined : all.find((x) => x.location === home)
    if (box) return { home, container: box.id }
  }
  return null
}

/** 拿掉舊家的容器（裡面的東西併過去）、收回這份租約發的卡 */
function vacate(ctx: ModuleContext, place: string, contract: string, into: string | undefined) {
  if (!ctx.has('inventory')) return
  if (into) for (const x of containersOf(ctx).filter((x) => x.location === place)) ctx.dispatch('remove_container', { id: x.id, into, quiet: true })
  const items = ctx.query<{ ref?: string }[]>('inventory.items') ?? []
  if (contract && items.some((i) => i.ref === contract)) ctx.dispatch('revoke_item', { ref: contract })
}

/** 還沒搬的東西搬出來（主角搬、或到期自動搬）；沒有住處可放就帶在身上 */
function clearOut(ctx: ModuleContext, left: Leftover, auto: boolean) {
  const room = roomFor(ctx, left.place)
  ctx.emit('belongings_moved', { place: left.place, auto, had: stuffAt(ctx, left.place), ...(room ? { to: room.home } : {}) })
  vacate(ctx, left.place, left.contract, room?.container ?? 'carried')
}

/** 沒去搬的話什麼時候搬：有地方放才到期自動搬 */
const movesWhen = (ctx: ModuleContext, place: string, due: number) => (roomFor(ctx, place) ? `${formatDay(ctx.world.calendar, due)}起自動搬到現在的住處` : '有了住處才會自動搬過去')

const leftText = (ctx: ModuleContext) =>
  leftoversOf(ctx)
    .map((l) => `${placeName(ctx, l.place)}的東西還沒搬走（${movesWhen(ctx, l.place, l.due)}）`)
    .join('；')

// ---- 事件 ----

const events: GameModule<HousingState>['events'] = {
  moved_in: {
    reduce(state, e) {
      const s = slice(state)
      const place = String(e.payload.place)
      if (!s.homes.some((h) => h.place === place)) s.homes = [...s.homes, { place, since: e.at }]
      // 又租回來：那裡的東西不用搬了
      if (s.leftovers) s.leftovers = s.leftovers.filter((l) => l.place !== place)
    },
    summary: (e, ctx) => `${placeName(ctx, String(e.payload.place))}成了主角的住處`,
    icon: 'home',
    importance: 3,
    undo: true,
  },
  /** { place, contract, reason, due? }：有 due 表示東西還留在那裡 */
  moved_out: {
    reduce(state, e) {
      const s = slice(state)
      const place = String(e.payload.place)
      s.homes = s.homes.filter((h) => h.place !== place)
      if (typeof e.payload.due === 'number') s.leftovers = [...(s.leftovers ?? []).filter((l) => l.place !== place), { place, contract: String(e.payload.contract), due: e.payload.due }]
    },
    summary(e, ctx) {
      const left = `搬離了${placeName(ctx, String(e.payload.place))}`
      if (typeof e.payload.due !== 'number') return left
      return `${left}，東西還沒搬（${movesWhen(ctx, String(e.payload.place), e.payload.due)}）`
    },
    icon: 'home',
    undo: true,
  },
  /** { place, auto, had, to? }：舊家的東西搬出來了 */
  belongings_moved: {
    reduce(state, e) {
      const s = slice(state)
      s.leftovers = (s.leftovers ?? []).filter((l) => l.place !== e.payload.place)
    },
    summary(e, ctx) {
      // 東西早就拿光了：只是收尾，不用說。幾個容器併過去也只寫這一行
      if (!e.payload.had) return null
      const from = placeName(ctx, String(e.payload.place))
      const to = typeof e.payload.to === 'string' ? `搬到了${placeName(ctx, e.payload.to)}` : '帶在身上了'
      return `${e.payload.auto ? '過了搬走的日子，' : ''}${from}的東西${to}`
    },
    icon: 'home',
    undo: true,
  },
}

// ---- 指令 ----

const commands: GameModule<HousingState>['commands'] = [
  {
    // 記法由有東西沒搬時的片段說明；退租那一輪的意圖解析看不到它
    type: 'collect_belongings',
    tier: 1,
    label: '搬走舊家的東西',
    description: '主角把退掉的住處裡還沒搬的東西搬到現在的住處',
    sources: ['ui', 'intent', 'extraction'],
    unlisted: true,
    params: {},
    validate: (ctx) => (leftoversOf(ctx).length ? { ok: true } : reject('舊家沒有要搬的東西')),
    resolve(ctx, _cmd, out) {
      for (const left of leftoversOf(ctx)) {
        out.facts.push(`搬走了${placeName(ctx, left.place)}的東西`)
        clearOut(ctx, left, false)
      }
    },
  },
  {
    type: 'ask_lease',
    tier: 1,
    label: '看房',
    description: '主角看一個出租的地方（結果是一份租約的邀約；簽約才搬進去）',
    sources: ['ui', 'intent'],
    params: { place: '地點的 id 或名稱（省略：目前地點）' },
    validate(ctx, cmd) {
      const story = dataOf(ctx.world).story
      const t = targetOf(ctx, cmd.params)
      // 名單上沒有的地方（仲介口中的房子）：有 story 的世界讓正文講條件
      if (!t) return story && !looksLikeId(str(cmd.params.place)) ? { ok: true } : reject('這裡不出租')
      const fromStory = !!story && !listing(ctx, t.id) && !ctx.world.locations[t.id]
      if (!listing(ctx, t.id) && !fromStory) return reject('這裡不出租')
      if (homesOf(ctx).includes(t.id) && !renewableAt(ctx, t.id)) {
        const pending = ctx.has('contract') && (ctx.query<{ subject?: string; renews?: string }[]>('contract.offers') ?? []).some((o) => o.renews && o.subject === t.id)
        return reject(pending ? '已經有續租的邀約' : '這裡已經是主角的住處')
      }
      return fromStory && offersFor(ctx, t.id).length ? reject('已經有這份邀約') : { ok: true }
    },
    resolve(ctx, cmd, out) {
      const t = targetOf(ctx, cmd.params)
      const renew = t && renewableAt(ctx, t.id)
      if (t && renew) {
        ctx.dispatch('offer_contract', { template: renew.template, party: renew.party, renews: renew.id })
        out.facts.push(`向${renew.partyName ?? renew.party}問了續租${t.name}`)
        return
      }
      if (!t || !listing(ctx, t.id)) {
        const asked = `問了${spaceAfter(t?.name ?? echo(str(cmd.params.place)))}的租約`
        out.facts.push(asked)
        out.hooks.push({ ai: `${asked}；對方願不願意租、月租多少、押金多少、先付幾個月，由正文寫清楚`, player: asked })
        return
      }
      offerListed(ctx, t.id)
      out.facts.push(`看了${t.name}`)
    },
  },
  {
    // 正文裡房東開的條件（ADR 0064）：只送出邀約，不扣錢、不搬家。看得見的那一行由 offer_made 給
    type: 'note_lease',
    tier: 2,
    // 邀約先出來：同一批把押金寫成 spend 的，經濟才認得是簽約時扣的那一筆
    early: true,
    label: '房東開的條件',
    description: '正文裡房東、仲介願意把某一間租給主角、講了條件（只送出租約的邀約；主角簽了才扣錢、才搬進去）',
    sources: ['extraction', 'system'],
    // 記法由狀態片段 housing.lease 說明（只在提到租屋時出現）
    unlisted: true,
    params: { place: '哪一間（地點 id 或名稱；省略：目前地點）', inside: '在哪個地點裡面（地點 id）', rent: '每月房租', deposit: '押金（省略：一個月房租）', prepay: '簽約先付幾個月（省略：1）', landlord: '房東或仲介的稱呼' },
    validate(ctx, cmd) {
      if (!ctx.has('contract') || !dataOf(ctx.world).story) return reject('這裡不出租')
      if (!leaseTerms(cmd.params)) return reject('房租或押金的數字不對')
      const t = targetOf(ctx, cmd.params)
      // 找不到的地點先建起來再記一次（system）；建完還是找不到就算了
      if (!t) return cmd.source === 'system' || looksLikeId(str(cmd.params.place)) ? reject('找不到這間房子') : { ok: true }
      if (homesOf(ctx).includes(t.id) || leasesOf(ctx, t.id).length) return reject('這裡已經是主角的住處')
      return ctx.world.locations[t.id] && !listing(ctx, t.id) ? reject('這裡不出租') : { ok: true }
    },
    resolve(ctx, cmd) {
      const t = targetOf(ctx, cmd.params)
      if (!t) {
        const inside = str(cmd.params.inside)
        ctx.dispatch('create_location', { name: str(cmd.params.place), ...(inside ? { parentId: inside } : {}) })
        ctx.dispatch('note_lease', cmd.params)
        return
      }
      const offers = offersFor(ctx, t.id)
      // 出租清單上的地方照資料的條件，不用正文寫的金額
      if (listing(ctx, t.id)) {
        if (!offers.length) offerListed(ctx, t.id)
        return
      }
      const template = dataOf(ctx.world).story!.lease
      const { rent, deposit, prepay } = leaseTerms(cmd.params)!
      const old = offers.find((o) => o.template === template)
      if (old && sameTerms(ctx, old, template, { rent, deposit, prepay })) return
      const who = old ? { party: old.party, ...(old.partyName ? { partyName: old.partyName } : {}) } : landlordOf(ctx, cmd.params.landlord)
      ctx.dispatch('offer_contract', {
        template,
        ...who,
        subject: t.id,
        title: `${spaceAfter(t.name)}租約`,
        amounts: { rent: { amount: rent, prepay }, deposit: deposit > 0 ? { amount: deposit } : null },
        ...(old ? { update: true } : {}),
      })
    },
  },
]

// ---- 訂閱（搬入、搬出、房租逾期） ----

const subscribe: GameModule<HousingState>['subscribe'] = [
  {
    // 租約的房租逾期：找上門的是房東（經濟只說催款的人）
    id: 'housing.bill_overdue',
    events: ['bill_overdue'],
    run(ctx, e, out) {
      const ref = str(e.payload.ref)
      const bill = e.payload.bill
      if (!ref || !isObj(bill) || !ctx.has('contract')) return
      if (ctx.query<{ kind: string } | null>('contract.get', ref)?.kind !== 'lease') return
      out.hooks.push({ ai: `${str(bill.name)}逾期了：房東可能會找上門`, player: `${str(bill.name)}逾期了` })
    },
  },
  {
    id: 'housing.contract_signed',
    events: ['contract_signed'],
    run(ctx, e, out) {
      const c = e.payload.contract
      if (!isObj(c) || c.kind !== 'lease') return
      const place = str(c.subject)
      const id = str(c.id)
      if (!place || !id) return
      if (homesOf(ctx).includes(place)) {
        // 換約（續約、漲租）：住處已經是住處，不重新搬入；舊租約發的卡帶的是舊合約 id，換成新合約的（之後結束新合約才收得回；ADR 0042 §4）
        const replaced = Array.isArray(e.payload.replaces) ? (e.payload.replaces as unknown[]).map(str).filter(Boolean) : []
        const data = placeOf(ctx, place)
        if (!replaced.length || !data?.card || !ctx.has('inventory')) return
        const held = ctx.query<{ ref?: string }[]>('inventory.items') ?? []
        const stale = replaced.filter((r) => held.some((i) => i.ref === r))
        if (!stale.length) return
        for (const r of stale) ctx.dispatch('revoke_item', { ref: r })
        ctx.dispatch('grant_item', { def: data.card, ref: id, from: str(c.partyName) || str(c.party) })
        return
      }
      // 退掉又租回來：舊租約的卡收掉，下面發新的
      const back = leftoversOf(ctx).find((l) => l.place === place)
      if (back) vacate(ctx, place, back.contract, undefined)
      ctx.emit('moved_in', { place, contract: id })
      out.facts.push(`${placeName(ctx, place)}成了主角的住處`)
      const data = placeOf(ctx, place)
      if (!data || !ctx.has('inventory')) return
      const existing = new Set(containersOf(ctx).map((x) => x.id))
      ;(data.containers ?? []).forEach((k, i) => {
        const cid = `home:${place}:${i}`
        if (!existing.has(cid)) ctx.dispatch('add_container', { id: cid, name: k.name, kind: k.kind, location: place })
      })
      if (data.card) ctx.dispatch('grant_item', { def: data.card, ref: id, from: str(c.partyName) || str(c.party) })
    },
  },
  {
    id: 'housing.contract_ended',
    events: ['contract_ended'],
    run(ctx, e, out) {
      const c = e.payload.contract
      if (!isObj(c) || c.kind !== 'lease' || e.payload.reason === 'replaced') return
      const place = str(c.subject)
      const id = str(c.id)
      if (!place || !homesOf(ctx).includes(place)) return
      const others = homesOf(ctx).filter((h) => h !== place)
      // 有東西的留在原地（不寫成當場搬完），卡也先留著
      const stays = stuffAt(ctx, place)
      if (!stays) vacate(ctx, place, id, roomFor(ctx, place)?.container)
      ctx.emit('moved_out', { place, contract: id, reason: String(e.payload.reason ?? 'ended'), ...(stays ? { due: ctx.state.time + MOVE_OUT_DAYS * MINUTES_PER_DAY } : {}) })
      out.facts.push(`搬離了${placeName(ctx, place)}${stays ? '，那裡的東西還沒搬走' : ''}`)
      if (!others.length) out.hooks.push({ ai: '主角沒有住處了', player: '主角沒有住處了' })
    },
  },
]

// ---- 時間 ----

const ticks: GameModule<HousingState>['ticks'] = [
  {
    id: 'housing.leftovers',
    interval: 'on_time_advance',
    run(ctx) {
      for (const left of leftoversOf(ctx)) {
        // 東西拿光了就收尾；到期了但沒有住處可放的，留在原地等有了住處
        if (!stuffAt(ctx, left.place) || (ctx.state.time >= left.due && roomFor(ctx, left.place))) clearOut(ctx, left, true)
      }
    },
  },
]

// ---- 規則 ----

const validators: GameModule<HousingState>['validators'] = [
  {
    // INV-69：主角不能自己退掉最後一個住處。只擋主角自己解約（terminate_contract）；對方終止（end_contract）不是這條指令，不擋
    id: 'housing.last_home',
    appliesTo: ['terminate_contract'],
    plausibility: true,
    check(ctx, cmd): ValidationResult {
      if (!ctx.has('contract')) return { ok: true }
      const c = ctx.query<{ kind: string; subject?: string; status: string } | null>('contract.get', cmd.params.contract)
      if (!c || c.status !== 'active' || c.kind !== 'lease' || !c.subject) return { ok: true }
      const homes = homesOf(ctx)
      return homes.length === 1 && homes[0] === c.subject ? reject('這是主角唯一的住處：先租好下一個地方再退租') : { ok: true }
    },
  },
]

// ---- 貢獻 ----

const contributes: GameModule<HousingState>['contributes'] = {
  /** body 收集：睡在住處、而且那裡的睡眠品質不是 1 */
  staminaRecovery(ctx) {
    const here = ctx.state.locationId
    const home = homesOf(ctx).find((h) => within(ctx, here, h))
    const q = home === undefined ? undefined : listing(ctx, home)?.quality
    return q === undefined || q === 1 ? null : { factor: q }
  },
  /** core.space 收集：住處、出租 */
  placeNote(ctx, locId: unknown) {
    const id = String(locId)
    if (homesOf(ctx).includes(id)) return { text: '你的住處', icon: 'home' }
    const data = listing(ctx, id)
    if (!data) return null
    const monthly = previewOf(ctx, data.lease)?.monthly
    return { text: monthly ? `出租：月租 ${money(ctx, monthly)}` : '出租', icon: 'home' }
  },
  /** core.space 收集：住處（世界包的 featureTags.residence 換成標籤） */
  placeFeatures: (ctx, locId: unknown) => (isHome(ctx, String(locId)) ? ['residence'] : []),
}

// ---- 按鈕、面板 ----

const actions: ActionDef[] = [
  {
    id: 'housing.rent',
    label: (ctx) => (rentable(ctx)?.renew ? '續租' : '看房'),
    command: 'ask_lease',
    icon: 'home',
    order: 32,
    when: (ctx) => !!rentable(ctx),
    params: (ctx) => ({ place: rentable(ctx)?.id ?? ctx.state.locationId }),
    hint(ctx) {
      const r = rentable(ctx)
      if (r?.renew) return `租約${formatDay(ctx.world.calendar, r.renew.endsAt)}到期；房租照舊，不另收押金`
      const p = r && previewOf(ctx, r.data.lease)
      if (!p) return null
      return p.upfront > 0 ? `月租 ${money(ctx, p.monthly)}，簽約先付 ${money(ctx, p.upfront)}` : `月租 ${money(ctx, p.monthly)}`
    },
  },
]

function homesSections(ctx: ModuleContext): PanelSection[] | null {
  const rows: PanelRow[] = stateOf(ctx).homes.map((h) => {
    const lease = leasesOf(ctx, h.place)[0]
    return {
      id: `home:${h.place}`,
      label: placeName(ctx, h.place),
      ...(lease ? { text: lease.title, sub: monthlyOf(lease) > 0 ? `月租 ${money(ctx, monthlyOf(lease))}` : undefined } : {}),
    }
  })
  const left: PanelRow[] = leftoversOf(ctx).map((l) => ({
    id: `left:${l.place}`,
    label: placeName(ctx, l.place),
    text: '東西還沒搬走',
    sub: movesWhen(ctx, l.place, l.due),
    // 人在那裡才能按：主角真的去搬
    ...(ctx.state.locationId === l.place ? { buttons: [{ label: '搬走東西', command: 'collect_belongings', params: {} }] } : {}),
  }))
  const sections: PanelSection[] = [...(rows.length ? [{ id: 'homes', title: '住處', rows }] : []), ...(left.length ? [{ id: 'leftovers', title: '退掉的住處', rows: left }] : [])]
  return sections.length ? sections : null
}

// ---- prompt ----

const stateText = (ids: boolean) => (ctx: ModuleContext) => {
  const homes = homesOf(ctx)
  const lines = [homes.length ? `住處：${homes.map((h) => `${placeName(ctx, h)}${ids ? `（${h}）` : ''}`).join('、')}` : '', leftText(ctx)]
  return lines.filter(Boolean).join('\n') || null
}

const ASK_TEXT = '玩家說想租這裡、去看房 → ask_lease（place 寫地點的 id 或名稱，在那裡時可以省略）。'
/** 有故事裡的房子的世界：名單上沒有的也能問；已經有邀約就是簽約 */
const ASK_STORY_TEXT =
  '玩家說想找房、想去看某個地方 → ask_lease（place 寫地點 id 或名稱，人在那裡可省略；名單上沒有的照玩家說的寫）。' +
  '狀態區「邀約」已經有那一間，就照合約的三種回答，不送 ask_lease（「不租了，謝謝帶看」是不要）。'
/** leftovers：有退掉的住處東西還沒搬（搬東西走指令，不能再寫「搬家用描述」） */
const intentText = (leftovers: boolean) =>
  '退租是解除租約 → terminate_contract（見合約）。' +
  (leftovers ? '退掉的住處還有東西沒搬：玩家說去那裡收行李、收東西，或把東西搬走、搬到新家 → 要送 collect_belongings（沒有參數）；人不在那裡就先 move 再送。只是打算之後搬、問一下的不送。' : '') +
  `住處的${leftovers ? '' : '搬家、'}鑰匙、室友、隱私、房況用描述。`

/** 有東西沒搬時給萃取 */
const COLLECT_TEXT = '退掉的住處還有東西沒搬（見住處）。這一輪正文寫主角已經把那裡的東西收好帶走、搬到現在的住處（或找人搬好了）：用 collect_belongings，一次全部搬過來，不用一件件記。只是打算、約好之後搬、還在收拾沒帶走的不用。'

/** 只在有住處的租約可以續時接在後面（這一句未試寫） */
const RENEW_TEXT = '住處的租約快到期了：玩家說要續租、問房東能不能續 → ask_lease（place 寫住處的 id）。'

/** 這一輪提到這些字才告訴萃取怎麼記房東開的條件 */
const LEASE_WORDS = ['租', '房東', '仲介', '中介', '看房', '押金', '房源', '合租', '分租', '搬進']
const LEASE_TEXT = `房東、仲介、二房東真的願意把某一間租給主角，而且講了條件，用 note_lease 記：place 那一間（主角正在裡面看就省略；不在那裡寫地點的 id 或名稱，例「2107」）、inside 在哪個地點裡面（知道才寫，寫 id）、rent 每月多少錢、deposit 押金多少錢、prepay 先付幾個月、landlord 房東或仲介的稱呼。押二付一是押金兩個月的房租、先付一個月。正文沒說的照附近的行情估（通常押一付一）。同時看好幾間，每一間記一次；條件談變了，再記一次新的。
只聽說有房、還沒講條件、免費借住、「邀約」裡已經有而且條件沒變的、已經簽約住著的，都不記。主角當場就簽了：接著送 sign_contract（offer 寫同一個 place）。這些不寫進 facts。押金與房租由遊戲在簽約時扣，不要用 spend；仲介費、服務費不算在裡面，正文寫到真的付了才用 spend 記。`

// ---- 模組 ----

export const housingModule: GameModule<HousingState> = {
  id: HOUSING_ID,
  extractionGroup: 'deals',
  name: '住處',
  tier: 'common',
  chapter: '04 章 §9',
  dependencies: ['contract'],

  initState: (world, state) => ({ homes: startHomes(world).map((place) => ({ place, since: state.time })) }),
  checkData: housingDataProblems,
  events,
  commands,
  subscribe,
  ticks,
  validators,
  contributes,
  actions,

  queries: {
    /** () → 住處的地點 id（依搬入順序） */
    homes: (ctx) => homesOf(ctx),
    /** (地點) → 這個地點是住處或在住處裡面 */
    isHome: (ctx, loc) => isHome(ctx, String(loc)),
    /** (地點) → 出租的資料（複本）或 null */
    listing: (ctx, loc) => copy(listing(ctx, String(loc))),
  },

  // 分頁（ADR 0035）：合約與住處都放「合約」；同 id 以先載入的為準
  tabs: [{ id: 'contracts', title: '合約', icon: 'file', order: 28 }],
  panels: [{ id: 'housing.homes', title: '住處', icon: 'home', order: 10, tab: 'contracts', when: (ctx) => stateOf(ctx).homes.length > 0 || leftoversOf(ctx).length > 0, render: homesSections }],

  prompt: [
    { id: 'housing.state', title: '住處', placement: 'state', tasks: ['narration'], order: 42, render: stateText(false) },
    { id: 'housing.state.ids', title: '住處', placement: 'state', tasks: ['intent'], order: 42, render: stateText(true) },
    {
      id: 'housing.intent',
      title: '住處',
      placement: 'setting',
      tasks: ['intent'],
      order: 46,
      render(ctx) {
        const { places, story } = dataOf(ctx.world)
        if (!story && !Object.keys(places).length && !homesOf(ctx).length) return null
        return (story ? ASK_STORY_TEXT : ASK_TEXT) + intentText(leftoversOf(ctx).length > 0) + (homesOf(ctx).some((h) => renewableAt(ctx, h)) ? RENEW_TEXT : '')
      },
    },
    { id: 'housing.leftover', title: '舊家的東西', placement: 'state', tasks: ['extraction'], group: 'deals', order: 43, render: (ctx) => (leftoversOf(ctx).length ? `${leftText(ctx)}。\n${COLLECT_TEXT}` : null) },
    {
      id: 'housing.lease',
      title: '房東開的條件怎麼記',
      placement: 'state',
      tasks: ['extraction'],
      group: 'deals',
      order: 43,
      render: (ctx, group) =>
        dataOf(ctx.world).story && ctx.has('contract') && ctx.query<boolean>('core.turn.mentions', LEASE_WORDS) === true ? (group ? LEASE_TEXT.replace('這些不寫進 facts。', '') : LEASE_TEXT) : null,
    },
  ],
}
