// 本輪狀態變化（01 章 §4.4）與撤銷，以及回答確認請求（01 章 §3.6）的指令：給介面用的入口。
//
// - turnChanges：某一輪的變化清單（事件摘要、被拒絕的嘗試、等待確認的請求；舊存檔的「未記錄」照樣列一行）。
// - undoChange：撤銷一項變化（ADR 0070：不管是誰引起的）。發出 undo 指令（來源 ui），由事件擁有者的模組發出反向事件，
//   主角的一個決定（簽約、入職……）由 kernel 整件改回去，同樣寫入事件日誌；
//   它帶出的後續（系統替它扣的錢、排的行程），以及擁有者說要一起撤的（EventDef.undoWith），一起撤銷；
//   回合紀要裡和撤銷的事件摘要相同的事實（與它的 GameEvent.facts）一併移除，重新組裝紀要文字（02 章 §2.2.1 撤銷連動）；
//   撤銷移動（回到原地）時，紀要的地點也跟著改；撤銷新人物時，紀要的人物標籤拿掉那個人。
// - recordAgain：補記一筆「看起來和剛才那筆相同，沒有再記」的（ADR 0068）。照萃取原本送的指令執行，和萃取自己記的一樣：
//   可以撤銷（那一行回來，可以再補記），屬於那一版正文（重生成、再記一次、回到這一輪之前都會退掉）；回合紀要補上這件事。
// - runInstant：玩家直接改資料（ADR 0046），與主角在 App 裡的小動作（ADR 0052）。立刻生效、不花一輪、不呼叫 AI；事件標 manual，
//   每個分支都有，所以重生成、重新判定、切換版本、回到這輪之前都不會退回。
// - answerCommand：回答確認請求的介面指令，放進 runTurn 的 commands（確認或拒絕會在那一輪判定、寫進正文）。

import type { Command } from '../core/types'
import { AppRefused, isMoot, UNDO_PREFIX } from '../kernel/kernel'
import type { ChangeLine } from '../kernel/types'
import { assembleRecordText } from './bookkeep'
import type { Session } from './session'
import { emit, locationName, moduleCtx } from './session'
import { syncTimeline } from './timeline'

/** 某一輪（預設最新一輪）的變化清單。all：連對玩家沒有差別、平常不列的（kernel 的 moot）也列 */
export function turnChanges(s: Session, turn = s.state.turn, opts: { all?: boolean } = {}): ChangeLine[] {
  const ctx = moduleCtx(s)
  const events = s.state.events.filter((e) => e.turn === turn)
  return s.kernel.changeLines(ctx, events, opts)
}

/** 平常不列在變化清單的那幾行（kernel 的 moot；ADR 0071）：檢視用 */
export function unlistedChanges(s: Session, turn = s.state.turn): string[] {
  const events = s.state.events.filter((e) => e.turn === turn && isMoot(e))
  return s.kernel.changeLines(moduleCtx(s), events, { all: true }).map((l) => l.text)
}

export interface UndoResult {
  ok: boolean
  /** 不能撤銷的原因 */
  reason?: string
  /** 撤銷後這一輪的變化清單 */
  changes: ChangeLine[]
}

/** 撤銷一項變化（只限最新一輪；規則在 kernel 的 undoCheck） */
export function undoChange(s: Session, eventId: string): UndoResult {
  const from = s.state.nextSeq
  const cmd: Command = { id: `${UNDO_PREFIX}${eventId}`, type: 'undo', params: { eventId }, source: 'ui', tier: 1 }
  const res = s.kernel.resolve(moduleCtx(s), [cmd])
  if (res.rejected.length) return { ok: false, reason: res.rejected[0], changes: turnChanges(s) }
  // 撤銷連動：紀要裡和事件摘要相同的事實移除；撤銷了移動時地點改成現在的地點；
  // 撤銷了新人物時人物標籤拿掉那個人（ADR 0009）；重組紀要文字
  const rec = s.state.records.at(-1)
  if (rec && rec.turn === s.state.turn) {
    const undone = new Set(s.state.events.filter((e) => e.seq >= from && e.type === 'undone').map((e) => String(e.payload.eventId)))
    const summaries = new Set(s.state.events.filter((e) => undone.has(e.id)).flatMap((e) => [...(e.summary ? [e.summary] : []), ...(e.facts ?? [])]))
    const dropFact = rec.facts.some((f) => summaries.has(f))
    const moved = rec.location !== s.state.locationId
    const gone = rec.characters.filter((c) => !s.state.npcs[c.id] && !s.world.characters[c.id]).map((c) => c.id)
    if (dropFact || moved || gone.length) {
      const facts = dropFact ? rec.facts.filter((f) => !summaries.has(f)) : rec.facts
      const location = s.state.locationId
      const characters = rec.characters.filter((c) => !gone.includes(c.id))
      const text = assembleRecordText(s.world.calendar, rec.time, locationName(s, location), characters, facts, rec.narrativeLine)
      s.kernel.withCause({ commandId: cmd.id, source: 'ui' }, () =>
        emit(s, 'record_revised', { recordId: rec.id, facts, text, ...(moved ? { location } : {}), ...(gone.length ? { characters } : {}) }),
      )
    }
  }
  return { ok: true, changes: turnChanges(s) }
}

/** 補記一筆看起來已經記過、沒有再記的（ChangeLine.again；只限最新一輪，規則在 kernel 的 againBlocker） */
export function recordAgain(s: Session, eventId: string): UndoResult {
  const id = `u${s.state.nextSeq}`
  const res = s.kernel.resolve(moduleCtx(s), [{ id, type: 'record_again', params: { eventId }, source: 'ui', tier: 1 }])
  // 補記引起的後續被拒絕（例：系統的施壓）不算沒有補記成
  if (!res.events.some((e) => e.type === 'recorded_again')) return { ok: false, reason: res.rejected[0] ?? '沒有補記成', changes: turnChanges(s) }
  const rec = s.state.records.at(-1)
  if (rec && rec.turn === s.state.turn && res.facts.length) {
    const facts = [...rec.facts, ...res.facts]
    const text = assembleRecordText(s.world.calendar, rec.time, locationName(s, rec.location), rec.characters, facts, rec.narrativeLine)
    s.kernel.withCause({ commandId: id, source: 'ui' }, () => emit(s, 'record_revised', { recordId: rec.id, facts, text }))
  }
  return { ok: true, changes: turnChanges(s) }
}

export interface InstantResult {
  ok: boolean
  /** 沒有執行的理由（給人看的一句話，不含行動名稱；和按鈕灰掉的理由相同） */
  reason?: string
}

/**
 * 立刻執行一個改資料的指令（CommandHandler.instant；來源 ui；ADR 0046）：改事實、人物、筆記、關係……；
 * 或主角在 App 裡的小動作（CommandHandler.app；ADR 0052）：按讚、發一則、付一筆小錢。App 動作可以花錢（後續指令），
 * 錢不夠時整個退回，回傳理由；花錢寫的事實不進判定摘要。
 * 輪次、時間、地點、場景、正文、紀要都不變；事件記在目前這一輪，標 manual。第 0 輪（還沒玩）也可以用。
 * 不能執行時狀態與日誌完全不變，回傳理由。不是 instant 的指令、或指令做了改資料以外的事（推進時間、寫事實與鉤子、
 * 送後續指令……）是寫錯程式：退回並丟 Error。一輪進行中不要呼叫（介面擋）
 */
export function runInstant(s: Session, command: { type: string; params?: Record<string, unknown> }): InstantResult {
  const def = s.kernel.command(command.type)
  if (!def?.instant && !def?.app) throw new Error(`指令「${command.type}」不是立刻生效的`)
  syncTimeline(s)
  const ctx = moduleCtx(s)
  // 參數一律是 JSON：複製一份（介面的響應式物件也收）
  const params = JSON.parse(JSON.stringify(command.params ?? {})) as Record<string, unknown>
  const why = s.kernel.preview(ctx, { type: command.type, params }, 'ui')
  if (why !== null) return { ok: false, reason: why }
  const st = s.state
  const before = { turn: st.turn, time: st.time, locationId: st.locationId, scene: st.scene, records: st.records.length, narrative: st.narrative.length, pending: st.pending.length }
  try {
    s.kernel.atomic(s, () => {
      const res = s.kernel.resolve(ctx, [{ id: `i${st.nextSeq}`, type: command.type, params, source: 'ui', tier: def.tier }])
      const extra = [
        ...(['turn', 'time', 'locationId', 'scene'] as const).filter((k) => st[k] !== before[k]),
        ...(['records', 'narrative', 'pending'] as const).filter((k) => st[k].length !== before[k]),
        ...(['facts', 'hooks', 'rejected'] as const).filter((k) => res[k].length),
        ...res.events.filter((e) => !e.manual).map((e) => e.type),
      ]
      if (extra.length) throw new Error(`立刻生效的指令「${command.type}」做了改資料以外的事：${extra.join('、')}`)
    })
  } catch (e) {
    // App 動作的後續沒有發生（錢不夠）：整個退回，和驗證沒過一樣回傳理由
    if (e instanceof AppRefused) return { ok: false, reason: e.message }
    throw e
  }
  return { ok: true }
}

/** 回答確認請求的介面指令：放進 runTurn(s, input, { commands: [answerCommand(id, 'confirm')] }) */
export function answerCommand(requestId: string, answer: 'confirm' | 'decline'): { type: 'answer'; params: { requestId: string; answer: 'confirm' | 'decline' } } {
  return { type: 'answer', params: { requestId, answer } }
}
