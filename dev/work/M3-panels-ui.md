# M3-panels-ui

- 交給：lic-ui
- 目標：通用的模組面板（ADR 0030）：工具列的面板入口、面板對話框（分節、數值條、標籤、按鈕、輸入）、按鈕把指令排進下一輪（輸入框上方的小標籤）、狀態欄點群組打開面板、預設摺疊的群組、數值條旁的檔位字、人物對話框裡的人物頁面板。用測試模組 `panelFixture` 驗收（真的模組在 `M3-life-ui`）。
- 設計書出處：01 章 §6（`uiPanels`）；03 章 §7（狀態欄 UI：摺疊、檔位）；11 章 §2（之後的手機 App 會用同一套）；`dev/adr/0030-M3新掛點（模組資料、貢獻點、面板）.md`；`dev/work/M3-overview.md` §8 D10
- 層：介面
- 前置：`M3-core` 已提交。
- 可以改的路徑：
  - `ui/src/components/game/PanelSections.vue`（新：畫 `PanelSectionView[]`，給面板對話框與人物對話框共用）
  - `ui/src/components/dialogs/PanelDialog.vue`（新）
  - `ui/src/components/game/StagedCommands.vue`（新：輸入框上方的排程小標籤）
  - `ui/src/components/game/StatusPanel.vue`、`ui/src/components/dialogs/CharacterDialog.vue`、`ui/src/components/TopBar.vue`、`ui/src/views/GameView.vue`
  - `ui/src/stores/game.ts`（排程的指令、面板清單、送出流程）
  - `ui/src/components/ui/iconPaths.ts`（缺的圖示：`clipboard`、`wallet`、`shirt`、`backpack`、`users`、`heart`——已有的不用加）
  - `ui/tests/e2e/panels.spec.ts`（新）
- 可以用的介面（engine，以 `@engine/*` 引用）：
  - `@engine/pipeline/panels`：`availablePanels(session, scope?, subject?) → PanelView[]`、`runStaged(session, input, staged, cb?)`、`StagedCommand { label, command: { type, params } }`
  - `@engine/kernel` 的型別：`PanelView`、`PanelSectionView`、`PanelRowView`、`PanelButtonView`（`disabled` 是灰掉的理由，`ask` 是要先問玩家的值）、`StatusItem.note`、`StatusGroup.panel`、`StatusGroup.collapsed`（`kernel.status()` 的回傳帶 `panel`、`collapsed`）
  - `session.kernel.rejectionText(type, reason)`：灰掉的按鈕被按時顯示的那一行（和真的送出時被拒絕的一樣，INV-26）
- 不可以做的事：
  - 不在介面寫任何模組的規則（哪些列、能不能按都從 `PanelView` 來）；不為特定模組寫專用元件。
  - 不改 `engine/`；不 commit。
  - 面板按鈕**不立刻跑一輪**：一律排進下一輪（ADR 0030 決定 4）。

## 要做的事

1. **store（`game.ts`）**
   - `staged: StagedCommand[]`；`stage(button: PanelButtonView, askValue?)`：`label` 用按鈕的 `label`（有 `ask` 時寫成「〈按鈕〉：〈值〉」），`params` = 按鈕的 `params` 加上 `ask.param`（number 的轉數字）；同一個指令＋同樣參數不重複排。`unstage(i)`、`clearStaged()`。
   - 送出：有排程時用 `runStaged(session, input, staged, cb)`，成功後清空排程；失敗（例外）時保留。新遊戲、讀檔、Swipe／重新判定時清空。
   - `panels(scope, subject?)`：照 `view` 的更新節奏（tick）重新算 `availablePanels`。
2. **工具列**：`toolbar` 為 true 的 game 面板，在 TopBar 放圖示按鈕（`title` 當提示），點了打開 `PanelDialog`。手機版收進現有的選單。
3. **`PanelDialog.vue`**：標題、圖示；內容用 `PanelSections.vue`；面板的內容隨狀態更新（排程的指令還沒送出，面板不變）。
4. **`PanelSections.vue`**：
   - 節：標題、`note`（小字）；`collapsed` 的節預設收起（`<details>`）。
   - 列：`label`、`text`、`sub`（第二行小字）；`kind: meter` 畫數值條（`min` 預設 0；有負值的畫成從中間往兩邊）；`kind: tags` 畫標籤；`muted` 淡色；`emphasis: warn` 用警示色、`good` 用正向色。
   - 按鈕：`disabled` 有值時灰掉，滑鼠移上去（手機長按）顯示理由；被按時（例如用鍵盤）顯示 `rejectionText`，不排程。`ask` 的按鈕按下去在那一列展開輸入框（`placeholder`、`kind: number` 用數字輸入），確定後排程。
   - 測試用的屬性：節 `data-testid="panel-section"`、`data-id`；列 `data-testid="panel-row"`、`data-id`；按鈕 `data-testid="panel-button"`。
5. **`StagedCommands.vue`**：輸入框上方一排小標籤（`data-testid="staged-command"`），每個有 ×（`data-testid="staged-remove"`）；有排程時，輸入框空著也能送出（送出按鈕可按）。
6. **狀態欄**：群組有 `panel` 時標題可以點（`data-testid="status-group-open"`），打開那個面板；`collapsed` 的群組預設收起（▸），玩家展開後記在 `ui` store（重新整理後保持即可，不用存進存檔）；`meter` 的 `note` 顯示在數值後面（「34 疲憊」）。
7. **人物對話框**：`availablePanels(session, 'person', subject)` 的面板接在既有內容之後（主角是 `'pc'`），一個面板一個小標題，內容用 `PanelSections.vue`。
8. `npm run build` 通過；原有的 e2e 全部通過。

## 驗收測試

- `cd ui && npm run build` 通過。
- 下面的 UI 驗收步驟寫成 `ui/tests/e2e/panels.spec.ts`，`npm run e2e:ui` 全部通過（截圖附在回報：桌面與手機各一張面板、一張排程）。

## UI 驗收步驟（Playwright，e2e 測試模式）

用 `useScript(page, 劇本, undefined, { fixtures: 'all' })`（載入 `panelFixture`），`startGame(page)`。劇本：`intent: ['{"commands":[]}']`、`narration: ['（正文）']`、`extraction: ['{}']`。

1. 工具列有「測試面板」的按鈕 → 點開：看得到「硬幣」數值條（5/10）、「動作」節的三列；「花掉 99 枚」灰掉，滑鼠移上去看得到「硬幣不夠（只有 5 枚）」；「記下的」節是收起的。截圖。
2. 點「花掉 1 枚」→ 輸入框上方出現小標籤「花掉 1 枚」；面板的硬幣還是 5（還沒送出）。
3. 點「記一筆」→ 那一列出現輸入框 → 輸入「買牛奶」→ 確定 → 多一個小標籤「記一筆：買牛奶」。截圖。
4. 按第一個小標籤的 × → 只剩「記一筆：買牛奶」。再點一次「花掉 1 枚」。
5. 輸入框空著，按送出 → 這一輪的行動是兩個標籤（正文的 prompt 不經意圖解析：`scriptCalls(page)` 沒有 `intent`）；本輪變化有「花掉 1 枚硬幣」「記下：買牛奶」；小標籤清空；面板的硬幣是 4、「記下的」節展開後有「買牛奶」。
6. 再排「花掉 1 枚」，輸入「出門散步」送出 → `scriptCalls(page)` 有 `intent`；意圖解析的 prompt（`window.__LIC_E2E__.calls` 裡 task 是 intent 的那一個）有「玩家這一輪已經用介面做的事」與「花掉 1 枚」。
7. 狀態欄：「測試面板」群組預設收起；展開後看得到「硬幣」與「夠用」；點群組標題打開同一個面板。
8. 打開周以寧的人物對話框（回合紀要的 #周以寧 或狀態欄的人物）：有「測試人物頁」，「對象」是「周以寧」；主角的人物對話框（如果有入口）是「林夏」。
9. 手機版（`mobile` project）：工具列的入口在選單裡；面板與小標籤不超出畫面。截圖。
10. `saveAndReload(page)` 之後面板與狀態欄照常（排程是暫時的，清空）。
