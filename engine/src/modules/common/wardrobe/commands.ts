// wardrobe 的指令（工單 M3-wardrobe §5）。
// 結構檢查寫在 validate（所有來源）；「不在身邊」「這裡沒有地方洗衣服」這類合理性寫在 plausibility（萃取與萃取引起的後續指令略過，ADR 0007、0030）。
// 穿在身上的東西一律在隨身容器（ADR 0031 §2、INV-48）：換上時送 move_item 搬到隨身；
// 脫下或被換下的衣物放哪裡（使用者決定 2026-12-17，ADR 0031 §2 修訂），依序：身上有包（部位資料標 holdsItems、穿著中）就留在隨身 = 收進包；
// 沒有包就送 move_item 放進這裡可存取的衣櫃類容器（第一個）；都沒有就留在隨身 = 拿在手上。不追蹤穿上前在哪個容器。
// 脫下類指令（unequip、take_off）可以再選填 to（「這裡」或這裡可存取的容器）與 where（位置描述）：正文寫到把衣服丟在床上、扔在地上時，
// 衣物直接放在場景中（inventory 的 here 容器），摘要寫「放在這裡：床上」；沒填或看不懂就走上面的三步（使用者決定 2026-12-17，ADR 0031 §2 第二次修訂）。
// 這些是後續指令，連鎖起點是萃取時當記錄，不做合理性檢查。
// 額外服飾「一般不超過 8 件」寫在參數說明（提示詞），程式不限筆數（ADR 0019、0021）；只有擋失控輸出的長度安全網。

import type { Command, CommandHandler, ModuleContext, Resolution, ValidationResult } from '../../../kernel'
import { echo, isGameTime, nameKey, sameName } from '../../../kernel'
import { clash, cut, dataOf, layerOf, manySlots, matchSlot, resolveSlots, slotById, text } from './data'
import { carriedId, containerName, invAccessible, invContainerAccessible, invContainers, invFind, invItem, invItems, invMarks, wearableOf } from './inv'
import { stateOf } from './look'
import type { ExtraWear, OutfitPreset, WornEntry } from './types'
import { CARRIED_KIND, WARDROBE_KIND } from './types'

const reject = (reason: string): ValidationResult => ({ ok: false, severity: 'reject', reason })
const OK: ValidationResult = { ok: true }

/** 給人看的文字欄位的安全網（只擋失控的超長輸出；要寫多短寫在提示詞） */
const NAME_MAX = 40
const LABEL_MAX = 60
const POSITION_MAX = 40
const NOTE_MAX = 100
const WHERE_MAX = 30
/** 「放在這裡」的各種寫法（照 inventory 認得的「這裡」；到 move_item 時也用「這裡」，由 inventory 建立容器） */
const HERE_WORDS = ['這裡', '这里', '這邊', '这边', '地上', '地面上', 'here']
const HERE_TARGET = '這裡'
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))

/** 這個指令的結果（給判定摘要）：萃取照正文記錄的不寫事實（正文已經寫了） */
const say = (cmd: Command, out: Pick<Resolution, 'facts'>, line: string) => {
  if (cmd.source !== 'extraction') out.facts.push(line)
}

// ---- 找東西 ----

interface WearTarget {
  id: string
  name: string
  slots: string[]
}

const noClothes = (ref: unknown) => `沒有「${echo(text(ref))}」這件衣服`

/** 物品能不能穿：存在、有 wearable、部位解析得了 */
function wearTarget(ctx: ModuleContext, ref: unknown): WearTarget | { reason: string } {
  let id = invFind(ctx, ref)
  // 同名的好幾件（兩件一樣的 T 恤）：找到的已經穿著時，換一件還沒穿的同名衣物
  if (id && wornEntry(ctx, id) && id !== text(ref)) {
    const spare = invItems(ctx).filter((i) => i.id !== id && sameName(i.name, invItem(ctx, id!)?.name ?? '') && !wornEntry(ctx, i.id) && wearableOf(ctx, i.id))
    id = (spare.find((i) => invAccessible(ctx, i.id)) ?? spare[0])?.id ?? id
  }
  const item = id ? invItem(ctx, id) : null
  if (!id || !item) return { reason: ref === undefined || text(ref) === '' ? '沒有說是哪件衣服' : noClothes(ref) }
  const w = wearableOf(ctx, id)
  if (!w) return { reason: `${item.name}不是衣物` }
  const slots = resolveSlots(dataOf(ctx.world), w.slot)
  if (!slots.length) return { reason: `不知道${item.name}穿在哪裡` }
  return { id, name: item.name, slots }
}

/** 物品現在能穿的部位（解析不了、不是衣物時空陣列） */
const slotsOf = (ctx: ModuleContext, id: string): string[] => {
  const w = wearableOf(ctx, id)
  return w ? resolveSlots(dataOf(ctx.world), w.slot) : []
}

const wornEntry = (ctx: ModuleContext, item: string) => stateOf(ctx).worn.find((w) => w.item === item)

/** 穿著中的：依物品 id 或名稱（一件），或依部位（可以戴好幾件的部位是那裡的每一件） */
function findWorn(ctx: ModuleContext, params: Record<string, unknown>): { entries: WornEntry[] } | { reason: string } {
  const worn = stateOf(ctx).worn
  const ref = text(params.item)
  if (ref) {
    const byRef = worn.find((w) => w.item === ref || sameName(invItem(ctx, w.item)?.name ?? '', ref))
    if (byRef) return { entries: [byRef] }
    const id = invFind(ctx, ref)
    const hit = id ? worn.find((w) => w.item === id) : undefined
    if (hit) return { entries: [hit] }
    return { reason: id ? `${invItem(ctx, id)?.name ?? ref}沒有穿在身上` : noClothes(ref) }
  }
  const slotRef = text(params.slot)
  if (slotRef) {
    const def = matchSlot(dataOf(ctx.world), slotRef)
    if (!def) return { reason: `不知道「${echo(slotRef)}」是哪個部位` }
    const hit = worn.find((w) => w.slots[0] === def.id) ?? worn.find((w) => w.slots.includes(def.id))
    if (hit && def.many) return { entries: worn.filter((w) => w.slots.includes(def.id)) }
    return hit ? { entries: [hit] } : { reason: `${def.name}沒有穿東西` }
  }
  return { reason: '沒有說脫哪件' }
}

function findPreset(ctx: ModuleContext, ref: unknown): OutfitPreset | undefined {
  const s = text(ref)
  if (!s) return undefined
  const presets = stateOf(ctx).presets
  return presets.find((p) => p.id === s) ?? presets.find((p) => sameName(p.name, s))
}

function findExtra(ctx: ModuleContext, ref: unknown): ExtraWear | undefined {
  const s = text(ref)
  if (!s) return undefined
  const extras = stateOf(ctx).extras
  return extras.find((x) => x.id === s) ?? extras.find((x) => sameName(x.label, s))
}

// ---- 穿脫的規劃 ----

interface Plan {
  on: WornEntry[]
  off: WornEntry[]
  names: Record<string, string>
}

/**
 * 依序穿上 wants：同一個部位後來的取代先穿的（含這一批裡先穿上的）；飾品這類可以戴好幾件的部位不取代；已經穿著的不動。
 * whole（換上整套）：可以戴好幾件的部位也換成這一套的，原本多戴的拿下。
 * 回傳穿上與脫下的（脫下的是原本就穿著的），以及名稱（事件摘要在物品被丟掉之後還要用）
 */
function planWear(ctx: ModuleContext, wants: { id: string; slots: string[] }[], whole = false): Plan {
  const many = manySlots(dataOf(ctx.world))
  let cur = stateOf(ctx).worn.map((w) => structuredClone(w))
  const on: WornEntry[] = []
  const off: WornEntry[] = []
  if (whole) {
    const extra = cur.filter((w) => !wants.some((x) => x.id === w.item) && w.slots.some((s) => many.has(s) && wants.some((x) => x.slots.includes(s))))
    cur = cur.filter((w) => !extra.includes(w))
    off.push(...extra)
  }
  for (const want of wants) {
    if (cur.some((w) => w.item === want.id)) continue
    for (const c of cur.filter((w) => clash(many, w.slots, want.slots))) {
      cur = cur.filter((w) => w !== c)
      const i = on.indexOf(c)
      if (i >= 0) on.splice(i, 1)
      else off.push(c)
    }
    const entry: WornEntry = { item: want.id, slots: [...want.slots] }
    cur.push(entry)
    on.push(entry)
  }
  return { on, off, names: namesOf(ctx, [...on, ...off]) }
}

function namesOf(ctx: ModuleContext, entries: WornEntry[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const w of entries) out[w.item] = invItem(ctx, w.item)?.name ?? w.item
  return out
}

/** 脫下的衣物的去處：to 有值 = 要搬進那個容器；沒有 = 留在隨身。text 給摘要（收進通勤包／收進衣櫃／拿在手上／放在這裡：床上） */
interface Stow {
  to?: string
  text: string
  /** 放在場景中時正文寫的位置（例：床上）；記進狀態，讓 AI 看得到 */
  note?: string
}

/** 脫下類指令的選填參數：放哪裡 */
interface Want {
  here: boolean
  /** 指定的容器（這裡可存取的，不是隨身） */
  box?: { id: string; name: string }
  where?: string
}

/**
 * 讀 to、where（結構檢查，不判斷合不合理）：to 是「這裡」或這裡可存取的容器（id 或名稱）；沒填、看不懂、容器不在身邊、指到隨身都當沒填，
 * 走預設的三步。where 只在 to 是「這裡」時有用，截到安全網長度
 */
function wantOf(ctx: ModuleContext, params: Record<string, unknown>): Want | null {
  const to = text(params.to)
  if (!to) return null
  if (HERE_WORDS.some((w) => sameName(w, to))) {
    const where = cut(text(params.where), WHERE_MAX)
    return { here: true, ...(where ? { where } : {}) }
  }
  const box = invContainers(ctx).find((c) => c.id === to) ?? invContainers(ctx).find((c) => sameName(c.name, to))
  if (!box || box.kind === CARRIED_KIND || !invContainerAccessible(ctx, box.id)) return null
  return { here: false, box: { id: box.id, name: box.name } }
}

/**
 * 脫下或被換下的衣物放哪裡（依序判斷，不看穿上前在哪）：
 * 0. 指令指定了去處（want：「這裡」或某個容器）→ 照指定放；
 * 1. 身上有包（穿著中、部位資料標 holdsItems、不是這次脫下的）→ 留在隨身（在包裡）；
 * 2. 沒有包，這裡有可存取的衣櫃類容器 → 搬進第一個（順序由容器清單決定）；
 * 3. 都沒有 → 留在隨身，當作拿在手上。
 * 穿著清單用「現在的穿著扣掉 off、加上 on」算，所以可以在送穿脫事件之前呼叫
 */
function stowFor(ctx: ModuleContext, on: WornEntry[], off: WornEntry[], want: Want | null = null): Stow {
  if (want?.here) return { to: HERE_TARGET, text: `放在這裡${want.where ? `：${want.where}` : ''}`, ...(want.where ? { note: want.where } : {}) }
  if (want?.box) return { to: want.box.id, text: `放進${want.box.name}` }
  const data = dataOf(ctx.world)
  const gone = new Set(off.map((w) => w.item))
  const now = [...stateOf(ctx).worn.filter((w) => !gone.has(w.item) && !on.some((o) => o.item === w.item)), ...on]
  const bag = now.find((w) => w.slots.some((s) => slotById(data, s)?.holdsItems))
  if (bag) return { text: `收進${invItem(ctx, bag.item)?.name ?? bag.item}` }
  const box = invContainers(ctx).find((c) => c.kind === WARDROBE_KIND && invContainerAccessible(ctx, c.id))
  return box ? { to: box.id, text: `收進${box.name}` } : { text: '拿在手上' }
}

/**
 * 穿脫之後的搬動（後續指令）：穿上的搬到隨身；脫下的依 stow 放（有包或沒地方放就留在隨身，不用動）。
 * 連鎖起點是萃取時略過合理性（ADR 0030），所以萃取記錄「穿了不在身邊的衣服」也成立
 */
function followUps(ctx: ModuleContext, on: WornEntry[], off: WornEntry[], stow: Stow) {
  const carried = carriedId(ctx)
  for (const w of on) {
    const it = invItem(ctx, w.item)
    if (it && it.container !== carried) ctx.dispatch('move_item', { item: w.item, to: carried })
  }
  if (!stow.to) return
  for (const w of off) {
    const it = invItem(ctx, w.item)
    if (it && it.container === carried) ctx.dispatch('move_item', { item: w.item, to: stow.to })
  }
}

// ---- 換一件、脫一件 ----

/** 推進 minutes 分鐘後不能超出遊戲能記錄的時間（結構檢查，INV-4）；不花時間的（0 分鐘）一律通過 */
function timeFits(ctx: ModuleContext, minutes: number): ValidationResult {
  return minutes > 0 && !isGameTime(ctx.state.time + minutes) ? reject('時間超出遊戲能記錄的範圍') : OK
}

const itemParams = { item: '衣物的 id 或名稱（見「穿著」與「隨身與這裡的物品」）' }
const SLOT_PARAM = '或寫部位（照「穿著部位」）'
/** 脫下時的選填去處：正文寫到衣服放在場景中才填，沒寫就不填（走包、衣櫃、拿在手上） */
const STOW_PARAMS = {
  to: '正文寫到把脫下的衣服丟在床上、扔在地上、留在某處（不在包或衣櫃裡）時填「這裡」，沒寫就不要填',
  where: '填了「這裡」時再寫位置（例：床上、椅背上、地上），可省略',
}

/** 這次穿上的裡可以戴好幾件的部位：寫進事件，reducer 才不會取代（舊事件沒有，照舊取代） */
export function manyOf(ctx: ModuleContext, on: WornEntry[]): { many?: string[] } {
  const many = manySlots(dataOf(ctx.world))
  const list = [...new Set(on.flatMap((w) => w.slots))].filter((s) => many.has(s))
  return list.length ? { many: list } : {}
}

/** 送穿脫事件（脫下的去處寫進 payload 的 stowed，給摘要）；回傳去處，後續搬動用 */
function dispatchOutfit(ctx: ModuleContext, plan: Plan, extra: Record<string, unknown>): Stow {
  const stow = stowFor(ctx, plan.on, plan.off)
  if (plan.on.length || plan.off.length) ctx.emit('outfit_changed', { on: plan.on, off: plan.off, names: plan.names, ...manyOf(ctx, plan.on), ...(plan.off.length ? { stowed: stow.text } : {}), ...extra })
  return stow
}

/** 被換下的衣物的去處（判定摘要） */
const sayOff = (cmd: Command, out: Resolution, plan: Plan, stow: Stow) => {
  if (plan.off.length) say(cmd, out, `換下了${plan.off.map((w) => plan.names[w.item]).join('、')}（${stow.text}）`)
}

function putOn(ctx: ModuleContext, cmd: Command, out: Resolution, record: boolean) {
  const t = wearTarget(ctx, cmd.params.item)
  if ('reason' in t) return
  const plan = planWear(ctx, [{ id: t.id, slots: t.slots }])
  const stow = dispatchOutfit(ctx, plan, record ? { recorded: true } : {})
  if (!record && dataOf(ctx.world).minutes.single > 0) ctx.emit('time_advanced', { minutes: dataOf(ctx.world).minutes.single })
  followUps(ctx, plan.on, plan.off, stow)
  say(cmd, out, `換上了${t.name}`)
  sayOff(cmd, out, plan, stow)
}

function takeOff(ctx: ModuleContext, cmd: Command, out: Resolution, record: boolean) {
  const f = findWorn(ctx, cmd.params)
  if ('reason' in f) return
  const names = namesOf(ctx, f.entries)
  const stow = stowFor(ctx, [], f.entries, wantOf(ctx, cmd.params))
  // placed：放在場景中時的位置描述與地點（放下時主角所在的地點），reducer 記進狀態
  ctx.emit('outfit_changed', {
    on: [],
    off: structuredClone(f.entries),
    names,
    stowed: stow.text,
    ...(stow.note ? { placed: { note: stow.note, location: ctx.state.locationId } } : {}),
    ...(record ? { recorded: true } : {}),
  })
  if (!record && dataOf(ctx.world).minutes.single > 0) ctx.emit('time_advanced', { minutes: dataOf(ctx.world).minutes.single })
  followUps(ctx, [], f.entries, stow)
  say(cmd, out, `脫下了${f.entries.map((w) => names[w.item]).join('、')}（${stow.text}）`)
}

const equip: CommandHandler = {
  type: 'equip',
  tier: 1,
  label: '穿上',
  description: '穿上一件衣物或飾品（引擎決定花多少時間）；飾品與穿環可以同時戴好幾件，要換掉原本那件時另外脫下它',
  params: itemParams,
  judged: true,
  // 萃取寫「她換上襯衫」：照正文記錄，不花時間、不檢查存取
  recordAs: (cmd) => ({ ...cmd, type: 'wear', params: { item: cmd.params.item } }),
  validate(ctx, cmd) {
    const t = wearTarget(ctx, cmd.params.item)
    if ('reason' in t) return reject(t.reason)
    if (wornEntry(ctx, t.id)) return reject(`已經穿著${t.name}`)
    return timeFits(ctx, dataOf(ctx.world).minutes.single)
  },
  plausibility(ctx, cmd) {
    const t = wearTarget(ctx, cmd.params.item)
    const it = 'reason' in t ? null : invItem(ctx, t.id)
    if (!it || invAccessible(ctx, it.id)) return OK
    return reject(`${it.name}不在身邊（在${containerName(ctx, it.container)}）`)
  },
  resolve: (ctx, cmd, out) => putOn(ctx, cmd, out, false),
}

const unequip: CommandHandler = {
  type: 'unequip',
  tier: 1,
  label: '脫下',
  description: '脫下身上的一件衣物或飾品（引擎決定花多少時間）',
  params: { ...itemParams, slot: SLOT_PARAM, ...STOW_PARAMS },
  judged: true,
  recordAs: (cmd) => ({ ...cmd, type: 'take_off', params: { item: cmd.params.item, slot: cmd.params.slot, to: cmd.params.to, where: cmd.params.where } }),
  validate(ctx, cmd) {
    const f = findWorn(ctx, cmd.params)
    return 'reason' in f ? reject(f.reason) : timeFits(ctx, dataOf(ctx.world).minutes.single)
  },
  resolve: (ctx, cmd, out) => takeOff(ctx, cmd, out, false),
}

// ---- 整套 ----

/** 套裝裡現在能穿的：存在、是衣物、（要檢查存取時）拿得到；缺的列出名稱與在哪 */
function presetWants(ctx: ModuleContext, preset: OutfitPreset, needAccess: boolean) {
  const wants: { id: string; slots: string[] }[] = []
  const missing: string[] = []
  let gone = 0
  for (const id of preset.items) {
    const it = invItem(ctx, id)
    const slots = it ? slotsOf(ctx, id) : []
    if (!it || !slots.length) {
      gone += 1
      continue
    }
    if (needAccess && !invAccessible(ctx, id)) {
      missing.push(`${it.name}（在${containerName(ctx, it.container)}）`)
      continue
    }
    wants.push({ id, slots })
  }
  return { wants, missing, gone }
}

/** 套裝的額外服飾（只存有物品的）：還沒配戴、物品還在的補上 */
function presetExtras(ctx: ModuleContext, preset: OutfitPreset, needAccess: boolean) {
  const have = new Set(stateOf(ctx).extras.map((x) => x.item).filter(Boolean))
  return (preset.extras ?? []).filter((x) => x.item && !have.has(x.item) && !!invItem(ctx, x.item) && (!needAccess || invAccessible(ctx, x.item)))
}

function putOnPreset(ctx: ModuleContext, cmd: Command, out: Resolution, record: boolean) {
  const preset = findPreset(ctx, cmd.params.preset)
  if (!preset) return
  const { wants, missing } = presetWants(ctx, preset, !record)
  const plan = planWear(ctx, wants, true)
  const stow = dispatchOutfit(ctx, plan, { preset: preset.name, ...(record ? { recorded: true } : {}) })
  const prev = stateOf(ctx).disarray
  if (prev) ctx.emit('disarray_set', { note: '', previous: prev })
  for (const x of presetExtras(ctx, preset, !record)) ctx.emit('extra_added', { extra: { ...structuredClone(x), id: `ex${ctx.state.nextSeq}` } })
  if (!record && dataOf(ctx.world).minutes.outfit > 0) ctx.emit('time_advanced', { minutes: dataOf(ctx.world).minutes.outfit })
  followUps(ctx, plan.on, plan.off, stow)
  const now = stateOf(ctx).worn
  const nameOf = (id: string) => plan.names[id] ?? invItem(ctx, id)?.name ?? id
  const worn = wants.filter((w) => now.some((x) => x.item === w.id)).map((w) => nameOf(w.id))
  say(cmd, out, `換上了${preset.name}${worn.length ? `（${worn.join('、')}）` : ''}`)
  sayOff(cmd, out, plan, stow)
  if (missing.length) say(cmd, out, `${preset.name}少了：${missing.join('、')}`)
}

const equipOutfit: CommandHandler = {
  type: 'equip_outfit',
  tier: 1,
  label: '換上套裝',
  description: '換上一整套記好的套裝（引擎決定花多少時間，缺的件數會列出）：玩家只說套裝名稱，或只說換上班的、休假的衣服而沒講穿哪些時用；玩家講出要穿的衣物或樣子（例：男裝、白襯衫配西裝褲）時不用套裝，照玩家說的一件一件用 equip',
  params: { preset: '套裝的 id 或名稱（見「套裝」）' },
  judged: true,
  recordAs: (cmd) => ({ ...cmd, type: 'wear', params: { preset: cmd.params.preset } }),
  validate(ctx, cmd) {
    const preset = findPreset(ctx, cmd.params.preset)
    if (!preset) return reject('沒有這個套裝')
    const { wants } = presetWants(ctx, preset, false)
    if (!wants.length) return reject(`${preset.name}一件衣物都沒有了`)
    const plan = planWear(ctx, wants, true)
    if (!plan.on.length && !plan.off.length) return reject(`已經穿著${preset.name}`)
    return timeFits(ctx, dataOf(ctx.world).minutes.outfit)
  },
  plausibility(ctx, cmd) {
    const preset = findPreset(ctx, cmd.params.preset)
    if (!preset) return OK
    return presetWants(ctx, preset, true).wants.length ? OK : reject(`${preset.name}一件都不在身邊`)
  },
  resolve: (ctx, cmd, out) => putOnPreset(ctx, cmd, out, false),
}

// ---- 萃取記錄（不花時間、不檢查存取） ----

const wear: CommandHandler = {
  type: 'wear',
  tier: 2,
  label: '穿上',
  description: '正文裡主角穿上、換上了衣物或一整套套裝（包含重新穿上剛脫下的；飾品與穿環可以同時戴好幾件，被換掉的另外記 take_off）：照正文記下（時間由正文同步記）',
  params: { ...itemParams, preset: '正文換上的就是某一套套裝裡的那些衣物時，寫套裝的 id 或名稱（見「套裝」）。正文寫的是別的衣物或樣子（例：裙子換成西裝褲）就不寫，用 item 一件一件記' },
  sources: ['extraction'],
  validate(ctx, cmd) {
    if (text(cmd.params.preset)) {
      const preset = findPreset(ctx, cmd.params.preset)
      if (!preset) return reject('沒有這個套裝')
      const { wants } = presetWants(ctx, preset, false)
      if (!wants.length) return reject(`${preset.name}一件衣物都沒有了`)
      const plan = planWear(ctx, wants, true)
      return plan.on.length || plan.off.length ? OK : reject(`已經穿著${preset.name}`)
    }
    const t = wearTarget(ctx, cmd.params.item)
    if ('reason' in t) return reject(t.reason)
    return wornEntry(ctx, t.id) ? reject(`已經穿著${t.name}`) : OK
  },
  resolve(ctx, cmd, out) {
    if (text(cmd.params.preset)) putOnPreset(ctx, cmd, out, true)
    else putOn(ctx, cmd, out, true)
  },
}

const takeOffCmd: CommandHandler = {
  type: 'take_off',
  tier: 2,
  label: '脫下',
  description: '正文裡主角脫下了衣物或飾品：照正文記下（時間由正文同步記）',
  params: { ...itemParams, slot: SLOT_PARAM, ...STOW_PARAMS },
  sources: ['extraction'],
  validate(ctx, cmd) {
    const f = findWorn(ctx, cmd.params)
    return 'reason' in f ? reject(f.reason) : OK
  },
  resolve: (ctx, cmd, out) => takeOff(ctx, cmd, out, true),
}

// ---- 套裝 ----

const savePreset: CommandHandler = {
  type: 'save_outfit_preset',
  tier: 1,
  label: '記下套裝',
  description: '把現在身上的穿搭記成一個套裝（同名的取代）',
  params: { name: '套裝的名稱（例：上班裝）' },
  sources: ['ui', 'intent'],
  validate(ctx, cmd) {
    if (!cut(text(cmd.params.name), NAME_MAX)) return reject('沒有套裝的名稱')
    return stateOf(ctx).worn.length ? OK : reject('沒有穿衣服，記不了')
  },
  resolve(ctx, cmd) {
    const st = stateOf(ctx)
    const name = cut(text(cmd.params.name), NAME_MAX)
    const replaced = st.presets.find((p) => sameName(p.name, name))
    // 額外服飾只記有物品實例的（05 §4.4）
    const extras = st.extras
      .filter((x) => x.item)
      .map(({ id: _id, until: _until, ...rest }) => structuredClone(rest))
    const preset: OutfitPreset = { id: replaced?.id ?? `pre${ctx.state.nextSeq}`, name, items: st.worn.map((w) => w.item), ...(extras.length ? { extras } : {}) }
    ctx.emit('preset_saved', { preset, ...(replaced ? { replaced: structuredClone(replaced) } : {}) })
  },
}

const deletePreset: CommandHandler = {
  type: 'delete_outfit_preset',
  tier: 1,
  label: '刪掉套裝',
  description: '刪掉一個記好的套裝',
  params: { preset: '套裝的 id 或名稱（見「套裝」）' },
  sources: ['ui', 'intent'],
  validate: (ctx, cmd) => (findPreset(ctx, cmd.params.preset) ? OK : reject('沒有這個套裝')),
  resolve(ctx, cmd) {
    const preset = findPreset(ctx, cmd.params.preset)!
    ctx.emit('preset_deleted', { preset: structuredClone(preset) })
  },
}

// ---- 額外服飾 ----

/** 風格：清單，或用頓號、逗號隔開的文字 */
function styleList(v: unknown): string[] {
  const raw = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[、,，;；]/) : []
  return raw.map((x) => text(x)).filter(Boolean)
}

const addExtra: CommandHandler = {
  type: 'add_extra_wear',
  tier: 2,
  label: '配戴',
  description: '主角身上多了難以歸類的東西（綁上的緞帶、身體彩繪、貼紙、項圈式飾品、客人要求戴上的道具），一般同時不超過 8 件，不戴了先用 remove_extra_wear 拿掉',
  params: {
    label: '是什麼（例：綁在左手腕的紅緞帶）',
    position: '在哪裡（例：左手腕）',
    layer: 'skin 貼膚、under 衣物內（旁人看不到）、over 衣物外（省略：over）',
    item: '對應的物品 id（可省略）',
    style: '風格清單（例：可愛、性感，可省略）',
    exposureDelta: '對暴露度的增減（例：10，可省略）',
    identifying: '可以認出身分的特徵（例：公司工作證，可省略）',
    hours: '幾小時後自己消失（彩繪、貼紙，可省略）',
  },
  validate(ctx, cmd) {
    const label = cut(text(cmd.params.label), LABEL_MAX)
    const position = cut(text(cmd.params.position), POSITION_MAX)
    if (!label) return reject('沒有寫是什麼')
    if (!position) return reject('沒有寫戴在哪裡')
    if (text(cmd.params.item) && !invItem(ctx, invFind(ctx, cmd.params.item) ?? '')) return reject('沒有這個東西')
    if (cmd.params.exposureDelta !== undefined && cmd.params.exposureDelta !== '' && !Number.isFinite(Number(cmd.params.exposureDelta))) return reject('暴露度的增減看不懂')
    if (cmd.params.hours !== undefined && cmd.params.hours !== '') {
      const h = Number(cmd.params.hours)
      if (!Number.isFinite(h) || h <= 0 || !isGameTime(ctx.state.time + Math.round(h * 60))) return reject('期限無效')
    }
    // 同一件事不重複記
    if (stateOf(ctx).extras.some((x) => nameKey(x.label) === nameKey(label) && nameKey(x.position) === nameKey(position))) return reject(`已經戴著${label}`)
    return OK
  },
  resolve(ctx, cmd) {
    const p = cmd.params
    const itemId = text(p.item) ? (invFind(ctx, p.item) ?? undefined) : undefined
    const style = styleList(p.style)
    const delta = p.exposureDelta !== undefined && p.exposureDelta !== '' ? Math.round(clamp(Number(p.exposureDelta), -100, 100)) : undefined
    const identifying = cut(text(p.identifying), LABEL_MAX)
    const hours = p.hours !== undefined && p.hours !== '' ? Number(p.hours) : undefined
    const extra: ExtraWear = {
      id: `ex${ctx.state.nextSeq}`,
      label: cut(text(p.label), LABEL_MAX),
      position: cut(text(p.position), POSITION_MAX),
      layer: layerOf(p.layer),
      ...(itemId ? { item: itemId } : {}),
      ...(style.length ? { style } : {}),
      ...(delta ? { exposureDelta: delta } : {}),
      ...(identifying ? { identifying } : {}),
      ...(hours !== undefined ? { until: ctx.state.time + Math.round(hours * 60) } : {}),
    }
    ctx.emit('extra_added', { extra })
  },
}

const removeExtra: CommandHandler = {
  type: 'remove_extra_wear',
  tier: 1,
  label: '拿掉配戴',
  description: '拿掉身上配戴的額外服飾（緞帶、貼紙、道具……）',
  params: { extra: '額外服飾的 id 或名稱（見「額外」）' },
  validate: (ctx, cmd) => (findExtra(ctx, cmd.params.extra) ? OK : reject('沒有戴著這個東西')),
  resolve(ctx, cmd) {
    const x = findExtra(ctx, cmd.params.extra)!
    ctx.emit('extra_removed', { extra: structuredClone(x) })
  },
}

// ---- 凌亂與整理 ----

const setDisarray: CommandHandler = {
  type: 'set_disarray',
  tier: 2,
  label: '衣著凌亂',
  description: '主角的衣著或儀容亂了、或整理好了',
  params: { note: '衣著哪裡亂（例：襯衫扣子開了兩顆、頭髮亂了），整理好了寫空字串' },
  validate(ctx, cmd) {
    if (typeof cmd.params.note !== 'string') return reject('沒有寫衣著哪裡亂')
    const note = cut(text(cmd.params.note), NOTE_MAX)
    return note === (stateOf(ctx).disarray ?? '') ? reject(note ? '衣著已經是這樣' : '衣著本來就很整齊') : OK
  },
  resolve(ctx, cmd) {
    ctx.emit('disarray_set', { note: cut(text(cmd.params.note), NOTE_MAX), previous: stateOf(ctx).disarray ?? '' })
  },
}

const tidyUp: CommandHandler = {
  type: 'tidy_up',
  tier: 1,
  label: '整理衣著',
  description: '整理衣著與儀容（引擎決定花多少時間）',
  params: {},
  sources: ['ui', 'intent'],
  judged: true,
  validate: (ctx) => (stateOf(ctx).disarray ? timeFits(ctx, dataOf(ctx.world).minutes.tidy) : reject('衣著已經很整齊')),
  resolve(ctx, cmd, out) {
    ctx.emit('disarray_set', { note: '', previous: stateOf(ctx).disarray ?? '', tidy: true })
    if (dataOf(ctx.world).minutes.tidy > 0) ctx.emit('time_advanced', { minutes: dataOf(ctx.world).minutes.tidy })
    say(cmd, out, '整理了衣著')
  },
}

// ---- 洗衣 ----

export interface WashTarget {
  id: string
  name: string
  kinds: string[]
}

/** 可存取、是衣物、身上有「洗了會消失」的標記的物品 */
export function washTargets(ctx: ModuleContext): WashTarget[] {
  const out: WashTarget[] = []
  for (const it of invItems(ctx)) {
    if (!invAccessible(ctx, it.id) || !wearableOf(ctx, it.id)) continue
    const kinds = invMarks(ctx, it.id).filter((m) => m.washable).map((m) => m.kind)
    if (kinds.length) out.push({ id: it.id, name: it.name, kinds })
  }
  return out
}

export const inLaundry = (ctx: ModuleContext) => dataOf(ctx.world).laundry.includes(ctx.state.locationId)

const washClothes: CommandHandler = {
  type: 'wash_clothes',
  tier: 1,
  label: '洗衣服',
  description: '把身邊髒了的衣服洗乾淨（要在有地方洗衣服的地點，引擎決定花多少時間）',
  params: {},
  sources: ['ui', 'intent'],
  judged: true,
  validate: (ctx) => timeFits(ctx, dataOf(ctx.world).minutes.wash),
  plausibility(ctx) {
    if (!inLaundry(ctx)) return reject('這裡沒有地方洗衣服')
    return washTargets(ctx).length ? OK : reject('沒有要洗的衣服')
  },
  resolve(ctx, cmd, out) {
    const targets = washTargets(ctx)
    if (dataOf(ctx.world).minutes.wash > 0) ctx.emit('time_advanced', { minutes: dataOf(ctx.world).minutes.wash })
    for (const t of targets) for (const kind of t.kinds) ctx.dispatch('clear_item_mark', { item: t.id, mark: kind })
    say(cmd, out, `洗了衣服（${targets.map((t) => t.name).join('、')}）`)
  },
}

export const wardrobeCommands: CommandHandler[] = [equip, unequip, equipOutfit, wear, takeOffCmd, savePreset, deletePreset, addExtra, removeExtra, setDisarray, tidyUp, washClothes]

export { findWorn, findPreset, findExtra, wornEntry }
