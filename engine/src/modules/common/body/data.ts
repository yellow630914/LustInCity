// body 的型別、世界資料（world.modules.body）與開局（world.start.modules.body）的讀取（07 章 §2；工單 M3-body）。
//
// 世界資料不信任：讀進來時型別不對的欄位丟掉、數字夾值，缺的用預設（預設是一般的中文詞，不含世界觀名詞）。
// World 載入後不變，解析結果用 WeakMap 快取。checkData 只回報「格式錯」的資料；缺資料用預設，不算問題。

import type { GameTime, World } from '../../../kernel'
import { ALWAYS_COMMANDS, clipText, nameKey, parseClock } from '../../../kernel'

export const BODY_ID = 'body'

// ---- 狀態 ----

export interface StatusTag {
  /** 'st' + 加入時的事件序號；開局的是 'st0_1'、'st0_2'… */
  id: string
  name: string
  /** 給 AI 的一句描述 */
  description?: string
  since: GameTime
  /** 到期的遊戲時間；null = 要治療才會好 */
  until: GameTime | null
  /** 用了哪個範本（資料的 statusTemplates[].id） */
  template?: string
  /** 效果（07 §2.4 的效果種類）：精力上限的增減 */
  staminaMax?: number
  /** 睡覺恢復量的增減（每次睡覺加減一次） */
  recovery?: number
  /** 每天壓力的增減 */
  stressDaily?: number
  /** 別人看得出來的樣子（外觀的貢獻點用） */
  look?: string
  /** 暫時不能做的行動（指令 type 清單；合理性檢查擋，萃取不擋） */
  blocks?: string[]
  visible: boolean
}

export interface Experience {
  /** 開放的短鍵（AI 自訂；同一類事用同一個鍵） */
  key: string
  /** 第一次的那一句描述 */
  context: string
  /** 哪一類（EXPERIENCE_KINDS）；沒寫（舊存檔）當生活 */
  kind?: ExperienceKind
  /** 和誰（名字） */
  with?: string
  first: GameTime
  count: number
  last: GameTime
}

export const EXPERIENCE_KINDS = ['生活', '直播', '親密', '服務'] as const
export type ExperienceKind = (typeof EXPERIENCE_KINDS)[number]

export interface BodyState {
  stamina: number
  stress: number
  statuses: StatusTag[]
  experiences: Experience[]
}

// ---- 世界資料 ----

/** 值 ≥ min 的最後一個（依 min 由小到大排） */
export interface Band {
  min: number
  label: string
}

export interface StatusTemplate {
  id: string
  name: string
  aliases?: string[]
  description?: string
  /** 幾小時後自己好；和 untilTreated 擇一；都沒有時用 defaultHours */
  hours?: number
  untilTreated?: boolean
  staminaMax?: number
  recovery?: number
  stressDaily?: number
  look?: string
  blocks?: string[]
  visible?: boolean
}

export interface BodyData {
  bands: { stamina: Band[]; stress: Band[] }
  /**
   * wakeMinute：wake 換算成一天裡的分鐘（讀進來時算好）。
   * nightHours：一晚照常睡幾小時（0 < x ≤ 24，預設 8）：夜晚是起床時刻之前 nightHours 小時到起床時刻；
   * 等待（wait）把整個夜晚包含在內時算她照常睡了這幾小時（07 §2.2、ADR 0043）
   */
  sleep: { perHour: number; wake: string; wakeMinute: number; nightHours: number; stressPenaltyAt: number; stressPenalty: number }
  slump: { resetTo: number; tag: string; blocks: string[] }
  exhausted: { tag: string }
  /** 標籤沒給期限、範本也沒有時，幾小時後自己好 */
  defaultHours: number
  statusTemplates: StatusTemplate[]
}

export interface StartStatus {
  name: string
  hours?: number
  untilTreated?: boolean
  template?: string
  description?: string
}

export interface BodyStart {
  stamina?: number
  stress?: number
  statuses?: StartStatus[]
}

/** 結構上的安全網（不是故事上的限制，ADR 0019、0021） */
export const NAME_MAX = 40
export const TEXT_MAX = 200
export const REASON_TEXT_MAX = 80
const BLOCKS_MAX = 20

const DEFAULT_BANDS = {
  stamina: [
    { min: 0, label: '筋疲力盡' },
    { min: 21, label: '疲憊' },
    { min: 51, label: '尚可' },
  ],
  stress: [
    { min: 0, label: '平靜' },
    { min: 40, label: '緊繃' },
    { min: 70, label: '壓力很大' },
  ],
}
const DEFAULT_WAKE = '07:00'
/** 一晚照常睡幾小時（07 §2.2「8 小時 ≈ 80」） */
const DEFAULT_NIGHT_HOURS = 8
const nightHoursOk = (n: number | undefined): n is number => n !== undefined && n > 0 && n <= 24
export const DEFAULT_START = { stamina: 80, stress: 20 }

// ---- 小工具 ----

export const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null)

/** 有限的數字（數字或寫成數字的字串）；其他回傳 undefined */
export function num(v: unknown): number | undefined {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v)
    return Number.isFinite(n) ? n : undefined
  }
  return undefined
}

/** 非空白的文字（截到安全網） */
export function text(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string') return undefined
  const t = v.trim()
  return t ? clipText(t, max) : undefined
}

/** 字串清單：不是字串的項目丟掉，去重、截長；不是清單回傳 undefined */
export function textList(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined
  const out: string[] = []
  for (const x of v) {
    const t = text(x, NAME_MAX)
    if (t && !out.includes(t) && out.length < BLOCKS_MAX) out.push(t)
  }
  return out
}

/**
 * 標籤的 blocks（暫時不能做的行動）：文字清單，去掉 kernel 內建、永遠要能用的指令（回答確認、撤銷、結束場景；ALWAYS_COMMANDS，ADR 0036）。
 * 結構檢查，不判斷合不合理；模組讀不到「有哪些指令已登錄」，不認得的名稱留著（不會有指令對得上，不造成影響）。
 * 世界資料的範本、擺爛日標籤與 AI 加的標籤都走這一個（審查 M-1、ADR 0031 §9）
 */
export function blocksOf(v: unknown): string[] | undefined {
  return textList(v)?.filter((t) => !ALWAYS_COMMANDS.has(t))
}

export const clampInt = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(v)))

function bandsOf(v: unknown, fallback: Band[]): Band[] {
  if (!Array.isArray(v)) return fallback
  const bands: Band[] = []
  for (const x of v) {
    const o = obj(x)
    const min = num(o?.min)
    const label = text(o?.label, NAME_MAX)
    if (min !== undefined && label) bands.push({ min, label })
  }
  bands.sort((a, b) => a.min - b.min)
  return bands.length ? bands : fallback
}

/** 數值落在哪一檔的字（低於第一檔時用第一檔） */
export function bandLabel(bands: Band[], value: number): string {
  let label = bands[0]?.label ?? ''
  for (const b of bands) if (value >= b.min) label = b.label
  return label
}

/** 效果數值（精力上限、恢復量、每天壓力）：整數，夾在 ±100（值域；精力與壓力本來就是 0–100） */
export const effect = (v: unknown) => {
  const n = num(v)
  return n === undefined ? undefined : clampInt(n, -100, 100)
}

// ---- 世界資料 ----

function templateOf(v: unknown): StatusTemplate | null {
  const o = obj(v)
  const id = text(o?.id, NAME_MAX)
  const name = text(o?.name, NAME_MAX)
  if (!o || !id || !name) return null
  const aliases = textList(o.aliases)
  const description = text(o.description, TEXT_MAX)
  const hours = num(o.hours)
  const untilTreated = o.untilTreated === true
  const look = text(o.look, TEXT_MAX)
  const blocks = blocksOf(o.blocks)
  const t: StatusTemplate = { id, name }
  if (aliases?.length) t.aliases = aliases
  if (description) t.description = description
  if (untilTreated) t.untilTreated = true
  else if (hours !== undefined && hours > 0) t.hours = hours
  for (const k of ['staminaMax', 'recovery', 'stressDaily'] as const) {
    const n = effect(o[k])
    if (n !== undefined) t[k] = n
  }
  if (look) t.look = look
  if (blocks?.length) t.blocks = blocks
  if (typeof o.visible === 'boolean') t.visible = o.visible
  return t
}

export function parseBodyData(raw: unknown): BodyData {
  const o = obj(raw) ?? {}
  const bands = obj(o.bands) ?? {}
  const sleep = obj(o.sleep) ?? {}
  const slump = obj(o.slump) ?? {}
  const exhausted = obj(o.exhausted) ?? {}
  const wakeText = text(sleep.wake, 20)
  const wakeParsed = wakeText ? parseClock(wakeText) : undefined
  const perHour = num(sleep.perHour)
  const nightHours = num(sleep.nightHours)
  const penaltyAt = num(sleep.stressPenaltyAt)
  const penalty = num(sleep.stressPenalty)
  const resetTo = num(slump.resetTo)
  const defaultHours = num(o.defaultHours)
  const templates: StatusTemplate[] = []
  if (Array.isArray(o.statusTemplates))
    for (const x of o.statusTemplates) {
      const t = templateOf(x)
      if (t && !templates.some((y) => y.id === t.id)) templates.push(t)
    }
  return {
    bands: { stamina: bandsOf(bands.stamina, DEFAULT_BANDS.stamina), stress: bandsOf(bands.stress, DEFAULT_BANDS.stress) },
    sleep: {
      perHour: perHour !== undefined && perHour >= 0 ? perHour : 10,
      wake: wakeParsed !== undefined ? wakeText! : DEFAULT_WAKE,
      wakeMinute: wakeParsed ?? parseClock(DEFAULT_WAKE)!,
      nightHours: nightHoursOk(nightHours) ? nightHours : DEFAULT_NIGHT_HOURS,
      stressPenaltyAt: penaltyAt !== undefined ? clampInt(penaltyAt, 0, 100) : 70,
      stressPenalty: penalty !== undefined && penalty >= 0 ? penalty : 0.7,
    },
    // 擺爛後壓力回到的值要低於 100，否則下一次變化又觸發
    slump: { resetTo: resetTo !== undefined ? clampInt(resetTo, 0, 99) : 60, tag: text(slump.tag, NAME_MAX) ?? '擺爛', blocks: blocksOf(slump.blocks) ?? [] },
    exhausted: { tag: text(exhausted.tag, NAME_MAX) ?? '精疲力盡' },
    defaultHours: defaultHours !== undefined && defaultHours > 0 ? defaultHours : 24,
    statusTemplates: templates,
  }
}

const cache = new WeakMap<World, BodyData>()
/** 世界資料（有快取：World 載入後不變） */
export function dataOf(world: World): BodyData {
  let d = cache.get(world)
  if (!d) {
    d = parseBodyData(world.modules?.[BODY_ID])
    cache.set(world, d)
  }
  return d
}

/** 依 id、名稱或別名找範本（名稱先正規化：簡繁、全形、空白） */
export function findTemplate(data: BodyData, ref: string): StatusTemplate | undefined {
  const key = nameKey(ref)
  if (!key) return undefined
  return (
    data.statusTemplates.find((t) => t.id === ref) ??
    data.statusTemplates.find((t) => nameKey(t.name) === key || nameKey(t.id) === key || t.aliases?.some((a) => nameKey(a) === key))
  )
}

// ---- 標籤 ----

/** 建立標籤用的參數（AI 的參數或開局的資料，都先整理成這個形狀） */
export interface TagSpec {
  name: string
  hours?: number
  untilTreated?: boolean
  description?: string
  staminaMax?: number
  recovery?: number
  stressDaily?: number
  look?: string
  visible?: boolean
  blocks?: string[]
  /** 範本 id（開局可以指定；沒有就用名稱找） */
  template?: string
}

/**
 * 組出一個標籤：範本的欄位當預設，參數有給的覆蓋；名稱用範本的名稱。
 * 期限：參數的 untilTreated → null、hours → now + 分鐘；都沒有時看範本；範本也沒有時用 defaultHours
 */
export function buildTag(data: BodyData, spec: TagSpec, now: GameTime, id: string): StatusTag {
  const tpl = (spec.template ? data.statusTemplates.find((t) => t.id === spec.template) : undefined) ?? findTemplate(data, spec.name)
  let until: GameTime | null
  if (spec.untilTreated) until = null
  else if (spec.hours !== undefined) until = now + Math.round(spec.hours * 60)
  else if (tpl?.untilTreated) until = null
  else until = now + Math.round((tpl?.hours ?? data.defaultHours) * 60)
  const tag: StatusTag = { id, name: tpl?.name ?? spec.name, since: now, until, visible: spec.visible ?? tpl?.visible ?? false }
  const description = spec.description ?? tpl?.description
  if (description) tag.description = description
  if (tpl) tag.template = tpl.id
  for (const k of ['staminaMax', 'recovery', 'stressDaily'] as const) {
    const n = spec[k] ?? tpl?.[k]
    if (n !== undefined) tag[k] = n
  }
  const look = spec.look ?? tpl?.look
  if (look) tag.look = look
  const blocks = spec.blocks ?? tpl?.blocks
  if (blocks?.length) tag.blocks = [...blocks]
  return tag
}

/** 精力上限（衍生，不存）：100 + 標籤的 staminaMax，夾在 0–100。狀態裡的標籤都算有效（到期的由 tick 移除） */
export function staminaMaxOf(statuses: readonly StatusTag[]): number {
  return clampInt(100 + statuses.reduce((a, t) => a + (t.staminaMax ?? 0), 0), 0, 100)
}

// ---- 開局 ----

function startOf(raw: unknown): BodyStart {
  const o = obj(raw) ?? {}
  const out: BodyStart = {}
  const stamina = num(o.stamina)
  const stress = num(o.stress)
  if (stamina !== undefined) out.stamina = clampInt(stamina, 0, 100)
  if (stress !== undefined) out.stress = clampInt(stress, 0, 100)
  if (Array.isArray(o.statuses)) {
    out.statuses = []
    for (const x of o.statuses) {
      const s = obj(x)
      const name = text(s?.name, NAME_MAX)
      if (!s || !name) continue
      const e: StartStatus = { name }
      const hours = num(s.hours)
      if (hours !== undefined && hours > 0) e.hours = hours
      if (s.untilTreated === true) e.untilTreated = true
      const template = text(s.template, NAME_MAX)
      if (template) e.template = template
      const description = text(s.description, TEXT_MAX)
      if (description) e.description = description
      out.statuses.push(e)
    }
  }
  return out
}

/** 開局的狀態（initState 用）：標籤 id 是 st0_1、st0_2…；精力夾在標籤算出的上限以內 */
export function initialBody(world: World, now: GameTime): BodyState {
  const data = dataOf(world)
  const start = startOf(world.start?.modules?.[BODY_ID])
  const statuses = (start.statuses ?? []).map((s, i) => buildTag(data, s, now, `st0_${i + 1}`))
  const max = staminaMaxOf(statuses)
  return {
    stamina: Math.min(start.stamina ?? DEFAULT_START.stamina, max),
    stress: start.stress ?? DEFAULT_START.stress,
    statuses,
    experiences: [],
  }
}

// ---- 格式檢查 ----

function bandProblems(label: string, v: unknown): string[] {
  if (v === undefined) return []
  if (!Array.isArray(v)) return [`${label}的檔位不是清單`]
  const out: string[] = []
  v.forEach((x, i) => {
    const o = obj(x)
    if (!o) out.push(`${label}的第 ${i + 1} 個檔位不是物件`)
    else {
      if (num(o.min) === undefined) out.push(`${label}的第 ${i + 1} 個檔位沒有數字的 min`)
      if (!text(o.label, NAME_MAX)) out.push(`${label}的第 ${i + 1} 個檔位沒有 label`)
    }
  })
  return out
}

/** 世界資料與開局資料的格式問題（給人看的句子；缺的欄位不算，用預設） */
export function bodyDataProblems(world: World): string[] {
  const out: string[] = []
  const raw = world.modules?.[BODY_ID]
  const o = obj(raw)
  const templateIds = new Set<string>()
  if (raw !== undefined && !o) out.push('身體的資料不是物件')
  if (o) {
    const bands = obj(o.bands)
    if (o.bands !== undefined && !bands) out.push('身體的檔位（bands）不是物件')
    out.push(...bandProblems('精力', bands?.stamina), ...bandProblems('壓力', bands?.stress))
    const sleep = obj(o.sleep)
    if (o.sleep !== undefined && !sleep) out.push('睡眠的設定（sleep）不是物件')
    if (sleep?.wake !== undefined && parseClock(sleep.wake) === undefined) out.push('睡眠的起床時間（wake）看不懂')
    if (sleep?.nightHours !== undefined && !nightHoursOk(num(sleep.nightHours))) out.push('一晚睡幾小時（nightHours）要是 0 到 24 之間的數字')
    if (o.statusTemplates !== undefined && !Array.isArray(o.statusTemplates)) out.push('狀態標籤的範本（statusTemplates）不是清單')
    if (Array.isArray(o.statusTemplates))
      o.statusTemplates.forEach((x, i) => {
        const t = obj(x)
        if (!t) return void out.push(`狀態範本的第 ${i + 1} 項不是物件`)
        const id = text(t.id, NAME_MAX)
        const name = text(t.name, NAME_MAX)
        if (!id) out.push(`狀態範本的第 ${i + 1} 項沒有 id`)
        else if (templateIds.has(id)) out.push(`狀態範本的 id「${id}」重複`)
        else templateIds.add(id)
        if (!name) out.push(`狀態範本${id ? `「${id}」` : `的第 ${i + 1} 項`}沒有名稱`)
      })
  }
  const start = world.start?.modules?.[BODY_ID]
  const so = obj(start)
  if (start !== undefined && !so) out.push('身體的開局資料不是物件')
  if (so?.statuses !== undefined && !Array.isArray(so.statuses)) out.push('身體的開局狀態（statuses）不是清單')
  if (Array.isArray(so?.statuses))
    so.statuses.forEach((x, i) => {
      const s = obj(x)
      if (!s || !text(s.name, NAME_MAX)) return void out.push(`身體的開局狀態第 ${i + 1} 項沒有名稱`)
      const ref = text(s.template, NAME_MAX)
      if (ref && !templateIds.has(ref)) out.push(`身體的開局狀態「${s.name}」用了不存在的範本「${ref}」`)
    })
  return out
}
