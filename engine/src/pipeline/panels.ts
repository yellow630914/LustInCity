// 面板（01 章 §6 uiPanels、11 章 §2；ADR 0030）：給介面的入口。
//
// - availablePanels：模組登錄的面板（帳務、衣櫃、關係頁、經歷時間軸……），引擎算好每一節、每一列與按鈕灰掉的理由；
//   介面用一個通用元件畫，不為特定模組寫元件。scope 'person' 是人物對話框裡的一頁（subject 是 'pc' 或人物 id）。
// - runStaged：面板的按鈕不立刻跑一輪，排進下一輪（介面輸入框上方的小標籤，可以取消；決定 D10）。送出時介面指令先判定，
//   意圖解析看得到「玩家這一輪已經用介面做的事」；沒有打字時不做意圖解析，按鈕的標籤當這一輪的行動（和地點動作一樣）。
// - statusTabs、personTabs（ADR 0035）：狀態欄與人物對話框依「類別」分頁。分頁的名稱、順序、誰放哪一頁都由引擎給
//   （模組宣告、世界包覆蓋）；介面只照著畫，不寫死模組或分頁 id。

import type { PanelView, StatusGroupView, TabView } from '../kernel/types'
import type { Session } from './session'
import { moduleCtx } from './session'
import { runTurn, type CommandInput, type TurnCallbacks, type TurnResult } from './turn'

/** 目前要顯示的面板（依 order）；按鈕的 disabled 有值的要灰掉並顯示理由。只讀 */
export function availablePanels(s: Session, scope: 'game' | 'person' = 'game', subject?: string): PanelView[] {
  return s.kernel.panels(moduleCtx(s), scope, subject)
}

/** 狀態欄的一個分頁（ADR 0035） */
export interface StatusTab {
  tab: TabView
  /** 這一頁的狀態欄群組（Kernel.status 的順序） */
  groups: StatusGroupView[]
  /** 這一頁的遊戲面板（scope game，availablePanels 的順序；含工具列的） */
  panels: PanelView[]
  /** 這一頁的主角人物頁面板（scope person、subject 'pc'；例：狀態標籤、經歷時間軸） */
  person: PanelView[]
}

/** 人物對話框的一個分頁（ADR 0035） */
export interface PersonTab {
  tab: TabView
  panels: PanelView[]
}

/**
 * 狀態欄的分頁（ADR 0035）：狀態欄群組、遊戲面板、主角的人物頁面板依分頁整理；依分頁的 order，三樣都沒有的分頁不列。
 * 每一項的分頁是 Kernel.status / Kernel.panels 給的 tab（已套用世界包的改放）。只讀
 */
export function statusTabs(s: Session): StatusTab[] {
  const ctx = moduleCtx(s)
  const groups = s.kernel.status(ctx)
  const panels = s.kernel.panels(ctx, 'game')
  const person = s.kernel.panels(ctx, 'person', 'pc')
  return s.kernel
    .tabs(s.world)
    .map((tab) => ({ tab, groups: groups.filter((g) => g.tab === tab.id), panels: panels.filter((p) => p.tab === tab.id), person: person.filter((p) => p.tab === tab.id) }))
    .filter((t) => t.groups.length || t.panels.length || t.person.length)
}

/** 人物對話框的分頁（ADR 0035）：subject（'pc' 或人物 id）的人物頁面板依分頁整理；依分頁的 order，沒有面板的分頁不列。只讀 */
export function personTabs(s: Session, subject: string): PersonTab[] {
  const panels = s.kernel.panels(moduleCtx(s), 'person', subject)
  return s.kernel
    .tabs(s.world)
    .map((tab) => ({ tab, panels: panels.filter((p) => p.tab === tab.id) }))
    .filter((t) => t.panels.length)
}

/** 排進下一輪的一個介面指令：小標籤的字與指令（面板按鈕的 PanelButtonView.command，有 ask 時介面把值填進 params） */
export interface StagedCommand {
  label: string
  command: { type: string; params: Record<string, unknown> }
}

/** 一輪的行動用「；」把排好的標籤接起來（沒有打字時） */
export const STAGED_JOINER = '；'

/**
 * 送出這一輪：面板按鈕排好的介面指令＋玩家打的字（ADR 0030 決定 4）。
 * - 沒有排程 → runTurn(s, input, cb)
 * - 有排程、沒有輸入 → runTurn(s, 標籤用「；」接起來, { ...cb, commands, intent: false })（不做意圖解析）
 * - 都有 → runTurn(s, input, { ...cb, commands })
 * commands 的每一個帶 label（給意圖解析看），依排程的順序判定、先於意圖解析的指令。兩個都空 → 丟 Error('沒有要送出的內容')。
 * 排程的指令被拒絕時（例：送出前狀態變了）照一般的介面指令處理：沒有執行，警告寫「沒有執行：……」
 */
export async function runStaged(s: Session, input: string, staged: readonly StagedCommand[], cb: TurnCallbacks = {}): Promise<TurnResult> {
  const text = input.trim()
  if (!staged.length) {
    if (!text) throw new Error('沒有要送出的內容')
    return runTurn(s, input, cb)
  }
  const commands: CommandInput[] = staged.map((x) => ({ type: x.command.type, params: structuredClone(x.command.params ?? {}), label: x.label }))
  if (!text) return runTurn(s, staged.map((x) => x.label.trim()).filter(Boolean).join(STAGED_JOINER), { ...cb, commands, intent: false })
  return runTurn(s, input, { ...cb, commands })
}
