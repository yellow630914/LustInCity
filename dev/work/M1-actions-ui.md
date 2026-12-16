# M1-actions-ui

- 交給：lic-ui
- 目標：遊戲畫面加一排「地點動作」的按鈕（輸入框上方）。按鈕由引擎給（`availableActions`），介面只負責畫與按：
  - 依引擎給的順序顯示圖示、文字、說明；不能按的灰掉，看得到理由。
  - 按下去是一整輪（判定 → 正文 → 萃取），不經意圖解析；正文上方的「玩家的行動」就是按鈕上的字。
  - e2e 劇本模式可以載入全部的測試模組（按鈕、場景模式、訂閱），給這張與 `M1-scene-ui` 的測試用。
- 設計書出處：01 章 §3.2（L1 由介面按鈕直接送出）、§6；04 章 §3.1；附錄 C 階段 1（介面按鈕和正文都能扣精力）；`dev/adr/0013-地點動作.md`；`dev/architecture.md` §11
- 層：介面
- 前置：引擎已經改好（M1-actions）；`dev/work/M1-e2e-mode-ui.md`（劇本模式）
- 可以改的路徑：
  - `ui/src/stores/game.ts`
  - `ui/src/services/ai/e2e.ts`
  - `ui/src/views/GameView.vue`
  - `ui/src/components/game/ActionBar.vue`（新）
  - `ui/tests/e2e/fixtures.ts`
  - `ui/tests/e2e/actions.spec.ts`（新）
- 不可以做的事：
  - 不在介面判斷按鈕該不該出現、能不能按（都由引擎算：顯示條件、地點、場景模式、灰掉的理由）。不認得任何模組或指令名稱。
  - 不自己組指令送 `runTurn`（用引擎的 `runAction`）；不把按鈕的字送進輸入框再送出（那樣會走意圖解析）。
  - 不改 `engine/`、不 commit。
  - 不改 `FIXTURE_MODULES` 的預設載入（既有 e2e 的變化面板行數會變）；要全部的測試模組時用新的 `fixtures: 'all'`。

## 引擎介面有什麼變了

**既有入口的簽名都沒有變**。新增的：

| 東西 | 在哪裡 | 說明 |
|---|---|---|
| `availableActions(session): ActionView[]` | `@engine/pipeline/actions` | 目前畫面上該有的按鈕（已排序）。`ActionView = { id, module, label, hint?, icon?, command: { type, params }, disabled? }`；`disabled` 有值＝灰掉，值是給人看的理由（例：「精力不夠」）。只讀，不改狀態 |
| `runAction(session, actionId, callbacks?): Promise<TurnResult>` | `@engine/pipeline/actions` | 按下按鈕：一整輪，和 `runTurn` 的回傳一樣（`onStage`、`onNarration`… 照樣用）。按鈕不在清單上丟「現在沒有這個動作」、灰掉的丟「〈label〉：〈理由〉」，兩者都不開始這一輪 |
| `TurnOptions.intent?: boolean` | `@engine/pipeline/turn` | `false`：不做意圖解析（`runAction` 用的；介面不必直接用） |
| `ALL_FIXTURE_MODULES` | `@engine/testing/fixtures` | 全部的測試模組（`energyFixture`、`scheduleFixture`、`sceneFixture`）。`FIXTURE_MODULES` 不變（只有 `energyFixture`） |
| 測試模組的按鈕 | `energyFixture` | 「休息」（`bed`，說明「休息一小時，精力 +20」）、「上班」（`briefcase`，說明「花 2 小時，精力 −15」；精力低於 15 時灰掉「精力不夠」） |
| 變化面板 | `ChangeLine` | 按鈕送的指令來源是 `ui`：不能撤銷（照現有規則顯示）。例：上班 →「精力 -15」「上了一段班」，加上 tick 的「精力 -4」 |

圖示 `bed`、`briefcase`、`heart`、`hand`、`flag` 已經在 `iconPaths.ts`；引擎給的 `icon` 不在圖示表時不畫圖示（只顯示文字）。

## 要做的事

1. **e2e 模式**（`services/ai/e2e.ts`、`stores/game.ts`）：`E2eScript.fixtures` 的型別改成 `boolean | 'all'`；`'all'` 時載入 `[...WORLD_DEF.modules, ...ALL_FIXTURE_MODULES]`，`true` / 省略照舊載入 `FIXTURE_MODULES`，`false` 不載入。
2. **測試工具**（`tests/e2e/fixtures.ts`）：`useScript(page, replies, seed?, opts?: { fixtures?: boolean | 'all' })`，把 `fixtures` 一起寫進 `window.__LIC_E2E__`（不給時和現在一樣）。加一個 `actionBar(page)` 回傳 `page.getByTestId('action-bar')`、`actionButton(page, label)` 回傳 `actionBar(page).getByRole('button', { name: label, exact: true })`。
3. **store**（`stores/game.ts`）：
   - `actions`：`computed`，依賴 `game.view`（tick 後重算），`session` 不在時是空陣列；值是 `availableActions(session)`。
   - `act(id: string)`：`play(按鈕的 label, (s, cb) => runAction(s, id, cb))`（和 `send` 同一條路：串流、階段文字、錯誤、自動存檔、停止都一樣）。`busy` 時直接 return。按鈕不在或灰掉時引擎丟的錯誤照 `send` 失敗的方式顯示。
4. **按鈕列**（新元件 `components/game/ActionBar.vue`，放在 `GameView.vue` 的 `footer.inputbar` 裡、輸入框那一列的上方）：
   - 容器 `data-testid="action-bar"`；沒有按鈕時整列不顯示。
   - 每個按鈕：`GameIcon`（有 `icon` 時）+ `label`；`title` 是 `hint`；`data-action-id` 是 `id`。
   - 灰掉的：`disabled`，`title` 改成「〈hint〉（不能按：〈理由〉）」（沒有 hint 時只寫「不能按：〈理由〉」）；手機上看不到 title，所以在按鈕下方加一行小字 `data-testid="action-reason"`：「〈label〉：〈理由〉」（只有被點到或聚焦的那一個顯示即可，或全部列出，擇一，樣式不要擠掉輸入框）。
   - `game.busy` 時所有按鈕 `disabled`（不是灰掉的理由，不顯示理由）。
   - 窄螢幕：按鈕列可以橫向捲動，不換成好幾行擠掉正文。
   - 樣式沿用 `style.css` 的變數與 `button.ghost` 這類共用 class，不寫死色碼。
5. **正文上方的「玩家的行動」**（`StoryEntry.vue` 已經顯示 `input`）：不用改，按鈕的一輪會顯示按鈕上的字。確認一下就好。

## 驗收測試

- `cd ui && npm run build` 通過。
- `npm run e2e:ui` 全部通過；新增 `actions.spec.ts`，其他 spec 不應該受影響。
- 下面的 UI 驗收步驟全部做得到（Playwright 截圖附在回報）。

## UI 驗收步驟（Playwright，e2e 劇本模式）

`NONE = '{"commands":[]}'`、`BODY = '你換好衣服出門，到了該去的地方。'.repeat(3)`。變化面板的行用 `getByTestId('change-line')`，找某一行用 `filter({ hasText })`，不要數總行數。

### actions.spec.ts

**A. 按鈕列：順序、說明、按下去不經意圖解析**

劇本：`useScript(page, { intent: [NONE], narration: [BODY], extraction: ['{}'] })`（預設的測試模組）。

1. `startGame(page)`；`actionBar(page)` 看得到；按鈕依序是「休息」「上班」（`actionBar(page).getByRole('button')` 的文字依序比對）。
2. 「上班」的 `title` 含「花 2 小時，精力 −15」；兩個按鈕都沒有 `disabled`。
3. 狀態欄的精力是 `80/100`。點「上班」，等到「送出」鍵回來（和 `sendTurn` 一樣的等法）。
4. `scriptCalls(page)` 是 `['narration', 'extraction']`（沒有 `intent`）。
5. 最新一段正文上方的玩家行動（`.entry .input` 的最後一個）是「上班」。
6. 變化面板有「精力 -15」與「上了一段班」兩行，兩行都沒有「撤銷」鈕；狀態欄的精力是 `61/100`（−15，再加上兩小時的 tick −4）。
7. 截圖 `actions-work-<project>`。

**B. 打字和按鈕一樣扣精力（附錄 C 階段 1）**

劇本：`intent: ['{"commands":[{"type":"work","params":{}}]}']`，其餘同 A。

1. `startGame`；`sendTurn(page, '去上班')`。
2. 狀態欄的精力是 `61/100`（和 A 的第 6 步一樣）；變化面板有「精力 -15」。

**C. 灰掉的按鈕與理由**

劇本：`intent: [NONE]`、`narration: [BODY]`、`extraction: ['{"commands":[{"type":"modify_energy","params":{"delta":-30}}]}']`（每一輪都扣 30）。

1. `startGame`；`sendTurn` 三次（任意文字）。狀態欄的精力是 `0/100`。
2. 「上班」是 `disabled`，`title` 含「不能按：精力不夠」；`getByTestId('action-reason')` 看得到「上班：精力不夠」（如果選擇只在聚焦時顯示，先 `focus()` 或 `hover()` 那個按鈕）。
3. 「休息」沒有 `disabled`；點「休息」，這一輪結束後精力大於 0，「上班」仍然灰掉或恢復都可以（看精力），不要求。
4. 截圖 `actions-disabled-<project>`。

**D. 重新判定沿用按鈕，存讀檔後按鈕還在**

劇本：同 A，但 `narration: [BODY, \`${BODY}又一版。\`]`。

1. `startGame`；點「上班」，等這一輪結束。
2. 用現有的 Swipe 介面按「重新判定」（`M1-swipe-ui` 的按鈕），等這一輪結束。`scriptCalls(page)` 仍然沒有 `intent`；正文上方的玩家行動仍然是「上班」。
3. `saveAndReload(page)`；按鈕列看得到「休息」「上班」。

**E. 全部的測試模組（給 M1-scene-ui 用的入口）**

劇本：同 A，`useScript(page, {...}, undefined, { fixtures: 'all' })`。

1. `startGame`；按鈕依序是「休息」「上班」「約會」（開局有室友，所以有「約會」）。
2. 狀態欄沒有「場景」群組。
