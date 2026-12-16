# M1-changes-ui

- 交給：lic-ui
- 目標：每段正文下方顯示「本輪變化」面板：這一輪改了什麼（事件摘要）、AI 嘗試了但被拒絕的事、等待確認的事；AI 提出的變化可以撤銷。
- 設計書出處：01 章 §4.4；02 章 §2.2.1（撤銷連動回合紀要）；`dev/adr/0003-事件摘要與本輪狀態變化.md`；`dev/architecture.md` §6
- 層：介面
- 前置：`dev/work/M1-e2e-mode-ui.md`（UI 驗收步驟要用 e2e 測試模式）
- 可以改的路徑：`ui/src/stores/game.ts`、`ui/src/components/game/ChangesPanel.vue`（新）、`ui/src/components/game/StoryEntry.vue`
- 可以用的介面（engine，以 `@engine/*` 引用）：
  - `turnChanges(session, turn): ChangeLine[]`：`engine/src/pipeline/changes.ts`。某一輪（目前分支上）的變化清單，依發生順序。
  - `undoChange(session, eventId): { ok, reason?, changes }`：同檔。撤銷一項變化；不能撤銷時 `ok: false` 附原因。
  - `ChangeLine`（`engine/src/kernel/types.ts`）：

    ```typescript
    interface ChangeLine {
      eventId: string
      kind: 'change' | 'rejected' | 'pending'   // 變化 / AI 嘗試但被拒絕 / 等待玩家確認
      text: string                               // 給玩家看的一行
      icon?: string                              // 介面圖示名（GameIcon 的 name），可能沒有或不在圖示表裡
      source?: 'ui' | 'intent' | 'extraction' | 'system' | 'director'
      undoable: boolean                          // 現在能不能撤銷（只限最新一輪、AI 提出的變化）
      undone: boolean                            // 已經撤銷
      requestId?: string                         // kind 為 pending 時，對應 state.pending 的請求 id
    }
    ```

  - **不要用 `TurnResult.changes`**（撤銷、讀檔之後就過時了）；一律用 `turnChanges` 現取。
  - 撤銷事實時，引擎會把那一輪的回合紀要（`state.records` 裡的那一筆）換成新物件（不就地修改），所以 `StoryEntry` 的 `record` prop 會變、footer 會重畫；不需要另外處理。
- 不可以做的事：
  - 不在介面判斷能不能撤銷、撤銷後狀態怎麼變（都在引擎）；不自己改 `session.state`。
  - 介面不得反客為主：面板是正文的附註，字小、顏色淡，不搶正文。
  - 不改 `engine/`、不動 `ui/tests/`、不 commit。

## 要做的事

1. **store**（`game.ts`）
   - `changesOf(turn: number): ChangeLine[]`：`session` 沒有時回 `[]`，否則 `turnChanges(session, turn)`。
   - `undo(eventId: string): string | null`：`busy` 時不做事；呼叫 `undoChange`；`ok` 為 false 時回傳 `reason`；成功時 `touch()`、`save(AUTO_SLOT)`，回傳 null。
2. **`ChangesPanel.vue`**（新）：props `{ turn: number; last: boolean }`。
   - `const lines = computed(() => { void game.view; return game.changesOf(props.turn) })`（`view` 每次 tick 都是新物件，撤銷後會重算）。
   - 清單是空的就整個不畫。
   - 外層 `<details class="changes" data-testid="changes-panel" :open="last">`，`<summary>` 是「本輪變化（n）」。最新一輪預設展開，舊的收起。
   - 每一行 `data-testid="change-line"`：
     - 圖示：`line.icon` 在 `ICON_PATHS` 裡就用它，否則 `kind` 為 rejected 用 `warning`、pending 用 `question`、其他用 `info`。
     - `change`：顯示 `text`；`undoable` 時右邊一個「撤銷」按鈕（`game.busy` 時 disabled）。點了呼叫 `game.undo(eventId)`，有錯誤訊息就 `ui.notify(訊息)`。
     - `change` 且 `undone`：文字加刪除線、顏色更淡，右邊顯示「已撤銷」，沒有按鈕。
     - `rejected`：顏色淡，顯示「AI 嘗試：{text}（已拒絕）」（01 §4.4 的寫法），沒有按鈕。
     - `pending`：顯示 `text`，右邊一個小標籤「等待確認」（確認卡在輸入框上方，見 M1-confirm-ui）。
3. **`StoryEntry.vue`**：在 `footer.meta` 之前放 `<ChangesPanel :turn="entry.turn" :last="last" />`。
4. 樣式沿用 `style.css` 的變數；手機寬度下一行放不下時文字換行，按鈕不換到下一行。

## 驗收測試

- `cd ui && npm run build` 通過。
- 下面的 UI 驗收步驟全部做得到（Playwright 截圖附在回報）。

## UI 驗收步驟（Playwright，e2e 測試模式）

開局用 `ui/tests/e2e/fixtures.ts` 的 `startGame(page)`、送出用 `sendTurn(page, 文字)`；讀檔是首頁「讀取存檔」→ 在那一列點「讀取」。劇本：

```js
window.__LIC_E2E__ = { replies: {
  intent: ['{"commands":[{"type":"fly","params":{}}]}', '{"commands":[]}'],
  narration: ['你在房間裡坐了很久，累得眼皮打架。', '你起身走走。'],
  extraction: [
    '{"narrativeLine":"枯坐","characters":[],"facts":["大堂酒吧晚上八點後才營業"],"commands":[{"type":"modify_energy","params":{"delta":-20}},{"type":"rest","params":{}}]}',
    '{}',
  ],
} }
```

1. `startGame(page)`。狀態欄「身體」的精力 80。
2. `sendTurn(page, '坐一下')`。正文下方出現展開的「本輪變化（4）」，四行依序是：
   1. 「AI 嘗試：「fly」不是可用的行動（已拒絕）」，沒有按鈕；
   2. 「大堂酒吧晚上八點後才營業」，有「撤銷」；
   3. 「精力 -20」，有「撤銷」；
   4. 「AI 嘗試：「rest」不能由 extraction 發出（已拒絕）」，沒有按鈕。

   狀態欄精力 60。正文下方紀要（`footer.meta .record`）的 `title` 屬性包含「大堂酒吧晚上八點後才營業」。
3. 點第 3 行的「撤銷」：那一行加刪除線、右邊顯示「已撤銷」、沒有按鈕；狀態欄精力 80。
4. 點第 2 行的「撤銷」：同樣變成「已撤銷」；紀要的 `title` 屬性變成「[第 1 天 09:05｜老小區合租房] 枯坐」（不再含那條事實）。
5. 快速存檔 → 離開 → 讀「快速存檔」：面板和步驟 4 一樣（兩行已撤銷、沒有任何「撤銷」按鈕），精力 80。
6. `sendTurn(page, '起來走走')`：第二段正文下方沒有面板（這一輪沒有變化）；第一段的面板收起成「本輪變化（4）」，點開後沒有任何「撤銷」按鈕（只有最新一輪能撤銷）。

**等待確認的那一行**（新的 test，劇本用 M1-confirm-ui 的確認劇本）

7. `sendTurn(page, '我想簽約')`：面板只有一行「需要確認：簽署：測試合約」，右邊有「等待確認」標籤，沒有「撤銷」。

**真 AI**（標 `@ai`，給 lic-whitebox；`window.__LIC_E2E__ = { fixtures: true }`）

8. 送幾輪會讓主角變累、得知新消息的輸入（例：「我去健身房跑了一小時」）：面板列出萃取記下的變化（精力、事實、人物）；任選一項撤銷，狀態欄與紀要跟著變。面板的行是否和正文對得上寫進白箱報告。

（以上預期值已經用引擎跑過同樣的劇本核對過。）

## 完成時回報

改了哪些檔、build 結果、步驟 2、4、6 的截圖（桌機與手機寬度各一張）、遇到的設計書或引擎介面問題（例：拒絕原因的文字給玩家看是否太技術性）。
