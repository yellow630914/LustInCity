// 執行前請玩家挑一種做法（CommandHandler.choose；ADR 0056 §2、INV-116）：畫面停在正文之前，挑完同一輪接著寫。
//
// 介面送的在寫 turn_started 之前問，意圖解析的在寫 intent_parsed 之前問：挑好的參數（與 Command.chosen）跟著指令寫進事件，
// 所以重播、重生成正文、切換版本都不再問；重新判定拿玩家當初送的重來，會再問一次。
// 沒有挑的（先不要、沒有可以挑的畫面、choose 出錯、這一輪已經問過）從這一輪拿掉，一句話告訴正文它沒有發生；其他指令照做。
// 要問的指令前面還有別的指令時（「回家，然後……」），先試跑前面的再看要不要問、問什麼，試跑的結果全部退回（AI-73）；
// 前面的中途停了下來（照常過停在約好的事之前）就不問：這個指令這一輪輪不到，判定時一樣不做。
// 沒有指令要問時什麼都不做，回傳原本的陣列。

import { errorDetail, type ErrorNote } from '../ai/errors'
import type { Command } from '../core/types'
import type { ChoiceDraft } from '../kernel/types'
import { resolveCommands } from './resolve'
import type { Session } from './session'
import { moduleCtx } from './session'

/** 玩家挑的：option 是選項的 id；field 是那一格數字，沒寫＝空白（拿掉那個參數） */
export interface ChoiceAnswer {
  option: string
  field?: number
}

export interface ChoiceCallbacks {
  /** 請玩家挑一種做法；null＝先不要。沒有給時一律當成先不要。等的時候按停止（signal）整輪還原，不用理會這個 Promise */
  onChoice?: (draft: ChoiceDraft) => Promise<ChoiceAnswer | null>
  signal?: AbortSignal
}

/** 這一輪問的經過（介面送的與意圖解析的共用一份：一輪最多問一次） */
export interface ChoiceLog {
  /** 問過的那一種指令 */
  asked?: string
  /** 沒有發生的行動（給正文，和被拒絕的指令放在一起） */
  notes: string[]
  warnings: string[]
  errors: ErrorNote[]
}

export const choiceLog = (): ChoiceLog => ({ notes: [], warnings: [], errors: [] })

/** earlier：這一輪排在 commands 前面、還沒執行的指令。onStage：真的要問的時候才呼叫 */
export async function askChoices(s: Session, commands: Command[], log: ChoiceLog, cb: ChoiceCallbacks, onStage?: () => void, earlier: Command[] = []): Promise<Command[]> {
  if (!commands.some((c) => s.kernel.command(c.type)?.choose)) return commands
  const out: Command[] = []
  let same = true
  for (const cmd of commands) {
    const kept = await ask(s, cmd, [...earlier, ...out], log, cb, onStage)
    if (kept) out.push(kept)
    if (kept !== cmd) same = false
  }
  return same ? commands : out
}

/** 不用問＝原樣；挑好了＝併好參數的新指令；沒有挑＝null */
async function ask(s: Session, cmd: Command, earlier: Command[], log: ChoiceLog, cb: ChoiceCallbacks, onStage?: () => void): Promise<Command | null> {
  const label = s.kernel.commandLabel(cmd.type)
  let draft: ChoiceDraft | null
  try {
    const look = () => s.kernel.choice(moduleCtx(s), cmd)
    const first = earlier.length > 0 && !!s.kernel.command(cmd.type)?.choose
    draft = first ? s.kernel.trial(s, () => (resolveCommands(s, earlier, { scene: true, ambient: false }).stopped ? null : look())) : look()
  } catch (e) {
    log.notes.push(s.kernel.rejectionText(cmd.type, '沒有進行'))
    log.warnings.push(`沒有執行：${label}（準備選項時出錯）`)
    log.errors.push({ where: label, detail: errorDetail(e) })
    return null
  }
  if (!draft) return cmd
  if (log.asked !== undefined) {
    log.warnings.push(`沒有執行：${label}（一輪只問一次怎麼做）`)
    // 同一種指令送了兩次是同一件事：第一次怎麼回答就是答案
    if (log.asked !== cmd.type) log.notes.push(s.kernel.rejectionText(cmd.type, '這一輪還沒有輪到'))
    return null
  }
  log.asked = cmd.type
  let answer: ChoiceAnswer | null = null
  if (cb.onChoice) {
    onStage?.()
    answer = await untilStopped(() => cb.onChoice!(structuredClone(draft)), cb.signal)
  } else log.warnings.push(`沒有執行：${label}（這裡不能挑怎麼做）`)
  const option = answer && draft.options.find((o) => o.id === answer.option)
  if (!option) {
    if (draft.none.note.trim()) log.notes.push(draft.none.note.trim())
    return null
  }
  const params: Record<string, unknown> = { ...cmd.params, ...option.params }
  if (draft.field) {
    if (Number.isFinite(answer!.field)) params[draft.field.param] = answer!.field
    else delete params[draft.field.param]
  }
  return { ...cmd, params, chosen: true }
}

/** 等玩家回答；按了停止就丟出和停止 AI 請求一樣的錯 */
function untilStopped<T>(wait: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return wait()
  return new Promise((resolve, reject) => {
    const stop = () => reject(Object.assign(new Error('已停止'), { name: 'AbortError' }))
    if (signal.aborted) return stop()
    signal.addEventListener('abort', stop, { once: true })
    wait()
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', stop))
  })
}
