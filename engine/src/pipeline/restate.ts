// 再記一次（ADR 0060）時，玩家在這一輪之後做過的事怎麼辦。
//
// 玩家手動改的事件（manual）每個分支都有，所以新的分支上：正文 → 玩家改過的 → 新的記錄。後面的為準，新的記錄就可能動到玩家改好的地方。
// 重生成時這樣是對的（正文換了，新的發展蓋過舊的值）；再記一次時正文沒有變，玩家是看過結果才改的，所以以玩家改的為準：
// - 還算數的修改（standingEdits）：在記之前再套用一次也不會改變什麼的。被後來的修改蓋過的、一加一減的（花掉一筆錢）都不算。
// - 記完之後再套用一次會改變什麼，就是新的記錄動到了它：照玩家改的再寫一次（restateEdits；事件標 restates，只屬於這個分支）。
// - 套不上去的（lostEdits）：改在原本那份記錄新增的東西上，新的分支沒有那個東西。照 instant 的規則模組會整條補回來，
//   這裡只抓沒有補的（App 裡的小動作、模組漏寫），告訴玩家，不默默不見。
// - 撤銷過的變化屬於原本那份記錄，跟著退回；新的又記了一模一樣的（undoneAgain）：告訴玩家，可以再撤銷一次。
//
// 不認得任何模組的資料：只比「套用之後狀態有沒有變」。

import type { GameState } from '../core/state'
import type { GameEvent } from '../core/types'
import type { Session } from './session'
import { stateAt } from './timeline'

/** 狀態的內容（不含事件日誌與序號） */
function contentOf(state: GameState): string {
  const { events: _events, nextSeq: _seq, ...rest } = state
  return JSON.stringify(rest)
}

/** 在 state 上套用 e 會不會改變什麼；不動 state */
function changesState(s: Session, state: GameState, e: GameEvent): boolean {
  const { events: _events, ...rest } = state
  const copy: GameState = { ...structuredClone(rest), events: [] }
  s.kernel.apply(copy, { ...e })
  return contentOf(copy) !== contentOf(state)
}

const shown = (e: GameEvent) => !!e.summary && e.visibility !== 'hidden'

/** 目前還算數的手動修改（seq 之後做的，依順序）。剛分出新分支、還沒有記的時候問 */
export function standingEdits(s: Session, seq: number): GameEvent[] {
  return s.state.events.filter((e) => e.manual && e.seq > seq && !changesState(s, s.state, e))
}

/** 事件裡提到的 id（英數、至少一個數字：「inc12」「npc_cd48h」；名字與句子不算） */
function idsIn(v: unknown): string[] {
  if (typeof v === 'string') return /^(?=.*[a-z])(?=.*\d)[\w:.-]+$/i.test(v) ? [v] : []
  return v && typeof v === 'object' ? Object.values(v).flatMap(idsIn) : []
}

/**
 * seq 之後的手動修改裡，在新的分支上套不上去的：套用沒有改變什麼，而且它提到的某個東西只有原本那份記錄（before）才有。
 * before：分出新分支之前的狀態。剛分出新分支、還沒有記的時候問
 */
export function lostEdits(s: Session, before: GameState, seq: number): GameEvent[] {
  const edits = s.state.events.filter((e) => e.manual && e.seq > seq)
  if (!edits.length) return []
  const things = (st: GameState) => JSON.stringify([st.modules, st.npcs, st.protagonist])
  const [old, now] = [things(before), things(s.state)]
  const gone = (id: string) => old.includes(`"${id}"`) && !now.includes(`"${id}"`)
  const state = stateAt(s, s.state.branchId, seq)
  const out: GameEvent[] = []
  for (const e of edits) {
    if (shown(e) && idsIn(e.payload).some(gone) && !changesState(s, state, e)) out.push(e)
    s.kernel.apply(state, e)
  }
  return out
}

/** 新的記錄動到的，照玩家改的再寫一次；回傳寫了哪些 */
export function restateEdits(s: Session, edits: GameEvent[]): GameEvent[] {
  return s.kernel.withCause({ source: 'ui' }, () => edits.filter((e) => changesState(s, s.state, e)).map((e) => s.kernel.emit(s, e.type, e.payload, { restates: e.id })))
}

/** 某一輪撤銷過的變化（事件摘要） */
export function undoneIn(s: Session, turn: number): Set<string> {
  // 跟著別行一起撤的（with）不算：那一行又記了才說
  const ids = new Set(s.state.events.filter((e) => e.turn === turn && e.type === 'undone' && e.payload.with === undefined).map((e) => e.payload.eventId))
  return new Set(s.state.events.filter((e) => ids.has(e.id) && shown(e)).map((e) => e.summary!))
}

/** 撤銷過、seq 之後又記了一模一樣的 */
export function undoneAgain(s: Session, undone: ReadonlySet<string>, seq: number): string[] {
  return [...new Set(s.state.events.filter((e) => e.seq > seq && !e.manual && shown(e) && undone.has(e.summary!)).map((e) => e.summary!))]
}
