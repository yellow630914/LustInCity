// 面板（01 章 §6 uiPanels、11 章 §2；ADR 0030）：給介面的入口。
//
// - availablePanels：模組登錄的面板（帳務、衣櫃、關係頁、經歷時間軸……），引擎算好每一節、每一列與按鈕灰掉的理由；
//   介面用一個通用元件畫，不為特定模組寫元件。scope 'person' 是人物對話框裡的一頁（subject 是 'pc' 或人物 id）。
// - runStaged：面板的按鈕不立刻跑一輪，排進下一輪（介面輸入框上方的小標籤，可以取消；決定 D10）。送出時介面指令先判定，
//   意圖解析看得到「玩家這一輪已經用介面做的事」；沒有打字時不做意圖解析，按鈕的標籤當這一輪的行動（和地點動作一樣）。
//   例外：排程的指令帶了玩家的話（CommandHandler.input；ADR 0044 §2、INV-73）時，那句話就是這一輪的輸入，照常做意圖解析。
// - 面板的角標（PanelDef.badge；ADR 0044 §4）：PanelView.badge；分頁的 badge 是這一頁面板的角標加總。
// - statusTabs、personTabs（ADR 0035）：狀態欄與人物對話框依「類別」分頁。分頁的名稱、順序、誰放哪一頁都由引擎給
//   （模組宣告、世界包覆蓋）；介面只照著畫，不寫死模組或分頁 id。
// - 裝置與放進裝置的分頁（ADR 0052）不在 statusTabs 裡，看 pipeline/device.ts；personTabs 不受影響。

import type { PanelButtonView, PanelView, StatusGroupView, TabView } from '../kernel/types'
import type { Session } from './session'
import { moduleCtx } from './session'
import { commandWords, runTurn, type CommandInput, type TurnCallbacks, type TurnResult } from './turn'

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
  /** 角標（ADR 0044 §4）：這一頁遊戲面板（panels）的角標加總；0 時不寫 */
  badge?: number
}

/** 人物對話框的一個分頁（ADR 0035） */
export interface PersonTab {
  tab: TabView
  panels: PanelView[]
  /** 角標（ADR 0044 §4）：這一頁那個人物的面板的角標加總；0 時不寫 */
  badge?: number
}

/** 面板角標的加總：0 時不寫 */
function badgeSum(panels: readonly PanelView[]): { badge?: number } {
  const n = panels.reduce((sum, p) => sum + (p.badge ?? 0), 0)
  return n > 0 ? { badge: n } : {}
}

/** 每一個分頁的內容（含裝置與放進裝置的）；三樣都沒有的不列。只讀 */
export function tabContents(s: Session): StatusTab[] {
  const ctx = moduleCtx(s)
  const groups = s.kernel.status(ctx)
  const panels = s.kernel.panels(ctx, 'game')
  const person = s.kernel.panels(ctx, 'person', 'pc')
  return s.kernel
    .tabs(s.world)
    .map((tab): StatusTab => {
      const mine = panels.filter((p) => p.tab === tab.id && !p.hero?.only)
      return { tab, groups: groups.filter((g) => g.tab === tab.id), panels: mine, person: person.filter((p) => p.tab === tab.id), ...badgeSum(mine) }
    })
    .filter((t) => t.groups.length || t.panels.length || t.person.length)
}

/**
 * 狀態欄的分頁（ADR 0035）：狀態欄群組、遊戲面板、主角的人物頁面板依分頁整理；依分頁的 order，三樣都沒有的分頁不列。
 * 每一項的分頁是 Kernel.status / Kernel.panels 給的 tab（已套用世界包的改放）。
 * 裝置與放進裝置的分頁不列（ADR 0052；看 deviceViews、deviceTab）。只讀
 */
export function statusTabs(s: Session): StatusTab[] {
  return tabContents(s).filter((t) => t.tab.layout !== 'device' && !t.tab.app)
}

/** 人物對話框的分頁（ADR 0035）：subject（'pc' 或人物 id）的人物頁面板依分頁整理；依分頁的 order，沒有面板的分頁不列。只讀 */
export function personTabs(s: Session, subject: string): PersonTab[] {
  const panels = s.kernel.panels(moduleCtx(s), 'person', subject)
  return s.kernel
    .tabs(s.world)
    // 放不放進裝置和人物對話框無關
    .map(({ app: _app, ...tab }): PersonTab => {
      const mine = panels.filter((p) => p.tab === tab.id)
      return { tab, panels: mine, ...badgeSum(mine) }
    })
    .filter((t) => t.panels.length)
}

/** 排進下一輪的一個介面指令：小標籤的字與指令（面板按鈕的 PanelButtonView.command，有 ask 時介面把值填進 params） */
export interface StagedCommand {
  label: string
  command: { type: string; params: Record<string, unknown> }
}

/**
 * 排進下一輪的小標籤：按鈕的字加上那一列的名稱與玩家填的值（「買：後開衩及膝窄裙（紅色）」）。畫面的小標籤、
 * 沒打字時玩家那一行、意圖解析看到的「已經用介面做的事」都是它（AI-98：只寫「買」，意圖解析以為要買的都排好了）
 */
export function stagedLabel(button: PanelButtonView, askValue?: string): string {
  const value = button.ask ? (askValue ?? '').trim() : ''
  const name = button.name?.trim()
  if (!name) return value ? `${button.label}：${value}` : button.label
  if (!value) return `${button.label}：${name}`
  // 顏色或細節是那樣東西的一部分；金額之類另外接
  return button.ask!.kind === 'number' ? `${button.label}：${name}，${value}` : `${button.label}：${name}（${value}）`
}

/** 一輪的行動用「；」把排好的標籤接起來（沒有打字時） */
export const STAGED_JOINER = '；'

/**
 * 送出這一輪：面板按鈕排好的介面指令＋玩家打的字（ADR 0030 決定 4）。
 * - 沒有排程 → runTurn(s, input, cb)
 * - 有排程、沒有輸入、排程的指令帶了玩家的話（CommandHandler.input；ADR 0044 §2、INV-73）→ runTurn(s, '', { ...cb, commands })：
 *   那句話就是這一輪的輸入（playTurn 換上），照常做意圖解析
 * - 有排程、沒有輸入、沒有帶話 → runTurn(s, 標籤用「；」接起來, { ...cb, commands, intent: false })（不做意圖解析）
 * - 都有 → runTurn(s, input, { ...cb, commands })
 * note：立刻跑的按鈕（下播、離開直播間）帶的輸入框的字，接在標籤後面，不做意圖解析（ADR 0082）
 * commands 的每一個帶 label（給意圖解析看），依排程的順序判定、先於意圖解析的指令。兩個都空 → 丟 Error('沒有要送出的內容')。
 * 排程的指令被拒絕時（例：送出前狀態變了）照一般的介面指令處理：沒有執行，警告寫「沒有執行：……」
 */
export async function runStaged(s: Session, input: string, staged: readonly StagedCommand[], cb: TurnCallbacks & { note?: string } = {}): Promise<TurnResult> {
  const text = input.trim()
  if (!staged.length) {
    if (!text) throw new Error('沒有要送出的內容')
    return runTurn(s, input, cb)
  }
  const commands: CommandInput[] = staged.map((x) => ({ type: x.command.type, params: structuredClone(x.command.params ?? {}), label: x.label }))
  if (!text && commandWords(s, commands)) return runTurn(s, '', { ...cb, commands })
  if (!text) return runTurn(s, staged.map((x) => x.label.trim()).filter(Boolean).join(STAGED_JOINER), { ...cb, commands, intent: false })
  return runTurn(s, input, { ...cb, commands })
}

/**
 * 立刻跑安靜的一輪，只有這一個指令（AppButton 的 run: 'quiet'；ADR 0052）：不做意圖解析，判定完沒有別的事時不呼叫 AI，
 * 正文由引擎照判定摘要寫成系統紀錄（TurnOptions.quiet）。例：在 App 裡發一則，花十分鐘
 */
export function runQuiet(s: Session, staged: StagedCommand, cb: TurnCallbacks = {}): Promise<TurnResult> {
  return runTurn(s, staged.label.trim(), { ...cb, commands: [{ type: staged.command.type, params: structuredClone(staged.command.params ?? {}), label: staged.label }], intent: false, quiet: true })
}
