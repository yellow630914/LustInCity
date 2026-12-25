// 事件溯源的分支與快照（01 章 §5.2）：一個存檔的事件日誌是一棵樹。
//
// - 序號（seq）整個存檔共用：每個事件的 seq 與 id 在所有分支間唯一。
// - 目前分支從開局到現在的事件放在 state.events；其他分支的事件放在 timeline.offline。
// - 根（root）是重建任何分支的起點：新局＝開局狀態；沒有分支資訊的舊存檔＝讀進來時的狀態。
// - 快照：每一輪開始前把狀態存進 Session.snapshots（記憶體，最多 SNAPSHOT_KEEP 份）；
//   回到某個時間點時，從最近的有效快照（沒有就從根）重播之後的事件。
// - 分出新分支：Swipe（重生成正文、重新判定）、再記一次（ADR 0060）與倒回（回到這一輪之前，ADR 0040）在一輪的某個點分出；
//   原分支保留，可以切回去（不刪除）。
// - 玩家手動改資料的事件（GameEvent.manual；ADR 0046 §2）不屬於某一個分支：每個分支的歷史都包含它，依 seq 排在玩家實際改的那個時間點。
//   所以任何一個非 manual 的事件產生時，序號比它小的手動修改都已經套用在那個分支上，重播一致。
//
// 這裡的函式不呼叫 LLM；重生成、重新判定與倒回的流程在 turn.ts。

import type { GameState } from '../core/state'
import type { GameEvent } from '../core/types'
import { MAIN_BRANCH } from '../core/types'
import { ageProblem } from '../core/validate'
import type { CharacterDef } from '../world/types'
import type { Session } from './session'

export interface Branch {
  id: string
  parentId?: string
  /** 從父分支的哪個事件序號之後分出（含這個序號以前的事件屬於共同的過去） */
  forkedAtSeq?: number
  /** 為了哪一輪分出 */
  turn?: number
  /**
   * regenerate：重生成正文；rejudge：重新判定；rewind：回到這一輪之前（不重跑，ADR 0040）；
   * reextract：再記一次（正文不變，只重跑萃取，ADR 0060）
   */
  reason?: 'regenerate' | 'rejudge' | 'rewind' | 'reextract'
  /** reextract：記的是哪一版正文。那一版的記錄以最新的這種分支為準（switchVersion） */
  versionId?: string
  /** 玩家取的名字（存檔名稱，Q07 之後用） */
  label?: string
}

export interface Timeline {
  version: 1
  /** 重建的起點：seq 是根狀態已經包含的最後一個事件序號；state.events 一律為空 */
  root: { seq: number; state: GameState }
  branches: Branch[]
  /** 不在目前分支上的事件，依 seq 排序 */
  offline: GameEvent[]
}

/** 記憶體裡保留的快照份數（不寫進存檔；讀檔後從根重播） */
export const SNAPSHOT_KEEP = 8

const lastSeq = (state: GameState) => state.events.at(-1)?.seq ?? state.nextSeq - 1

function withoutEvents(state: GameState): GameState {
  const { events: _events, ...rest } = state
  return { ...structuredClone(rest), events: [] }
}

/** 以目前的狀態為根，建立一條只有主分支的時間線（新局，或沒有時間線的舊存檔） */
export function newTimeline(state: GameState): Timeline {
  return {
    version: 1,
    root: { seq: lastSeq(state), state: withoutEvents(state) },
    branches: [{ id: state.branchId ?? MAIN_BRANCH }],
    offline: [],
  }
}

/** 讀進來的時間線是否和狀態對得上；對不上時呼叫端改用 newTimeline */
export function timelineFits(tl: Timeline | undefined, state: GameState): tl is Timeline {
  return !!tl && tl.version === 1 && !!tl.root?.state && Array.isArray(tl.offline) && Array.isArray(tl.branches) && tl.branches.some((b) => b.id === state.branchId)
}

const peopleOf = (state: GameState) => [state.protagonist, ...Object.values(state.npcs ?? {})]

/** 人物的事件（modules/core/people）會寫進狀態的人：帶著的整個人，與改成的年齡。萃取事件裡 AI 寫的原文不算：建檔時才過檢查 */
function peopleIn({ type, payload }: GameEvent): { name?: unknown; age?: unknown }[] {
  if (!type.startsWith('npc_')) return []
  const { npc, set, before } = payload as { npc?: object; set?: { age?: unknown }; before?: string }
  return [...(npc ? [npc] : []), ...(set?.age !== undefined ? [{ name: before, age: set.age }] : [])]
}

/**
 * 存檔裡第一個年齡不合格的人（ADR 0074）：目前的狀態、時間線的根、每個分支的事件都看，所以倒回、切換版本也不會冒出來。
 * 正常玩出來的存檔不會有；有就整份不開
 */
export function savedAgeProblem(state: GameState, tl?: Timeline): string | null {
  const events = [...(state.events ?? []), ...(tl?.offline ?? [])]
  return ageProblem([...peopleOf(state), ...(tl ? peopleOf(tl.root.state) : []), ...events.flatMap(peopleIn)])
}

/** 所有分支的事件，依 seq 排序 */
export function allEvents(s: Session): GameEvent[] {
  const a = s.state.events
  const b = s.timeline.offline
  if (!b.length) return [...a]
  const out: GameEvent[] = []
  let i = 0
  let j = 0
  while (i < a.length || j < b.length) {
    if (j >= b.length || (i < a.length && a[i]!.seq <= b[j]!.seq)) out.push(a[i++]!)
    else out.push(b[j++]!)
  }
  return out
}

/** 整個存檔下一個事件序號（所有分支共用） */
export function nextSeqOf(s: Session): number {
  const max = Math.max(s.timeline.root.seq, s.state.events.at(-1)?.seq ?? 0, s.timeline.offline.at(-1)?.seq ?? 0)
  return Math.max(max + 1, s.state.nextSeq)
}

/** 某個分支從開局到 upto（含）的事件，依 seq 排序；玩家手動改資料的事件（manual）每個分支都有（ADR 0046 §2） */
export function lineageOf(tl: Timeline, all: GameEvent[], branchId: string, upto = Infinity): GameEvent[] {
  const byId = new Map(tl.branches.map((b) => [b.id, b]))
  // 由下往上：每一段是（分支, 這一段的上限）
  const segments = new Map<string, number>()
  let id: string | undefined = branchId
  let limit = upto
  while (id !== undefined) {
    if (segments.has(id)) throw new Error(`分支循環：${id}`)
    segments.set(id, limit)
    const b = byId.get(id)
    if (!b?.parentId) break
    limit = Math.min(limit, b.forkedAtSeq ?? Infinity)
    id = b.parentId
  }
  return all.filter((e) => {
    if (e.manual) return e.seq <= upto
    const lim = segments.get(e.branchId ?? MAIN_BRANCH)
    return lim !== undefined && e.seq <= lim
  })
}

/** 目前狀態包含的最後一個事件序號（剛從根分出、還沒有事件時是根的序號） */
export function headSeq(s: Session): number {
  return s.state.events.at(-1)?.seq ?? s.timeline.root.seq
}

/**
 * 每一輪開始前保存快照（只放記憶體；key 是快照包含的最後一個事件序號，所有分支唯一）。
 * 最後一個事件是玩家手動修改時不存：那個序號每個分支都有，當成鍵會拿到別的分支的狀態（之後從更早的快照或根重播）
 */
export function rememberSnapshot(s: Session): void {
  const seq = headSeq(s)
  if (s.snapshots.has(seq) || s.state.events.at(-1)?.manual) return
  s.snapshots.set(seq, withoutEvents(s.state))
  while (s.snapshots.size > SNAPSHOT_KEEP) s.snapshots.delete(s.snapshots.keys().next().value!)
}

/**
 * 重建某個分支在 seq（含）那一刻的狀態：從最近的有效快照（或根）重播之後的事件。
 * 不改 session；回傳的狀態 events 是那一刻的完整分支歷史，nextSeq 是整個存檔的下一個序號。
 */
export function stateAt(s: Session, branchId: string, seq: number): GameState {
  const all = allEvents(s)
  const lin = lineageOf(s.timeline, all, branchId, seq)
  const onPath = new Set(lin.map((e) => e.seq))
  let start = s.timeline.root
  for (const [k, st] of s.snapshots) if (k > start.seq && k <= seq && onPath.has(k)) start = { seq: k, state: st }
  const out = structuredClone(start.state)
  out.events = []
  s.kernel.ensureState(out, s.world)
  for (const e of lin) {
    if (e.seq <= start.seq) out.events.push(e)
    else s.kernel.apply(out, e)
  }
  out.branchId = branchId
  out.nextSeq = nextSeqOf(s)
  // 讀檔時已經看過每個事件；這裡再看重播的結果（例：存檔裡撤銷事件要改回去的內容被動過）
  const bad = ageProblem(peopleOf(out))
  if (bad) throw new Error(bad)
  return out
}

/** 把 session 換到某個分支、某個時間點的狀態，其餘事件收進 offline */
function moveTo(s: Session, branchId: string, seq: number, all = allEvents(s)): void {
  const st = stateAt(s, branchId, seq)
  const keep = new Set(st.events.map((e) => e.id))
  s.timeline.offline = all.filter((e) => !keep.has(e.id))
  s.state = st
}

/**
 * 在目前分支的 seq（含）之後分出新分支，session 換到新分支的最新狀態：那一刻的狀態，加上那之後玩家手動改過的資料
 * （ADR 0046 §2）。原分支的事件全部保留。seq 必須是目前分支上的事件序號，或根的序號。
 */
export function forkAt(s: Session, seq: number, reason: Branch['reason'], turn: number): Branch {
  const tl = s.timeline
  if (seq !== tl.root.seq && !s.state.events.some((e) => e.seq === seq)) throw new Error(`目前的分支沒有序號 ${seq} 的事件，不能從這裡分出`)
  const all = allEvents(s)
  const from = s.state.branchId
  let n = tl.branches.length + 1
  while (tl.branches.some((b) => b.id === `b${n}`)) n++
  const branch: Branch = { id: `b${n}`, parentId: from, forkedAtSeq: seq, turn, ...(reason ? { reason } : {}) }
  tl.branches.push(branch)
  moveTo(s, branch.id, lineageOf(tl, all, branch.id).at(-1)?.seq ?? seq, all)
  return branch
}

/** 切到某個分支的最新狀態（01 章 §5.2：其餘分支保留可切換） */
export function switchBranch(s: Session, branchId: string): void {
  if (!s.timeline.branches.some((b) => b.id === branchId)) throw new Error(`沒有分支「${branchId}」`)
  if (branchId === s.state.branchId) return
  const all = allEvents(s)
  const tip = lineageOf(s.timeline, all, branchId).at(-1)?.seq ?? s.timeline.root.seq
  moveTo(s, branchId, tip, all)
}

/**
 * 一輪開始前對齊時間線：
 * - 還沒有任何事件時，以目前狀態為根（介面可能在建立 session 之後才換上開局狀態）。
 * - 序號不得和其他分支重複。
 */
export function syncTimeline(s: Session): void {
  if (!s.state.events.length && !s.timeline.offline.length) {
    s.timeline = newTimeline(s.state)
    s.snapshots.clear()
  }
  // 狀態被外部整個換掉時（例：介面自己還原），不在任何分支上的快照作廢
  const known = new Set(allEvents(s).map((e) => e.seq))
  for (const k of [...s.snapshots.keys()]) if (k !== s.timeline.root.seq && !known.has(k)) s.snapshots.delete(k)
  s.state.nextSeq = nextSeqOf(s)
}

/** 失敗時還原用：狀態與時間線的複本（事件本身不可變，共用） */
export interface Checkpoint {
  state: GameState
  timeline: Timeline
}

/**
 * 事件不複製、共用同一個物件（payload 凍結、放進日誌之後不再修改）：還原之後事件的 payload 仍然凍結（INV-12、BND-4），
 * 也省下複製整個事件日誌的成本。事件以外的狀態整個複製
 */
export function checkpoint(s: Session): Checkpoint {
  const tl = s.timeline
  const { events, ...rest } = s.state
  return { state: { ...structuredClone(rest), events: [...events] }, timeline: { ...tl, branches: tl.branches.map((b) => ({ ...b })), offline: [...tl.offline] } }
}

export function rollback(s: Session, c: Checkpoint): void {
  s.state = c.state
  s.timeline = c.timeline
}

/** 一個存檔的引擎資料。characters 是這一局自己的角色名單（ADR 0073）：整個存檔一份，不在狀態與快照裡，分支、倒回都用同一份 */
export interface SavedGame {
  state: GameState
  timeline: Timeline
  characters: CharacterDef[]
}

/** 存檔（JSON 可以直接序列化）。讀檔時整份交給 createSession */
export function saveGame(s: Session): SavedGame {
  return { state: s.state, timeline: s.timeline, characters: Object.values(s.world.characters) }
}
