// hours：營業時段與氛圍——地點依一天的時段開放，到達時沒開的不能去（04 章 §5、§13；工單 M4-hours；ADR 0039 §5）。
//
// - 世界資料 world.modules.hours：places[地點 id] = { open?: 時段 id[], ambiance?: { 時段 id: 一句話 } }；沒有 open 的地點一直開。
//   時段 id 來自世界包的 dayParts，沒有時用框架預設。沒有資料時一律開。
// - 一個地點開不開 = 它自己與每一層上層（core.space.ancestors）有 open 的都包含這個時間的時段。
// - 規則 hours.move（合理性，只擋介面與意圖解析的移動）：用到達時間（現在 + core.space.route 的分鐘）判斷；
//   萃取記錄的到達不擋（正文寫了就照記，INV-54）。沒有狀態、不發事件。
//   移動帶了同行的人（params.with 非空）時不擋，不看對方是誰：有人帶著進沒營業的地方（老闆、店員、熟人）是常有的事；
//   「誰才算真的帶路」交給意圖解析的提示（hours.with），程式只做結構檢查（使用者決定 2026-12-18）。地圖移動沒有同行的人，照舊用到達時間灰掉。
//   員工例外（04 章 §5、決定 D16、INV-68）：貢獻點 hoursPass(地點 id) → { why } | null（本模組收集，由組織模組貢獻；形狀不對的值略過）。
//   目的地通過時 hours.move 不擋、地圖註記改寫「營業時間外（why）」；「在那裡工作的人」含不含下層由貢獻者決定。本模組不認得組織。
// - 給 AI：現在時段的氛圍（這裡與上層）、這一層各單位的實際營業鐘點與現在開不開（「18:00–02:00（現在沒開）」；相連時段合併、跨午夜照寫）。
// - 貢獻點 placeNote（core.space 收集）：地圖上的「到達時營業中」「到達時沒開（晚上開）」——和 hours.move 同一個時間（到達時間）。
// - 查詢：hours.isOpen、hours.openParts、hours.openChildren、hours.ambiance。
// 不讀地點標籤（INV-56）；不寫世界觀名詞（地點與時段的文字都在世界包）。

import type { GameModule, ModuleContext } from '../../../kernel'
import { dayPartOf, spaceAfter } from '../../../kernel'
import { dayPartsOf, HOURS_ID, hoursDataProblems, openSpans, partNames, placesOf } from './data'

export { HOURS_ID } from './data'
export type { HoursData, PlaceHours } from './data'

// ---- 小工具 ----

const timeArg = (ctx: ModuleContext, t: unknown): number => (typeof t === 'number' && Number.isFinite(t) ? t : ctx.state.time)
const ancestorsOf = (ctx: ModuleContext, id: string): string[] => ctx.query<string[]>('core.space.ancestors', id) ?? []
const childrenOf = (ctx: ModuleContext, id: string): string[] => ctx.query<string[]>('core.space.children', id) ?? []
const nameOf = (ctx: ModuleContext, id: string): string => ctx.query<{ name: string }>('core.space.find', id)?.name ?? id
const ownOpen = (ctx: ModuleContext, id: string): string[] | undefined => placesOf(ctx.world)[id]?.open

/** 這個地點自己的開放時段包含 t 所在的時段嗎（沒有 open：一直開） */
const openAt = (ctx: ModuleContext, id: string, t: number): boolean => {
  const open = ownOpen(ctx, id)
  return !open || open.includes(dayPartOf(ctx.world.dayParts, t).id)
}

/** 最先擋住的那一層：地點本身，否則最近的上層；都開著回傳 null */
function blocker(ctx: ModuleContext, id: string, t: number): { id: string; open: string[] } | null {
  for (const layer of [id, ...ancestorsOf(ctx, id)]) {
    const open = ownOpen(ctx, layer)
    if (open && !openAt(ctx, layer, t)) return { id: layer, open }
  }
  return null
}

const routeOf = (ctx: ModuleContext, to: string) => ctx.query<{ minutes: number } | null>('core.space.route', ctx.state.locationId, to)
/** 從現在的地點走到 to 的到達時間（走不到：現在） */
const arrivalAt = (ctx: ModuleContext, to: string): number => ctx.state.time + (routeOf(ctx, to)?.minutes ?? 0)

/**
 * 貢獻點 hoursPass（本模組收集）：參數 locId；值 { why: 非空字串 }（例：主角在那裡工作）。
 * 有任何一個貢獻通過就算通過，取第一個的 why；形狀不對的值略過
 */
export const HOURS_PASS_POINT = 'hoursPass'
function passOf(ctx: ModuleContext, id: string): { why: string } | null {
  for (const c of ctx.gather<{ why?: unknown }>(HOURS_PASS_POINT, id)) {
    const v = c.value
    if (v && typeof v === 'object' && typeof v.why === 'string' && v.why.trim()) return { why: v.why.trim() }
  }
  return null
}

const isOpen = (ctx: ModuleContext, id: string, t: number): boolean => !blocker(ctx, id, t)
/** 灰掉的理由與地圖註記共用：都是用到達時間判斷的 */
const closedText = (ctx: ModuleContext, open: string[]) => `到達時沒開（${partNames(ctx.world, open)}開）`

/** 這個地點與上層在 t 所在時段的氛圍句子，近的在前 */
function ambianceOf(ctx: ModuleContext, id: string, t: number): string[] {
  const part = dayPartOf(ctx.world.dayParts, t).id
  const data = placesOf(ctx.world)
  return [id, ...ancestorsOf(ctx, id)].map((l) => data[l]?.ambiance?.[part]).filter((s): s is string => !!s)
}

const END_MARK = /[。！？!?…」』）)]$/
const sentence = (s: string): string => (END_MARK.test(s) ? s : `${s}。`)

// ---- 給 AI ----

function ambianceText(ctx: ModuleContext): string | null {
  const lines = ambianceOf(ctx, ctx.state.locationId, ctx.state.time)
  if (!lines.length) return null
  return `此刻（${dayPartOf(ctx.world.dayParts, ctx.state.time).name}）：${lines.map(sentence).join('')}`
}

/** 一個地點的營業鐘點與現在開不開，例「KTV：18:00–02:00（現在沒開）」；鐘點對不上時段（資料壞了）就只寫時段名 */
function hoursLine(ctx: ModuleContext, id: string, label: string, t: number): string {
  const open = ownOpen(ctx, id) ?? []
  const span = openSpans(ctx.world, open) || partNames(ctx.world, open)
  return `${label}：${span}（${isOpen(ctx, id, t) ? '現在開著' : '現在沒開'}）`
}

/**
 * 這一層有 open 的單位，各寫實際營業鐘點（開著的排前面）：目前地點底下的；沒有的話（目前地點自己是單位）看它的上層底下的（不含自己）。
 * 目前地點自己有 open 時另寫「這裡」一行
 */
function unitsText(ctx: ModuleContext): string | null {
  const here = ctx.state.locationId
  const withOpen = (parent: string) => childrenOf(ctx, parent).filter((c) => c !== here && ownOpen(ctx, c))
  let units = withOpen(here)
  if (!units.length) {
    const up = ancestorsOf(ctx, here)[0]
    if (up) units = withOpen(up)
  }
  const t = ctx.state.time
  const lines = [...units.filter((u) => isOpen(ctx, u, t)), ...units.filter((u) => !isOpen(ctx, u, t))].map((u) => hoursLine(ctx, u, nameOf(ctx, u), t))
  if (ownOpen(ctx, here)) lines.unshift(hoursLine(ctx, here, '這裡', t))
  return lines.length ? lines.join('\n') : null
}

// ---- 模組 ----

export const hoursModule: GameModule = {
  id: HOURS_ID,
  name: '營業時段',
  tier: 'common',
  chapter: '04 章',
  dependencies: ['core.space', 'core.time'],
  checkData: (world) => hoursDataProblems(world),
  validators: [
    {
      // 合理性：到達時間（現在 + 路程）目的地或它的上層沒開 → 拒絕；萃取不查（正文寫了就照記，INV-54）。
      // 只擋玩家的行動（介面、意圖解析）；系統、導演與後續指令不擋（同 body.blocks，INV-13、INV-27）；帶了同行的人也不擋
      id: 'hours.move',
      appliesTo: ['move'],
      plausibility: true,
      check(ctx, cmd) {
        if ((cmd.source !== 'ui' && cmd.source !== 'intent') || cmd.parentCommandId !== undefined) return { ok: true }
        // 有同行的人帶著：不擋（只看有沒有，不看是誰）
        const w = cmd.params.with
        if (Array.isArray(w) ? w.some((x) => String(x).trim()) : typeof w === 'string' && w.trim()) return { ok: true }
        const to = String(cmd.params.to ?? '')
        if (!routeOf(ctx, to)) return { ok: true }
        const b = blocker(ctx, to, arrivalAt(ctx, to))
        if (b && passOf(ctx, to)) return { ok: true }
        return b ? { ok: false, severity: 'reject', reason: `${spaceAfter(nameOf(ctx, b.id))}${closedText(ctx, b.open)}` } : { ok: true }
      },
    },
  ],
  prompt: [
    {
      // 給意圖解析：with 只在真的有人帶主角進去時填（程式只檢查有沒有同行的人，不看是誰）
      id: 'hours.with',
      title: '帶路',
      placement: 'setting',
      tasks: ['intent'],
      order: 30,
      render: (ctx) =>
        Object.values(placesOf(ctx.world)).some((p) => p.open)
          ? '有些地點只在特定時段營業。移動的 with 只在真的有人帶主角進去（老闆、店員、熟人帶進沒營業的地方）時才填；只是一起走、一起聊天的人不算。'
          : null,
    },
    { id: 'hours.ambiance', title: '此刻的氛圍', placement: 'state', tasks: ['narration'], order: 30, render: ambianceText },
    { id: 'hours.units', title: '這一層的營業', placement: 'state', tasks: ['narration'], order: 31, render: unitsText },
  ],
  queries: {
    /** (地點, 時間?) → boolean：地點與上層在那個時間都開著（時間省略用現在） */
    isOpen: (ctx, id, t) => isOpen(ctx, String(id), timeArg(ctx, t)),
    /** 地點自己的開放時段 id；一直開時 null */
    openParts: (ctx, id) => {
      const open = ownOpen(ctx, String(id))
      return open ? [...open] : null
    },
    /** 直接下層裡開著的 id（沒有 open 的也算開著，除非上層沒開） */
    openChildren: (ctx, id, t) => childrenOf(ctx, String(id)).filter((c) => isOpen(ctx, c, timeArg(ctx, t))),
    /** 這裡與上層的氛圍句子，近的在前 */
    ambiance: (ctx, id, t) => ambianceOf(ctx, String(id), timeArg(ctx, t)),
    /** 這個世界的時段（依一天裡的順序）：[{ id, name }] */
    dayParts: (ctx) => dayPartsOf(ctx.world).map((p) => ({ ...p })),
  },
  contributes: {
    // 地圖註記（用到達時間：現在 + 路程，和 hours.move 灰掉的判斷同一個時間）：自己的 open 開著「到達時營業中」；
    // 最先擋住的那一層（自己或上層）沒開時寫它的那一句；沒有 open 且上層也沒擋：null
    placeNote(ctx, id: string) {
      const b = blocker(ctx, id, arrivalAt(ctx, id))
      if (b) {
        const pass = passOf(ctx, id)
        return { text: pass ? `營業時間外（${pass.why}）` : closedText(ctx, b.open), icon: 'clock' }
      }
      return ownOpen(ctx, id) ? { text: '到達時營業中', icon: 'clock' } : null
    },
  },
}
