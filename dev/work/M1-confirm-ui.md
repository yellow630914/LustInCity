# M1-confirm-ui

- 交給：lic-ui
- 目標：確認卡。玩家在介面上確認、拒絕或延後重大變更（簽約、改造、越線……）；確認請求存讀檔後仍在。
- 設計書出處：01 章 §3.6；`dev/adr/0002-玩家確認的流程.md`；`dev/architecture.md` §6
- 層：介面
- 前置：`dev/work/M1-e2e-mode-ui.md`（UI 驗收步驟要用 e2e 測試模式）
- 可以改的路徑：`ui/src/stores/game.ts`、`ui/src/components/game/ConfirmCards.vue`（新）、`ui/src/views/GameView.vue`
- 可以用的介面（都在 engine，以 `@engine/*` 引用）：
  - `game.view.state.pending: ConfirmationRequest[]`（型別在 `engine/src/core/types.ts`）：`{ id, title, summary, consequences: string[], turn, command }`。**卡片只讀這裡**（存讀檔後仍在），不要讀 `TurnResult.pending`。
  - `answerCommand(requestId, 'confirm' | 'decline')`：`engine/src/pipeline/changes.ts`。回傳一個介面指令。
  - `runTurn(session, input, { commands, onStage, onText, signal })`：`engine/src/pipeline/turn.ts`。`commands` 是介面直接送出的指令，會在這一輪先判定；確認或拒絕的結果在這一輪寫進正文（判定摘要的第一條事實是「玩家確認：…」或「玩家拒絕：…」）。
  - 引擎拒絕介面指令時（例：請求已經不在），`TurnResult.warnings` 會有「沒有執行：…」，現有的警告列表會顯示。
- 不可以做的事：
  - 不在元件裡判斷能不能確認、確認後會怎樣（都在引擎）；不自己改 `state.pending`。
  - 不讓任何自動流程替玩家按確認（系統可以施壓，不能替玩家確認）。
  - 不改 `engine/`、不動 `ui/tests/`、不 commit。

## 要做的事

1. **store**（`game.ts`）
   - `send(input, opts)` 的 `opts` 加 `commands?: { type: string; params?: Record<string, unknown> }[]`，原樣傳給 `runTurn` 的第三個參數。
   - 新增 `answer(requestId: string, answer: 'confirm' | 'decline', input = '')`：呼叫 `send(input, { commands: [answerCommand(requestId, answer)] })`。
2. **`ConfirmCards.vue`**（新元件，放在 GameView 正文欄最下方、輸入框上方；手機版同位置）
   - 對 `game.view.state.pending` 的每一個請求畫一張卡（`data-testid="confirm-card"`）：標題 `title`、說明 `summary`、後果清單 `consequences`（空的就不畫）、三個按鈕「確認」「拒絕」「稍後」。
   - 「確認」「拒絕」：把輸入框目前的文字一起送出（`game.answer(id, 'confirm' | 'decline', 輸入框文字)`），成功後清空輸入框（照 GameView 的 `send()` 做法：AI 沒設定時提示並打開設定、失敗時把文字放回輸入框）。
   - 「稍後」：只把卡片收起來（元件或 ui store 裡的一個 `Set<string>`，不寫進存檔）。請求仍在等待。
   - `game.busy` 時三個按鈕都 disabled。
3. **GameView 工具列**：有收起來的請求時，顯示「待確認 N」按鈕（`data-testid="pending-badge"`，圖示 `question`）；點了把收起來的卡全部展開。讀檔、開新遊戲後收起狀態清空（卡片重新顯示）。
4. 樣式沿用 `style.css` 的變數與共用 class，不寫死色碼；卡片要醒目但不蓋住正文（介面不得反客為主）。

## 驗收測試

- `cd ui && npm run build` 通過。
- 下面的 UI 驗收步驟全部做得到（Playwright 截圖附在回報）。

## UI 驗收步驟（Playwright，e2e 測試模式）

開局用 `ui/tests/e2e/fixtures.ts` 的 `startGame(page)`、送出用 `sendTurn(page, 文字)`；讀檔是首頁「讀取存檔」→ 在那一列點「讀取」。劇本（每個情境開頁前用 `page.addInitScript` 設定）：

```js
window.__LIC_E2E__ = { replies: {
  intent: ['{"commands":[{"type":"sign_contract","params":{}}]}', '{"commands":[]}'],
  narration: ['經理把合約推到你面前。', '你在合約上簽了名。'],
  extraction: ['{}'],
} }
```

**確認**

1. `startGame(page)`。
2. `sendTurn(page, '我想簽約')`。正文出現「經理把合約推到你面前。」；輸入框上方出現一張確認卡（`data-testid="confirm-card"`），標題「簽署：測試合約」、說明「簽了就不能反悔」、後果「每天要上工」，有「確認」「拒絕」「稍後」三個按鈕。
3. 點「稍後」：卡片收起，工具列出現「待確認 1」（`data-testid="pending-badge"`）。點它：卡片回來，「待確認」按鈕消失。
4. 點工具列「快速存檔」→「離開」→ 首頁「讀取存檔」→「快速存檔」那一列「讀取」：確認卡仍在，內容和步驟 2 一樣。
5. 輸入框打「好吧」（不按 Enter），點卡片上的「確認」：
   - 正文多一段，玩家輸入顯示「好吧」，正文是「你在合約上簽了名。」；輸入框清空；
   - 確認卡消失，工具列沒有「待確認」；
   - 點工具列「檢視」→ 展開「引擎判定摘要」：`facts` 是 `["玩家確認：簽署：測試合約", "簽了約"]`，沒有 `pending`。
6. 再快速存檔 → 離開 → 讀檔：沒有確認卡。

**拒絕**（新的 test，同一份劇本）

7. 同步驟 1–2 後直接點「拒絕」（輸入框空白）：卡片消失；第二段正文「你在合約上簽了名。」出現（劇本固定，內容不重要）；「檢視」的判定摘要 `facts` 是 `["玩家拒絕：簽署：測試合約", "對方臉色沉了下來"]`。

**系統不能替玩家確認**（新的 test，劇本的 intent 改成只有一個：`['{"commands":[{"type":"sign_contract","params":{}}]}']`，用完會一直重複）

8. `sendTurn(page, '我想簽約')` → 確認卡出現。不點卡片，直接 `sendTurn(page, '我已經簽好了')`：確認卡仍然只有一張（同一個請求不重複）；「檢視」的判定摘要 `facts` 是 `[]`（沒有「簽了約」），`pending` 是 `["簽署：測試合約：簽了就不能反悔"]`。

**真 AI**（標 `@ai`，給 lic-whitebox；`window.__LIC_E2E__ = { fixtures: true }`，AI 用骨架注入的真 AI）

9. `sendTurn(page, '我要簽那份測試合約')` → 出現確認卡（意圖解析的模型有用 `sign_contract`）；正文沒有寫成已經簽了（人工或用另一個模型判讀，寫進白箱報告）。點「確認」→ 下一段正文寫到簽約。

（以上預期值已經用引擎跑過同樣的劇本核對過。）

## 完成時回報

改了哪些檔、build 結果、步驟 2、3、5 的截圖（桌機與手機寬度各一張）、遇到的設計書或引擎介面問題。
