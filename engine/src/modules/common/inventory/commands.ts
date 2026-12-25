// inventory 的指令（工單 M3-inventory §5）。
// 結構檢查寫在 validate（所有來源）；「不在身邊」這類合理性寫在 plausibility（萃取與萃取引起的後續指令略過，ADR 0007、0030）。
// 一次多少、價格多高是故事上的判斷，寫在參數說明（提示詞），程式只擋看不懂的數字（ADR 0019、0021）。

import type { Command, CommandHandler, ModuleContext, ValidationResult } from '../../../kernel'
import { cleanName, echo, foldText, moot, nameKey, sameName, spaceAfter } from '../../../kernel'
import { componentsOf, containerAccessible, containerById, containerName, itemAccessible, markName, qtyText, resolveContainer, resolveItem, stateOf, str } from './access'
import type { ContainerRef } from './access'
import { dataOf, findMarkDef } from './data'
import { CARRIED, DETAIL_MAX, ID_MAX, SAFE_COMPONENTS } from './types'
import type { ConsumableComponent, Container, ItemDef, ItemInstance, ItemMark } from './types'

const reject = (reason: string): ValidationResult => ({ ok: false, severity: 'reject', reason })
const OK: ValidationResult = { ok: true }

/** 給人看的文字欄位的安全網（只擋失控的超長輸出；要寫多短寫在提示詞） */
const NOTE_MAX = 120
const KIND_MAX = 30
const cut = (t: string, n: number) => ([...t].length > n ? [...t].slice(0, n).join('') : t)
/** 價格與數量的結構上限：整數不溢位（不是故事上的上限） */
const clampInt = (n: number) => Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.round(n)))

/** 數量參數：省略 → ok（n 為 undefined）；看不懂或小於 1 → null */
function qtyParam(v: unknown): { n?: number } | null {
  if (v === undefined || v === null || v === '') return {}
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN
  if (!Number.isFinite(n) || Math.round(n) < 1) return null
  return { n: clampInt(n) }
}

const notFound = () => reject('沒有這個東西')

/** 動到的物品（validate 與 resolve 用同一個比對，所以是同一件） */
const itemOf = (ctx: ModuleContext, cmd: Command) => resolveItem(ctx, cmd.params.item)

/** 不在身邊（合理性）：萃取與萃取引起的後續指令不檢查 */
function nearby(ctx: ModuleContext, cmd: Command): ValidationResult {
  const it = itemOf(ctx, cmd)
  return !it || itemAccessible(ctx, it) ? OK : reject(`${spaceAfter(it.name)}不在身邊`)
}

/** 這個指令的結果（給判定摘要）：萃取照正文記錄的不寫事實（正文已經寫了） */
const say = (cmd: Command, out: { facts: string[] }, line: string) => {
  if (cmd.source !== 'extraction') out.facts.push(line)
}

// ---- 目錄 ----

/** 名稱或別名（或 id）符合的目錄物品 */
function catalogMatch(ctx: ModuleContext, names: string[]): ItemDef | undefined {
  return dataOf(ctx.world).items.find((d) => names.some((n) => n === d.id || [d.name, ...(d.aliases ?? [])].some((x) => sameName(x, n))))
}

/** 目錄物品有 SAFE_COMPONENTS 以外的組件時，敘事不能建立（INV-50） */
const unsafe = (d: ItemDef) => Object.keys(d.components ?? {}).some((k) => !SAFE_COMPONENTS.includes(k))

function draftOf(ctx: ModuleContext, params: Record<string, unknown>) {
  const r = ctx.entities.check('item', params)
  return r.ok ? r.draft : null
}

// ---- 建立 ----

// ---- 還沒答應、剛說不要的東西（ADR 0068：錢不扣，東西也不給） ----

/** 名目裡的東西：拿掉標點與「買」、後面的數量 */
const goodsOf = (what: unknown) => String(what ?? '').replace(/[（(].*?[)）]|[×xX]\s*\d+$/g, '').replace(/^(?:買下|購買|買了|買)/, '').trim()
const plain = (t: string) => foldText(t).replace(/[\s\p{P}\p{S}]/gu, '')

/**
 * 是不是卡上的那一樣：名稱和名目一邊是另一邊的字尾（中文的中心語在後面：「黑色名牌包」是名牌包、「名牌包掛飾」不是）；
 * 金額也一樣時，有兩個字連著相同就算（「名牌手提包」）
 */
function sameGoods(name: string, what: string, samePrice: boolean): boolean {
  const [short, long] = [plain(name), plain(what)].sort((a, b) => a.length - b.length) as [string, string]
  if (short.length >= 2 && long.endsWith(short)) return true
  const chars = [...short]
  return samePrice && chars.some((ch, i) => i + 1 < chars.length && long.includes(ch + chars[i + 1]!))
}

/** 這一樣在還沒回答的卡、這一輪按了不要的卡上（花錢、舊存檔的付款卡、店裡的購買） */
function heldGoods(ctx: ModuleContext, name: string, paid: number): { what: string; refused: boolean } | undefined {
  const cards = [
    ...ctx.state.pending.map((p) => ({ command: p.command, refused: false })),
    ...ctx.state.events.flatMap((e) => (e.turn === ctx.state.turn && e.type === 'declined' ? [{ command: e.payload.command as Command, refused: true }] : [])),
  ]
  for (const { command, refused } of cards) {
    const { type, params: p } = command
    if (type !== 'spend' && type !== 'story_pay' && type !== 'buy') continue
    const what = goodsOf(type === 'buy' ? p.item : p.what)
    if (what && sameGoods(name, what, type !== 'buy' && Number(p.amount) === paid)) return { what, refused }
  }
  return undefined
}

const createItem: CommandHandler = {
  type: 'create_item',
  tier: 3,
  label: '新物品',
  description: '正文裡主角拿到、買到或身邊出現的新東西（門禁卡、證件、合約這類東西不要用）。買來當場吃掉、喝掉的東西：先 create_item，再 use_item',
  params: {
    name: '物品名稱（例：客人留下的打火機）。名稱有對應的「目錄裡的消耗品」時照目錄名稱寫（例：便利店飯糰，不要寫成肉鬆飯糰）',
    kind: '衣物／消耗品／情趣用品／其他（鞋、包、首飾、髮飾、帽子、眼鏡都算衣物）',
    use: '情趣用品才寫：穿戴／手持／大件（搬不走的）',
    power: '情趣用品才寫：有沒有開關（有／沒有）',
    description: '一句描述',
    detail: '衣物、飾品才寫：顏色或細節（例：墨綠滾金邊），正文有寫到才填',
    wear: '衣物、穿戴的情趣用品一定要寫：穿在哪裡（照「穿著部位」）',
    style: '衣物的風格（清單）',
    quantity: '數量（省略：1）',
    price: '大約值多少錢（元，照正文與主角的處境估，不要憑空出現名貴的東西）',
    from: '從哪裡來',
    bought: '主角這一輪自己花錢買到的：寫這樣東西一共花了多少（元），不知道價錢寫 true（撿到、收到、別人送的不寫）',
    to: '放到哪裡（容器 id 或名稱，省略：隨身）',
  },
  validate(ctx, cmd) {
    const r = ctx.entities.check('item', cmd.params)
    if (!r.ok) return reject(r.reason)
    // 會改變規則判定的組件（門禁、證據、設備……）不能由敘事建立：結構（05 章 §2.3）
    const def = catalogMatch(ctx, [r.draft.name, ...r.draft.aliases])
    if (def && unsafe(def)) return reject(`${def.name}要由對應的系統取得`)
    // 萃取寫的找不到的容器（不能裝東西的包、沒有這個地方）：放隨身，不整件丟掉（AI-106）；自己指定的照舊回理由
    const to = str(cmd.params.to)
    if (to && cmd.source !== 'extraction' && !resolveContainer(ctx, to)) return reject(`沒有「${echo(to)}」這個容器`)
    // 這一輪剛因為沒付款收回的東西，萃取又寫一次也不給
    const name = r.draft.name
    const unpaid =
      cmd.source === 'extraction' &&
      !!cmd.params.bought &&
      ctx.state.events.some((e) => e.turn === ctx.state.turn && e.type === 'story_unpaid' && (e.payload.items as string[]).some((n) => name.includes(n) || n.includes(name)))
    if (unpaid) return reject(`主角沒有付${name}的錢，東西沒有到手`)
    // 花錢買的（撿到、別人送的不寫 bought）才比
    const bought = cmd.params.bought === true || cmd.params.bought === 'true' || Number(cmd.params.bought) > 0
    const held = cmd.source === 'extraction' && bought ? heldGoods(ctx, name, Number(cmd.params.bought)) : undefined
    if (held) return reject(held.refused ? `你這一輪說了不要買${held.what}，東西沒有到手` : `${held.what}還在等你回答，東西先不給`)
    if (cmd.source === 'intent' && bought && ctx.has('economy')) return canBuy(ctx, name, cmd.params)
    return OK
  },
  resolve(ctx, cmd, out) {
    const draft = draftOf(ctx, cmd.params)
    if (!draft) return
    const f = draft.fields
    const def = catalogMatch(ctx, [draft.name, ...draft.aliases])
    const to = str(cmd.params.to)
    // 玩家在世界書畫面改過的商品（ADR 0072；只有商店會送）：說明、價錢、怎麼穿照商品寫的，目錄同名的那一件只補沒寫的
    const sold = cmd.source === 'system' && cmd.params.edited === true
    // 情趣用品的名稱對得上世界資料的款式：用法、部位、開關照款式（正文常把塞在體內的寫成手持）
    const known = !def && !sold && f.kind === '情趣用品' ? ctx.query<Record<string, string> | null>('shop.toy', draft.name) : null
    const worn = def && sold ? narrativeComponents(f).components?.wearable : undefined
    const components = !def ? narrativeComponents({ ...f, ...known }) : worn ? { components: { wearable: { ...(def.components?.wearable as object | undefined), ...worn } } } : {}
    let target: ContainerRef = (to ? resolveContainer(ctx, to) : null) ?? { id: CARRIED }
    // 大件不能隨身帶：放在這裡
    if (target.id === CARRIED && (def?.components ?? components.components)?.bulky) target = resolveContainer(ctx, '這裡') ?? target
    if (target.fresh) ctx.emit('container_created', { container: target.fresh })
    const taken = new Set(stateOf(ctx).items.map((i) => i.id))
    let n = ctx.state.nextSeq
    while (taken.has(`it${n}`)) n++

    const price = def && !sold ? def.price : f.price !== undefined ? clampInt(Number(f.price)) : undefined
    const written = f.description as string | undefined
    const description = sold ? (written ?? def?.description) : (def?.description ?? written)
    const item: ItemInstance = {
      id: `it${n}`,
      ...(def ? { def: def.id } : {}),
      name: def ? def.name : draft.name,
      ...(description ? { description } : {}),
      ...(f.detail ? { detail: String(f.detail) } : {}),
      quantity: f.quantity !== undefined ? Math.max(1, clampInt(Number(f.quantity))) : 1,
      container: target.id,
      ...(f.from ? { from: String(f.from) } : {}),
      at: ctx.state.time,
      origin: 'narrative',
      ...(price !== undefined ? { price } : {}),
      marks: [],
      // 目錄物品的組件用目錄的（不寫進實例）；敘事物品只能有安全的組件，由參數 kind 決定（效果由正文與萃取記）
      ...components,
    }
    const bought = cmd.params.bought === true || cmd.params.bought === 'true' || Number(cmd.params.bought) > 0
    ctx.emit('item_created', { item })
    say(cmd, out, `新物品：${item.name}${qtyText(item)}`)
    if (cmd.source === 'intent' && bought && ctx.has('economy')) {
      const amount = boughtAmount(cmd.params)!
      // 同一批另送了同金額的 spend：錢由它扣
      if (!sent(ctx).some((c) => c.type === 'spend' && Math.round(Number(c.params.amount)) === amount))
        ctx.dispatch('charge', { amount, what: item.name, category: '購物', once: true, ...(f.from ? { to: String(f.from) } : {}), ...(cmd.params.account ? { account: cmd.params.account } : {}) })
    }
    // 萃取說是花錢買的、這一輪卻沒有任何付款：只提醒，不擋東西、也不代扣
    if (bought && cmd.source === 'extraction' && ctx.has('economy') && !paidThisTurn(ctx)) ctx.emit('item_unpaid', { name: item.name })
  },
}

// ---- 意圖解析直接建的「花錢買到」（bought）：錢要扣，付不出就不給 ----

/** 這一輪意圖解析出的指令 */
const sent = (ctx: ModuleContext) => ctx.state.events.filter((e) => e.turn === ctx.state.turn && e.type === 'intent_parsed').flatMap((e) => e.payload.commands as Command[])

/** 花了多少：bought 寫的數字；只寫 true 時照單價×數量 */
function boughtAmount(p: Record<string, unknown>): number | undefined {
  const paid = typeof p.bought === 'boolean' || p.bought === 'true' ? 0 : Number(p.bought)
  const n = paid > 0 ? paid : Number(p.price) * Math.max(1, Number(p.quantity) || 1)
  return Number.isFinite(n) && n >= 1 ? Math.round(n) : undefined
}

function canBuy(ctx: ModuleContext, name: string, p: Record<string, unknown>): ValidationResult {
  // 同一批又送了 buy 同一樣：東西與錢都由 buy 處理
  const mine = nameKey(name)
  if (sent(ctx).some((c) => {
    const k = c.type === 'buy' ? nameKey(str(c.params.item)) : ''
    return !!k && (k.includes(mine) || mine.includes(k))
  })) return reject(`${name}由這一次購買給`)
  const amount = boughtAmount(p)
  if (amount === undefined) return reject(`沒寫${name}花了多少錢，東西沒有到手`)
  if (ctx.query<boolean>('economy.chargeable', amount, undefined, name, str(p.from)) === false) return reject(`錢不夠，${name}沒有買成`)
  return OK
}

/** 付款或欠款的事件與指令 */
const PAYMENT_EVENTS = ['money_spent', 'payment_matched', 'debt_noted', 'debt_repaid', 'bill_overdue']
const PAYMENT_COMMANDS = ['spend', 'owe', 'repay']

/** 這一輪有沒有記到付款：已經發生的事件，或同一批萃取裡還沒執行的指令（付款常寫在物品後面；療程等寫在 paid） */
const paidThisTurn = (ctx: ModuleContext) =>
  ctx.state.events.some(
    (e) =>
      e.turn === ctx.state.turn &&
      (PAYMENT_EVENTS.includes(e.type) || (e.type === 'extraction_parsed' && (e.payload.commands as Command[]).some((c) => PAYMENT_COMMANDS.includes(c.type) || !!c.params.paid))),
  )

function narrativeComponents(f: Record<string, unknown>): { components?: Record<string, unknown> } {
  const wear = typeof f.wear === 'string' ? f.wear : ''
  const style = Array.isArray(f.style) ? (f.style as string[]) : []
  // 暴露度、正式度只有商店照服裝庫送來時才有（不列在 params，AI 不用填）
  const grades = Object.fromEntries((['exposure', 'formality'] as const).flatMap((k) => (typeof f[k] === 'number' ? [[k, f[k]]] : [])))
  const wearable = { slot: wear, ...(style.length ? { style } : {}), ...grades }
  if (f.kind === '衣物') return { components: { wearable } }
  if (f.kind === '情趣用品') {
    // 寫了穿在哪裡的就是穿戴的
    const use = f.use === '大件' ? 'fixed' : f.use === '穿戴' || wear ? 'worn' : 'held'
    return { components: { toy: { use, ...(f.power === '有' ? { power: true } : {}) }, ...(use === 'worn' ? { wearable } : {}), ...(use === 'fixed' ? { bulky: true } : {}) } }
  }
  if (f.kind === '消耗品') return { components: { consumable: {} } }
  return {}
}

// ---- 改顏色或細節（玩家在「編輯」裡改） ----

const setItemDetail: CommandHandler = {
  type: 'set_item_detail',
  tier: 1,
  label: '改顏色或細節',
  description: '改一件物品的顏色或細節（只有介面）',
  sources: ['ui'],
  instant: true,
  unlisted: true,
  params: { item: '物品 id', detail: '顏色或細節（空的＝拿掉）' },
  validate: (ctx, cmd) => (itemOf(ctx, cmd) ? OK : notFound()),
  resolve(ctx, cmd) {
    const it = itemOf(ctx, cmd)!
    const detail = cleanName(cmd.params.detail, DETAIL_MAX)
    if (detail !== (it.detail ?? '')) ctx.emit('item_detail_set', { id: it.id, detail, previous: it.detail ?? '' })
  },
}

// ---- 使用 ----

const useItem: CommandHandler = {
  type: 'use_item',
  tier: 1,
  label: '使用',
  description: '使用、吃掉、喝掉或用掉一件消耗品（精力、壓力的效果由遊戲算，不要另外再記一次精力或壓力的變化）',
  params: { item: '物品 id 或名稱（見「隨身與這裡的物品」）', quantity: '用幾個（省略：1）' },
  validate(ctx, cmd) {
    const it = itemOf(ctx, cmd)
    if (!it) return notFound()
    // 規則送的照扣：紋身貼紙這類用掉就沒有的，舊物品不一定記成消耗品
    if (!componentsOf(ctx, it).consumable && cmd.source !== 'system') return reject(`${spaceAfter(it.name)}不能使用`)
    return qtyParam(cmd.params.quantity) ? OK : reject('數量無效')
  },
  plausibility: nearby,
  resolve(ctx, cmd, out) {
    const it = itemOf(ctx, cmd)!
    const q = Math.min(it.quantity, qtyParam(cmd.params.quantity)?.n ?? 1)
    ctx.emit('item_used', { id: it.id, quantity: q, item: structuredClone(it) })
    say(cmd, out, `用了${it.name}${q > 1 ? ` ×${q}` : ''}`)
    // 目錄的效果 × 數量：身體模組在時送精力、壓力的變化（沒有 body 時只是用掉）
    const eff = (componentsOf(ctx, it).consumable ?? {}) as ConsumableComponent
    if (!ctx.has('body')) return
    for (const [type, v] of [['modify_stamina', eff.stamina], ['modify_stress', eff.stress]] as const) {
      if (typeof v === 'number' && Number.isFinite(v) && v !== 0) ctx.dispatch(type, { delta: v * q, reason: `用了${it.name}` })
    }
  },
}

// ---- 移動 ----

const moveItem: CommandHandler = {
  type: 'move_item',
  group: 'look',
  tier: 1,
  label: '移動物品',
  description: '把東西放到別的地方、從容器裡拿出來帶在身上',
  params: { item: '物品 id 或名稱（見「隨身與這裡的物品」）', to: '放到哪裡（容器 id、名稱、隨身、這裡）' },
  validate(ctx, cmd) {
    const it = itemOf(ctx, cmd)
    if (!it) return notFound()
    const to = resolveContainer(ctx, cmd.params.to)
    if (!to) return reject(`沒有「${echo(cmd.params.to)}」這個容器`)
    if (to.id === CARRIED && componentsOf(ctx, it).bulky) return reject(`${spaceAfter(it.name)}太大，不能帶在身上`)
    return it.container === to.id ? moot('已經在那裡') : OK
  },
  plausibility(ctx, cmd) {
    const it = itemOf(ctx, cmd)
    const to = resolveContainer(ctx, cmd.params.to)
    if (!it || !to) return OK
    if (!itemAccessible(ctx, it)) return reject(`${spaceAfter(it.name)}不在身邊`)
    if (!to.fresh && !containerAccessible(ctx, to.id)) return reject(`${containerName(ctx, to.id)}不在身邊`)
    return OK
  },
  resolve(ctx, cmd, out) {
    const it = itemOf(ctx, cmd)!
    const to = resolveContainer(ctx, cmd.params.to)!
    if (to.fresh) ctx.emit('container_created', { container: to.fresh })
    const e = ctx.emit('item_moved', { id: it.id, from: it.container, to: to.id })
    if (e.summary) say(cmd, out, e.summary)
  },
}

// ---- 丟棄、送人 ----

const discardItem: CommandHandler = {
  type: 'discard_item',
  tier: 1,
  label: '丟掉',
  description: '把東西丟掉',
  params: { item: '物品 id 或名稱（見「隨身與這裡的物品」）', quantity: '丟幾個（省略：全部）' },
  validate(ctx, cmd) {
    if (!itemOf(ctx, cmd)) return notFound()
    return qtyParam(cmd.params.quantity) ? OK : reject('數量無效')
  },
  plausibility: nearby,
  resolve(ctx, cmd, out) {
    const it = itemOf(ctx, cmd)!
    const q = Math.min(it.quantity, qtyParam(cmd.params.quantity)?.n ?? it.quantity)
    ctx.emit('item_removed', { id: it.id, quantity: q, item: structuredClone(it), reason: 'discarded' })
    say(cmd, out, `丟掉了${it.name}${q > 1 ? ` ×${q}` : ''}`)
  },
}

/** 送給誰：人物 id 或名字；主角自己、不認得的人、同名好幾個都拒絕 */
function recipient(ctx: ModuleContext, ref: unknown): { id: string } | { reason: string } {
  const s = str(ref)
  if (!s) return { reason: '沒有說送給誰' }
  if (s === ctx.state.protagonist.id || ctx.query<boolean>('core.people.isProtagonist', s)) return { reason: '不能送給自己' }
  const [hit, ...others] = ctx.entities.find('npc', s)
  if (!hit) return { reason: `沒有「${echo(s)}」這個人` }
  return others.length ? { reason: `有好幾個「${echo(s)}」，請用 id` } : { id: hit.id }
}

const giveItem: CommandHandler = {
  type: 'give_item',
  tier: 1,
  label: '送人',
  description: '把東西送給、交給某個人（物品離開主角）',
  params: { item: '物品 id 或名稱（見「隨身與這裡的物品」）', to: '送給誰（人物 id 或名字）', quantity: '給幾個（省略：全部）' },
  validate(ctx, cmd) {
    if (!itemOf(ctx, cmd)) return notFound()
    const to = recipient(ctx, cmd.params.to)
    if ('reason' in to) return reject(to.reason)
    return qtyParam(cmd.params.quantity) ? OK : reject('數量無效')
  },
  plausibility: nearby,
  resolve(ctx, cmd, out) {
    const it = itemOf(ctx, cmd)!
    const to = recipient(ctx, cmd.params.to) as { id: string }
    const q = Math.min(it.quantity, qtyParam(cmd.params.quantity)?.n ?? it.quantity)
    const e = ctx.emit('item_given', { id: it.id, to: to.id, quantity: q, item: structuredClone(it) })
    if (e.summary) say(cmd, out, e.summary)
  },
}

// ---- 標記 ----

/** 標記的種類：認得的用資料的 id，不認得的照寫（只給 AI 看） */
const kindOf = (ctx: ModuleContext, v: unknown): string => findMarkDef(ctx.world, str(v))?.id ?? cut(str(v), KIND_MAX)

const MARK_PARAM = '濕了／髒了／破了……（照「標記」）'

const markItem: CommandHandler = {
  type: 'mark_item',
  group: 'look',
  tier: 2,
  label: '物品的狀況',
  description: '東西被弄濕、弄髒、弄破或有了別的狀況',
  params: { item: '物品 id 或名稱（見「隨身與這裡的物品」）', mark: MARK_PARAM, note: '一句說明（例：被雨淋濕、沾了酒漬）' },
  validate(ctx, cmd) {
    if (!itemOf(ctx, cmd)) return notFound()
    return str(cmd.params.mark) ? OK : reject('沒有寫是什麼狀況')
  },
  resolve(ctx, cmd, out) {
    const it = itemOf(ctx, cmd)!
    const kind = kindOf(ctx, cmd.params.mark)
    const def = findMarkDef(ctx.world, kind)
    const note = cut(str(cmd.params.note), NOTE_MAX)
    const mark: ItemMark = {
      kind,
      ...(note ? { note } : {}),
      since: ctx.state.time,
      ...(def?.hours ? { until: ctx.state.time + Math.round(def.hours * 60) } : {}),
    }
    const previous = it.marks.find((m) => m.kind === kind)
    const e = ctx.emit('item_marked', { id: it.id, mark, ...(previous ? { previous: structuredClone(previous) } : {}) })
    if (e.summary) say(cmd, out, e.summary)
  },
}

/** 物品上符合說法的標記（種類、名稱都認） */
function findMark(ctx: ModuleContext, it: ItemInstance, ref: unknown): ItemMark | undefined {
  const s = str(ref)
  if (!s) return undefined
  const kind = findMarkDef(ctx.world, s)?.id
  return it.marks.find((m) => m.kind === kind || m.kind === s || sameName(m.kind, s) || sameName(markName(ctx, m.kind), s))
}

const clearMark: CommandHandler = {
  type: 'clear_item_mark',
  group: 'look',
  tier: 2,
  label: '物品恢復',
  description: '東西的狀況沒了（洗乾淨了、修好了、乾了）',
  params: { item: '物品 id 或名稱（見「隨身與這裡的物品」）', mark: MARK_PARAM },
  validate(ctx, cmd) {
    const it = itemOf(ctx, cmd)
    if (!it) return notFound()
    return findMark(ctx, it, cmd.params.mark) ? OK : reject(`${it.name}沒有這個狀況`)
  },
  resolve(ctx, cmd, out) {
    const it = itemOf(ctx, cmd)!
    const m = findMark(ctx, it, cmd.params.mark)!
    const e = ctx.emit('item_mark_cleared', { id: it.id, kind: m.kind, removed: structuredClone(m) })
    if (e.summary) say(cmd, out, e.summary)
  },
}

// ---- 系統的發卡、收卡與容器（M5-support；INV-70）：只限系統，意圖解析、萃取、導演與介面都不能送 ----

/** 已經存在的容器（id 或名稱；「這裡」之類還沒建立的不算） */
function existingContainer(ctx: ModuleContext, ref: unknown): Container | undefined {
  const r = resolveContainer(ctx, ref)
  return r && !r.fresh ? containerById(ctx, r.id) : undefined
}

const grantItem: CommandHandler = {
  type: 'grant_item',
  tier: 2,
  label: '發物品',
  description: '系統把目錄裡的物品交給主角（門禁卡、鑰匙這類）；只有系統用',
  sources: ['system'],
  params: { def: '目錄物品 id', to: '放到哪個容器（省略：隨身）', ref: '來源（合約 id 等，收回時用）', from: '從哪裡來', quantity: '數量（省略：1）' },
  validate(ctx, cmd) {
    if (!catalogMatch(ctx, [str(cmd.params.def)])) return reject('沒有這種物品')
    const to = str(cmd.params.to)
    if (to && !existingContainer(ctx, to)) return reject('沒有這個容器')
    return qtyParam(cmd.params.quantity) ? OK : reject('數量無效')
  },
  resolve(ctx, cmd, out) {
    const p = cmd.params
    const def = catalogMatch(ctx, [str(p.def)])!
    const to = str(p.to)
    const taken = new Set(stateOf(ctx).items.map((i) => i.id))
    let n = ctx.state.nextSeq
    while (taken.has(`it${n}`)) n++
    const ref = cut(str(p.ref), ID_MAX)
    const from = cut(str(p.from), NOTE_MAX)
    const item: ItemInstance = {
      id: `it${n}`,
      def: def.id,
      name: def.name,
      ...(def.description ? { description: def.description } : {}),
      quantity: qtyParam(p.quantity)?.n ?? 1,
      container: (to ? existingContainer(ctx, to)?.id : undefined) ?? CARRIED,
      ...(from ? { from } : {}),
      at: ctx.state.time,
      origin: 'world',
      ...(def.price !== undefined ? { price: def.price } : {}),
      marks: [],
      ...(ref ? { ref } : {}),
    }
    const e = ctx.emit('item_granted', { item })
    if (e.summary) out.facts.push(e.summary)
  },
}

const revokeItem: CommandHandler = {
  type: 'revoke_item',
  tier: 2,
  label: '收回物品',
  description: '系統收回某件事（合約）發出的所有物品，不管放在哪；只有系統用',
  sources: ['system'],
  params: { ref: '來源（合約 id 等）' },
  validate: (ctx, cmd) => (str(cmd.params.ref) && stateOf(ctx).items.some((i) => i.ref === str(cmd.params.ref)) ? OK : reject('沒有要收回的物品')),
  resolve(ctx, cmd, out) {
    const ref = str(cmd.params.ref)
    for (const it of stateOf(ctx).items.filter((i) => i.ref === ref)) {
      const e = ctx.emit('item_removed', { id: it.id, item: structuredClone(it), reason: 'revoked' })
      if (e.summary) out.facts.push(e.summary)
    }
  },
}

const addContainer: CommandHandler = {
  type: 'add_container',
  tier: 2,
  label: '新容器',
  description: '系統給主角一個新的容器（住處的衣櫃、儲物櫃）；只有系統用',
  sources: ['system'],
  params: { id: '容器 id', name: '名稱', kind: '種類（storage、wardrobe……）', location: '在哪個地點（省略：跟著主角）' },
  validate(ctx, cmd) {
    const id = str(cmd.params.id)
    const name = str(cmd.params.name)
    if (!id || !name || [...id].length > ID_MAX || [...name].length > ID_MAX) return reject(`id 與名稱要是 1–${ID_MAX} 字的文字`)
    return containerById(ctx, id) ? reject('已經有這個容器') : OK
  },
  resolve(ctx, cmd) {
    const p = cmd.params
    const location = cut(str(p.location), ID_MAX)
    const container: Container = { id: str(p.id), name: str(p.name), kind: cut(str(p.kind), KIND_MAX) || 'storage', ...(location ? { location } : {}) }
    ctx.emit('container_created', { container })
  },
}

const removeContainer: CommandHandler = {
  type: 'remove_container',
  tier: 2,
  label: '拿掉容器',
  description: '系統拿掉一個容器，裡面的物品搬到另一個容器；只有系統用',
  sources: ['system'],
  params: { id: '要拿掉的容器 id', into: '物品搬到哪個容器 id', quiet: '可省略：true 表示呼叫的模組自己寫變化' },
  validate(ctx, cmd) {
    const c = existingContainer(ctx, cmd.params.id)
    const into = existingContainer(ctx, cmd.params.into)
    if (!c || !into) return reject('沒有這個容器')
    if (c.id === CARRIED || c.kind === 'carried') return reject('隨身的不能拿掉')
    return c.id === into.id ? reject('要搬到另一個容器') : OK
  },
  resolve(ctx, cmd, out) {
    const c = existingContainer(ctx, cmd.params.id)!
    const into = existingContainer(ctx, cmd.params.into)!
    const items = stateOf(ctx).items.filter((i) => i.container === c.id).map((i) => i.id)
    const e = ctx.emit('container_removed', { container: structuredClone(c), into: into.id, items, ...(cmd.params.quiet === true ? { quiet: true } : {}) })
    if (e.summary) out.facts.push(e.summary)
  },
}

export const inventoryCommands: CommandHandler[] = [createItem, setItemDetail, useItem, moveItem, discardItem, giveItem, markItem, clearMark, grantItem, revokeItem, addContainer, removeContainer]
