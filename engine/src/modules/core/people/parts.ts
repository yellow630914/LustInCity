// core.people：主角的十四個身體部位（07 章 §2.7；ADR 0048 §1、§2）。
//
// - 每個部位一段文字，寫「現在的樣子」。會自己消失的樣子（妝、腫、曬紅）是狀態標籤，不寫在這裡。
// - 誰可以改：玩家（edit_protagonist，立刻生效、每個分支都有；ADR 0046）與一輪最後的整理工作（protagonist_parts_updated，
//   pipeline/maintain.ts 請 AI 照依據改寫）。萃取只能記一筆依據（note_body_change），不能改文字；意圖解析、系統、導演都不能。
// - 依據有兩種：萃取記的（partWork.notes）、別的模組正在進行的改變（貢獻點 bodyChanges）。核心不知道那是什麼改變，只看進度。
// - 舊存檔沒有 parts：partsOf、descriptionOf 讀的時候從描述裡「頭髮：…」這種行現算，不轉檔；第一次寫入時才存成真的（materialize）。
//   讀部位與描述一律走這兩個函式。

import type { BodyNote, BodyPartId, BodyPartWork, CommandHandler, EventDef, GameEvent, ModuleContext, Protagonist, ValidationResult } from '../../../kernel'
import { BODY_PART_LABELS, BODY_PARTS, bodyPartId, PART_TEXT_MAX, sameName } from '../../../kernel'

export type BodyPartTexts = Partial<Record<BodyPartId, string>>

/** 主角的描述最多幾個字：安全網（玩家自己寫的；開局畫面沒有上限） */
export const PC_DESC_MAX = 5000
/** 主角的名字、稱呼、「畫圖時的外表」最多幾個字 */
export const PC_NAME_MAX = 40
export const PC_PRONOUN_MAX = 8
export const PC_DRAW_MAX = 100

/** 貢獻點：主角身上正在進行的改變（這個模組收集；ADR 0048 §2）。值是 BodyChange 或它的清單 */
export const BODY_CHANGES_POINT = 'bodyChanges'
/**
 * 貢獻點：主角看起來的樣子 { text, hidden? }（可見的狀態標籤就在這裡）。整理部位時標成「暫時的狀態」送給 AI，免得寫進部位。
 * 同一個點也可以有別的收集者（例：衣著的外觀）
 */
export const LOOKS_POINT = 'appearance'

/** 進度的最後一格：完成 */
export const CHANGE_DONE = 4

/** 一筆正在進行的改變 */
export interface BodyChange {
  /** 這筆改變的鍵（整個存檔裡不重複；寫到第幾格記在 partWork.steps[key]） */
  key: string
  parts: BodyPartId[]
  /** 完成之後的樣子，一句話 */
  text: string
  /** 進度的第幾格：0（還看不出來）、1–3（四分之幾）、4（完成） */
  step: number
  /** 給 AI 看的進度，例：「大約四分之一（第 15 天／約 60 天）」「完成」 */
  line: string
  /** 成立的輪次：這一輪才成立的還可以撤銷，下一輪才處理 */
  turn: number
}

const cut = (t: string, n: number) => ([...t].length > n ? [...t].slice(0, n).join('') : t)
const nameOfPart = (id: BodyPartId) => BODY_PARTS.find((p) => p.id === id)!.name
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

// ---- 讀 ----

/** 描述裡有標籤的一行：「身高：162」「- 頭髮: 黑色長直髮」 */
const LABELLED = new RegExp(`^\\s*(?:[-*・•]\\s*)?(${BODY_PART_LABELS.join('|')})\\s*[：:]\\s*(\\S.*?)\\s*$`)

/** 把描述拆成部位與剩下的文字：有標籤的行是部位（同一個部位寫了兩行就接起來），其他行原樣留著 */
function split(description: string): { parts: BodyPartTexts; rest: string } {
  const parts: BodyPartTexts = {}
  const rest: string[] = []
  for (const line of description.split('\n')) {
    const m = LABELLED.exec(line)
    const id = m && bodyPartId(m[1])
    if (!m || !id) rest.push(line)
    else parts[id] = parts[id] ? `${parts[id]}；${m[2]!}` : m[2]!
  }
  // 一行都沒有拆出來：原樣（不動頭尾的空白）
  return Object.keys(parts).length ? { parts, rest: rest.join('\n').trim() } : { parts, rest: description }
}

/** 主角的部位（有內容的才有；複本）。還沒分欄時從描述現算 */
export function partsOf(pc: Pick<Protagonist, 'description' | 'parts'>): BodyPartTexts {
  if (!pc.parts) return split(pc.description).parts
  return Object.fromEntries(BODY_PARTS.flatMap(({ id }) => (pc.parts![id] ? [[id, pc.parts![id]]] : [])))
}

/** 主角的描述（背景與其他）：還沒分欄時不含那些有標籤的行（它們是部位） */
export function descriptionOf(pc: Pick<Protagonist, 'description' | 'parts'>): string {
  return pc.parts ? pc.description : split(pc.description).rest
}

/** 給人看與給 AI 看的一行：「頭髮：黑色齊耳短髮」 */
export const partLine = (id: BodyPartId, text: string) => `${nameOfPart(id)}：${text}`

/** 主角身上正在進行的改變（收集 bodyChanges）；形狀不對的略過，部位只留認得的 */
export function bodyChanges(ctx: ModuleContext): BodyChange[] {
  return ctx.gather<unknown>(BODY_CHANGES_POINT).flatMap((c) => (Array.isArray(c.value) ? (c.value as unknown[]) : [c.value])).flatMap((v): BodyChange[] => {
    if (!isRecord(v) || typeof v.key !== 'string' || !v.key || typeof v.text !== 'string' || !v.text.trim() || typeof v.line !== 'string') return []
    if (typeof v.step !== 'number' || !Number.isFinite(v.step) || typeof v.turn !== 'number' || !Number.isFinite(v.turn) || !Array.isArray(v.parts)) return []
    const wanted = v.parts.map(bodyPartId)
    const parts = BODY_PARTS.map((p) => p.id).filter((id) => wanted.includes(id))
    if (!parts.length) return []
    return [{ key: v.key, parts, text: v.text.trim(), step: Math.max(0, Math.min(CHANGE_DONE, Math.floor(v.step))), line: v.line.trim(), turn: v.turn }]
  })
}

/** 主角暫時的樣子（可見的狀態標籤）：一個貢獻一行；形狀不對的、被遮住的略過 */
export function temporaryLooks(ctx: ModuleContext): string[] {
  return ctx.gather<unknown>(LOOKS_POINT).flatMap(({ value: v }) => (isRecord(v) && typeof v.text === 'string' && v.text.trim() && v.hidden !== true ? [v.text.trim()] : []))
}

/** 部位前面的一句（描述有字時才加）：舊的描述和部位不一樣時照部位（ADR 0048；試寫裡舊的樣子 0／8） */
export const PARTS_FIRST_NOTE = '（主角現在的樣子；和上面的描述不一樣時，以這裡為準）'

/**
 * 給正文的部位，一行一個，照清單的順序：每輪送的（always）、被提到的（scanText 有它的關鍵詞，和世界書同一種比對）、正在變化的、
 * 有依據還沒改寫的。最後一種把依據接在後面（「頭髮：及腰，黑。（剛改變：剪到耳下）」）：改寫要等幾輪，中間不能照舊的樣子寫；
 * 改寫之後依據就沒了，自然消失。部位還空著時依據就是現在的樣子，直接寫。沒有內容的不送；都沒有時是空的
 */
export function partLines(ctx: ModuleContext, scanText: string): string[] {
  const texts = partsOf(ctx.state.protagonist)
  const hay = scanText.toLowerCase()
  const changing = new Set(bodyChanges(ctx).filter((c) => c.step < CHANGE_DONE).flatMap((c) => c.parts))
  const waiting = ctx.state.protagonist.partWork?.notes ?? []
  return BODY_PARTS.flatMap((p) => {
    const text = texts[p.id]
    const news = waiting.filter((n) => n.part === p.id).map((n) => n.text.replace(/[。．.；;]+$/, '')).join('；')
    if (news) return [partLine(p.id, text ? `${text}（剛改變：${news}）` : news)]
    return text && (p.always || changing.has(p.id) || p.keys?.some((k) => hay.includes(k))) ? [partLine(p.id, text)] : []
  })
}

/** 給萃取的一行：哪些部位寫過、哪些空著（不給內容，免得照著改寫）。只列名稱：每一輪都送，note_body_change 也收名稱 */
export function partsStatusLine(pc: Pick<Protagonist, 'description' | 'parts'>): string {
  const texts = partsOf(pc)
  const list = (written: boolean) => BODY_PARTS.filter((p) => !!texts[p.id] === written).map((p) => p.name).join('、') || '（沒有）'
  return `主角的部位：寫過的：${list(true)}；空著的：${list(false)}。`
}

/** note_body_change 的用法（萃取的「事件與狀態」一段，接在上面那一行後面；定稿見 dev/reviews/whitebox-2026-12-22-M8-prompt.md） */
export const NOTE_BODY_CHANGE_HINT =
  '正文寫到主角身體上會一直留著的改變（剪短或染了頭髮、留下的疤、明顯瘦了或壯了、做過的效果淡了），或第一次寫到空著的部位固定的樣子時，一定要用 note_body_change 記一筆（只寫進 facts 不算）：part 部位、text 變成什麼樣子（照正文，一句話）。會自己消失的（妝、美甲、腫、瘀青、曬紅、濕頭髮）用 add_status_tag，不要兩邊都記。姿勢、神情、穿著、當下的感受不記。正在慢慢變化的，進度由遊戲算，不記。玩家沒說要做的刺青、穿孔、手術只寫進 majorDecisions。'

// ---- reducer ----

/** 第一次寫入：把現算的部位與描述存成真的（之後讀的就是它們） */
function materialize(pc: Protagonist): BodyPartTexts {
  if (!pc.parts) {
    const { parts, rest } = split(pc.description)
    pc.parts = parts
    pc.description = rest
  }
  return pc.parts
}

function setParts(pc: Protagonist, set: unknown): BodyPartId[] {
  const cur = materialize(pc)
  const changed: BodyPartId[] = []
  for (const { id } of BODY_PARTS) {
    const t = isRecord(set) ? set[id] : undefined
    if (typeof t !== 'string') continue
    if (t) cur[id] = t
    else delete cur[id]
    changed.push(id)
  }
  return changed
}

const workOf = (pc: Protagonist) => (pc.partWork ??= { notes: [], steps: {} })

/** 玩家改部位時，那幾個部位正在進行的改變走到第幾格（protagonist_edited 的 seen） */
interface SeenChange {
  key: string
  step: number
  parts: BodyPartId[]
}

/**
 * 玩家改過的部位，改的當下那一格就算寫過了（不管整理工作跑了沒有、失敗了沒有）；同一個改變的其他部位照樣寫。
 * 整個改變的部位都改過了，就記成寫到那一格
 */
function markSeen(work: BodyPartWork, seen: SeenChange[], changed: BodyPartId[]) {
  for (const c of seen) {
    if ((work.steps[c.key] ?? 0) >= c.step) continue
    const mine = ((work.mine ??= {})[c.key] ??= {})
    for (const p of c.parts) if (changed.includes(p)) mine[p] = c.step
    if (c.parts.every((p) => (mine[p] ?? 0) >= c.step)) work.steps[c.key] = c.step
  }
}

/** 這個改變現在這一格還要寫哪些部位（寫過的、玩家在這一格改過的不寫）；空的就是不用寫 */
export function pendingParts(work: BodyPartWork | undefined, c: BodyChange): BodyPartId[] {
  if (c.step <= (work?.steps[c.key] ?? 0)) return []
  return c.parts.filter((p) => c.step > (work?.mine?.[c.key]?.[p] ?? 0))
}

const partNames = (set: unknown) => BODY_PARTS.filter((p) => isRecord(set) && set[p.id] !== undefined).map((p) => p.name).join('、')
const noteId = (e: GameEvent) => `b${e.seq}`

export const partEvents: Record<string, EventDef> = {
  /**
   * 玩家改了主角的外貌或背景：{ description?, parts?, seen? }，只有改到的欄位，值是改完的整段（空字串＝清空）。
   * 改到的部位還沒處理的依據一起丟掉，正在進行的改變在當下那一格（seen）也不再寫它（不然下一次整理、失敗之後重試、
   * 重生成都會改回去；這個事件每個分支都有，所以格數寫在 payload 裡）；描述改了就再抄一次進空著的部位
   */
  protagonist_edited: {
    reduce(state, e) {
      const pc = state.protagonist
      const { name, before, pronouns, drawAs } = e.payload as PcEdit
      if (name !== undefined) {
        // 寫改完的值、補上舊名：套到別的分支也一樣
        pc.aliases = [...new Set([...(pc.aliases ?? []), ...(before ? [before] : [])])].filter((a) => a !== name)
        pc.name = name
      }
      if (pronouns !== undefined) pc.pronouns = pronouns
      if (drawAs) pc.drawAs = drawAs
      else if (drawAs === '') delete pc.drawAs
      const changed = setParts(pc, e.payload.parts)
      if (typeof e.payload.description === 'string') pc.description = e.payload.description
      const seen = Array.isArray(e.payload.seen) ? (e.payload.seen as SeenChange[]) : []
      const emptied = changed.filter((id) => !pc.parts?.[id])
      if (!pc.partWork && !seen.length && !emptied.length) return
      const work = workOf(pc)
      work.notes = work.notes.filter((n) => !changed.includes(n.part))
      markSeen(work, seen, changed)
      const cleared = [...(work.cleared ?? []).filter((id) => !changed.includes(id)), ...emptied]
      if (cleared.length) work.cleared = cleared
      else delete work.cleared
      if (typeof e.payload.description === 'string') {
        delete work.seeded
        delete work.cleared
      }
    },
    summary: (e, ctx) => {
      const { name, before, pronouns, drawAs, description } = e.payload as PcEdit
      const rest = [...(pronouns !== undefined ? ['稱呼'] : []), ...(drawAs !== undefined ? ['畫圖時的外表'] : []), partNames(e.payload.parts), ...(typeof description === 'string' ? ['背景與描述'] : [])].filter(Boolean).join('、')
      if (name === undefined) return `改了${ctx.state.protagonist.name}的${rest}`
      return `「${before}」改名叫「${name}」${rest ? `，也改了${rest}` : ''}`
    },
    icon: 'users',
  },
  /** 正文寫到主角身體長久的改變：{ part, text }。只是依據，之後由整理工作改寫部位 */
  body_change_noted: {
    reduce(state, e) {
      const part = bodyPartId(e.payload.part)
      const text = String(e.payload.text ?? '')
      if (!part || !text) return
      const { notes } = workOf(state.protagonist)
      if (!notes.some((n) => n.part === part && n.text === text)) notes.push({ id: noteId(e), part, text, turn: e.turn, time: e.at } satisfies BodyNote)
    },
    summary: (e) => partLine(e.payload.part as BodyPartId, String(e.payload.text)),
    icon: 'notes',
    undo: (ctx, e) => void ctx.emit('body_change_removed', { id: noteId(e) }),
    // 已經改寫進部位、或玩家自己改了那個部位（依據丟掉了）就不能撤銷：直接改部位
    canUndo: (ctx, e) => !!ctx.state.protagonist.partWork?.notes.some((n) => n.id === noteId(e)),
  },
  body_change_removed: {
    reduce(state, e) {
      const w = state.protagonist.partWork
      if (w) w.notes = w.notes.filter((n) => n.id !== e.payload.id)
    },
  },
  /**
   * 整理工作的結果（一輪的最後，pipeline/maintain.ts；ADR 0048 §2）：{ parts: 改完的部位, steps: 寫到第幾格, notes: 用掉的依據 id, seeded? }。
   * AI 的輸出在 payload，重播不呼叫 AI。沒有要改的也記（依據用掉了），那時沒有摘要。不能撤銷：不對就直接改部位
   */
  protagonist_parts_updated: {
    reduce(state, e) {
      const pc = state.protagonist
      setParts(pc, e.payload.parts)
      const w = workOf(pc)
      const used = Array.isArray(e.payload.notes) ? e.payload.notes : []
      const steps = isRecord(e.payload.steps) ? (e.payload.steps as Record<string, number>) : {}
      w.notes = w.notes.filter((n) => !used.includes(n.id))
      Object.assign(w.steps, steps)
      if (e.payload.seeded === true) w.seeded = true
      if (used.length || Object.keys(steps).length) w.last = e.turn
    },
    summary: (e) => (partNames(e.payload.parts) ? `外貌更新：${partNames(e.payload.parts)}` : null),
    icon: 'users',
  },
}

// ---- 指令 ----

const reject = (reason: string): ValidationResult => ({ ok: false, severity: 'reject', reason })

interface PcEdit {
  name?: string
  /** 改名前的名字：記成別名，正文與萃取才認得 */
  before?: string
  pronouns?: string
  drawAs?: string
  description?: string
  parts?: BodyPartTexts
}

/** edit_protagonist 的參數 → 真的有變的欄位 */
function editOf(ctx: ModuleContext, p: Record<string, unknown>): ({ ok: true } & PcEdit) | { ok: false; reason: string } {
  const pc = ctx.state.protagonist
  const out: PcEdit = {}
  for (const [key, label, max] of [['name', '名字', PC_NAME_MAX], ['pronouns', '稱呼', PC_PRONOUN_MAX], ['drawAs', '畫圖時的外表', PC_DRAW_MAX]] as const) {
    if (p[key] === undefined) continue
    if (typeof p[key] !== 'string') return { ok: false, reason: `${label}要寫文字` }
    const t = cut((p[key] as string).replace(/\s+/g, ' ').trim(), max)
    if (t === (pc[key] ?? '')) continue
    if (!t && key !== 'drawAs') return { ok: false, reason: `${label}不能空白` }
    out[key] = t
  }
  if (out.name !== undefined) {
    if (ctx.entities.find('npc', out.name).some((e) => sameName(e.name, out.name!))) return { ok: false, reason: `已經有叫${out.name}的人` }
    out.before = pc.name
  }
  if (p.description !== undefined) {
    if (typeof p.description !== 'string') return { ok: false, reason: '描述要寫文字' }
    const t = cut(p.description.trim(), PC_DESC_MAX)
    if (t !== descriptionOf(pc).trim()) out.description = t
  }
  if (p.parts !== undefined) {
    if (!isRecord(p.parts)) return { ok: false, reason: '部位的格式不對' }
    const cur = partsOf(pc)
    const set: BodyPartTexts = {}
    for (const [k, v] of Object.entries(p.parts)) {
      const id = BODY_PARTS.find((d) => d.id === k)?.id
      if (!id) return { ok: false, reason: '沒有這個部位' }
      if (typeof v !== 'string') return { ok: false, reason: `${nameOfPart(id)}要寫文字` }
      const t = cut(v.trim(), PART_TEXT_MAX)
      if (t !== (cur[id] ?? '')) set[id] = t
    }
    if (Object.keys(set).length) out.parts = set
  }
  return Object.keys(out).length ? { ok: true, ...out } : { ok: false, reason: '沒有要改的' }
}

/**
 * 玩家在這一輪之後改過這個部位（改完重生成正文）：新的正文照玩家改的樣子寫，不是新的改變；記下來的話，
 * 之後的整理會改寫玩家寫的字。下一輪正文真的寫到又變了，照常記
 */
const editedNow = (ctx: ModuleContext, part: BodyPartId) =>
  ctx.state.events.some((e) => e.turn === ctx.state.turn && e.type === 'protagonist_edited' && isRecord(e.payload.parts) && e.payload.parts[part] !== undefined)

const noteText = (v: unknown) => cut(typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '', PART_TEXT_MAX)

export const partCommands: CommandHandler[] = [
  {
    type: 'edit_protagonist',
    tier: 1,
    sources: ['ui'],
    instant: true,
    label: '改主角的外貌',
    description: '改主角的名字、稱呼、背景描述與身體部位',
    params: { name: '名字', pronouns: '稱呼', drawAs: '畫圖時的外表，空字串＝清空', description: '背景與其他（整段）', parts: '改到的部位：{ 部位 id: 改完的整段文字 }，空字串＝清空' },
    validate(ctx, cmd) {
      const r = editOf(ctx, cmd.params)
      return r.ok ? { ok: true } : reject(r.reason)
    },
    resolve(ctx, cmd) {
      const r = editOf(ctx, cmd.params)
      if (!r.ok) return
      const edited = Object.keys(r.parts ?? {}) as BodyPartId[]
      const seen = bodyChanges(ctx)
        .filter((c) => c.step > 0 && c.parts.some((p) => edited.includes(p)))
        .map((c): SeenChange => ({ key: c.key, step: c.step, parts: c.parts }))
      const { name, before, pronouns, drawAs } = r
      ctx.emit('protagonist_edited', { ...(name !== undefined ? { name, before } : {}), ...(pronouns !== undefined ? { pronouns } : {}), ...(drawAs !== undefined ? { drawAs } : {}), ...(r.description !== undefined ? { description: r.description } : {}), ...(r.parts ? { parts: r.parts } : {}), ...(seen.length ? { seen } : {}) })
    },
  },
  {
    type: 'note_body_change',
    tier: 2,
    sources: ['extraction'],
    label: '身體的改變',
    description: '主角身體上會一直留著的改變',
    params: { part: '部位', text: '變成什麼樣子' },
    validate(ctx, cmd) {
      const part = bodyPartId(cmd.params.part)
      if (!part) return reject('沒有這個部位')
      if (editedNow(ctx, part)) return reject(`${nameOfPart(part)}玩家剛改過，照玩家寫的`)
      return noteText(cmd.params.text) ? { ok: true } : reject('沒有寫變成什麼樣子')
    },
    resolve(ctx, cmd) {
      ctx.emit('body_change_noted', { part: bodyPartId(cmd.params.part), text: noteText(cmd.params.text) })
    },
  },
]
