// 本輪狀態變化（01 章 §4.4）與撤銷，以及回答確認請求（01 章 §3.6）的指令：給介面用的入口。
//
// - turnChanges：某一輪的變化清單（事件摘要、被拒絕的嘗試、等待確認的請求）。
// - undoChange：撤銷一項變化。發出 undo 指令（來源 ui），由事件擁有者的模組發出反向事件，同樣寫入事件日誌；
//   回合紀要裡和那個事件摘要相同的事實一併移除，重新組裝紀要文字（02 章 §2.2.1 撤銷連動）；
//   撤銷移動（回到原地）時，紀要的地點也跟著改；撤銷新人物時，紀要的人物標籤拿掉那個人。
// - answerCommand：回答確認請求的介面指令，放進 runTurn 的 commands（確認或拒絕會在那一輪判定、寫進正文）。

import type { Command } from '../core/types'
import { UNDO_PREFIX } from '../kernel/kernel'
import type { ChangeLine } from '../kernel/types'
import { assembleRecordText } from './bookkeep'
import type { Session } from './session'
import { emit, locationName, moduleCtx } from './session'

/** 某一輪（預設最新一輪）的變化清單 */
export function turnChanges(s: Session, turn = s.state.turn): ChangeLine[] {
  return s.kernel.changeLines(
    moduleCtx(s),
    s.state.events.filter((e) => e.turn === turn),
  )
}

export interface UndoResult {
  ok: boolean
  /** 不能撤銷的原因 */
  reason?: string
  /** 撤銷後這一輪的變化清單 */
  changes: ChangeLine[]
}

/** 撤銷一項變化（只限最新一輪、由 AI 提出的變化；規則在 kernel 的 undoBlocker） */
export function undoChange(s: Session, eventId: string): UndoResult {
  const target = s.state.events.find((e) => e.id === eventId)
  const cmd: Command = { id: `${UNDO_PREFIX}${eventId}`, type: 'undo', params: { eventId }, source: 'ui', tier: 1 }
  const res = s.kernel.resolve(moduleCtx(s), [cmd])
  if (res.rejected.length) return { ok: false, reason: res.rejected[0], changes: turnChanges(s) }
  // 撤銷連動：紀要裡和事件摘要相同的事實移除；撤銷了移動時地點改成現在的地點；
  // 撤銷了新人物時人物標籤拿掉那個人（ADR 0009）；重組紀要文字
  const rec = s.state.records.at(-1)
  if (rec && rec.turn === s.state.turn) {
    const dropFact = !!target?.summary && rec.facts.includes(target.summary)
    const moved = rec.location !== s.state.locationId
    const gone = rec.characters.filter((c) => !s.state.npcs[c.id] && !s.world.characters[c.id]).map((c) => c.id)
    if (dropFact || moved || gone.length) {
      const facts = dropFact ? rec.facts.filter((f) => f !== target!.summary) : rec.facts
      const location = s.state.locationId
      const characters = rec.characters.filter((c) => !gone.includes(c.id))
      const text = assembleRecordText(rec.time, locationName(s, location), characters, facts, rec.narrativeLine)
      s.kernel.withCause({ commandId: cmd.id, source: 'ui' }, () =>
        emit(s, 'record_revised', { recordId: rec.id, facts, text, ...(moved ? { location } : {}), ...(gone.length ? { characters } : {}) }),
      )
    }
  }
  return { ok: true, changes: turnChanges(s) }
}

/** 回答確認請求的介面指令：放進 runTurn(s, input, { commands: [answerCommand(id, 'confirm')] }) */
export function answerCommand(requestId: string, answer: 'confirm' | 'decline'): { type: 'answer'; params: { requestId: string; answer: 'confirm' | 'decline' } } {
  return { type: 'answer', params: { requestId, answer } }
}
