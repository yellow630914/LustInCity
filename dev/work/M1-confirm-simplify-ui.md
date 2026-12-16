# M1-confirm-simplify-ui

- 交給：lic-ui
- 目標：配合「萃取不做合理性審查」與「確認簡化」（使用者 2026-12-16 的決定 3、5）改介面：
  - 拿掉「稍後」。
  - 確認卡只活一輪。
  - 變化面板照引擎給的句子顯示，多了「正文寫了主角的重大決定，未記錄」一行（附重生成）。
  - 敘事生成的地點顯示名稱。
- 設計書出處：01 章 §3.3、§3.4、§3.6、§4.2、§4.4；`dev/adr/0007-萃取不做合理性審查.md`；`dev/adr/0008-確認簡化.md`；`dev/architecture.md` §6、§8
- 層：介面
- 前置：引擎已經改好（這一批）；`dev/work/M1-e2e-mode-ui.md`（劇本模式）
- 可以改的路徑：
  - `ui/src/components/game/ConfirmCards.vue`
  - `ui/src/components/game/ChangesPanel.vue`
  - `ui/src/components/game/StatusPanel.vue`
  - `ui/src/components/dialogs/RecordsDialog.vue`
  - `ui/src/views/GameView.vue`
  - `ui/src/stores/game.ts`
  - `ui/src/stores/ui.ts`
  - `ui/tests/e2e/confirm.spec.ts`、`ui/tests/e2e/changes.spec.ts`（照下面的 UI 驗收步驟改寫）
  - `ui/tests/e2e/scene.spec.ts`（新）
- 不可以做的事：
  - 不在元件裡判斷能不能確認、會不會作廢、能不能撤銷（都在引擎）。
  - 不自己組變化面板的文字（引擎的 `text` 已經是完整的句子）。
  - 不讓任何自動流程替玩家按確認。
  - 不改 `engine/`、不 commit。

## 引擎介面有什麼變了

**入口的簽名都沒有變**：`runTurn(session, input, { commands, onStage, onText, signal })`、`answerCommand(id, 'confirm' | 'decline')`、`turnChanges(session, turn)`、`undoChange(session, eventId)`、`regenerateTurn(session)` 照舊。變的是語意與資料：

| 東西 | 以前 | 現在 |
|---|---|---|
| 意圖解析出的重大行動（例：玩家說「我簽」） | 一律出確認卡 | **直接執行**；只有玩家的話有歧義（意圖解析標 `"ask": true`）才出確認卡 |
| `state.pending` | 所有還沒回答的請求，可以一直留著 | 只有**這一輪**問的。玩家下一次送出（不管有沒有回答）判定完之後，沒回答的作廢，從 `state.pending` 消失 |
| 「稍後」 | 介面把卡片收起來（`ui.deferred`） | **拿掉**。沒有「稍後」這種狀態 |
| `ChangeLine.kind` | `change` / `rejected` / `pending` | 多一種 `decision`：正文替主角做了重大決定，沒有記錄（`icon: 'hand'`） |
| 被拒絕的行（`kind: 'rejected'`）的 `text` | 「「fly」不是可用的行動」這種開發者看的句子，介面包成「AI 嘗試：…（已拒絕）」 | 完整的句子，開頭是「沒有發生：」（寫正文之前）或「沒有記錄：」（萃取），**照樣顯示，不要再包** |
| 之前輪次的確認請求那一行 | 「需要確認：…」 | 「需要確認：…（已確認）」「（已拒絕）」「（沒有回答）」，`kind: 'change'` |
| 萃取照正文推進的時間 | 不會發生（萃取不能推進時間） | 一行「時間過了 X（現在 Y）」（`icon: 'hourglass'`，不能撤銷） |
| 萃取照正文去了別處 | 不會發生 | 「來到……」（`icon: 'pin'`，可撤銷）；清單上沒有的地點先有一行「新地點：……」（`icon: 'map'`，先撤銷「來到」之後才能撤銷） |
| 地點 id | 一定在 `world.locations` 裡 | 也可能是敘事生成的地點（id 像 `loc_n7`），存在 `state.modules['core.space'].places`。**名稱一律用引擎的 `locationName(session, id)`**（`@engine/pipeline/session`），不要直接查 `world.locations` |
| 撤銷「來到……」 | — | 紀要的地點也跟著改回去（`record_revised`，紀要換成新物件） |

## 要做的事

1. **拿掉「稍後」**
   - `ConfirmCards.vue`：刪掉「稍後」按鈕與 `later()`；卡片直接列出 `game.view.state.pending` 的每一個請求。
   - `ui.ts`：刪掉 `deferred`。`game.ts` 裡三個 `useUi().deferred = []` 一起刪。
   - `GameView.vue`：刪掉 `deferredCount` 與工具列的「待確認 N」按鈕（`data-testid="pending-badge"`）及它的樣式。
2. **確認卡只活一輪**
   - 卡片下方加一行小字（`data-testid="confirm-hint"`）：「也可以直接打字回答；這一輪沒有回答，下一輪就作廢。」
   - 玩家不點卡片、直接送出下一句時，判定完之後 `state.pending` 已經清空，卡片自然消失。不需要介面另外處理。
3. **變化面板**（`ChangesPanel.vue`）
   - `rejected`：直接顯示 `l.text`，拿掉「AI 嘗試：…（已拒絕）」的包裝；維持灰色（`.line.rejected`）。
   - `decision`：
     - 圖示用 `l.icon`（`hand`），沒有就用 `hand`。
     - 文字照樣顯示。
     - 在**最新一輪**（`last` 為真）的這一行後面放「重生成」按鈕：
       - 和 `StoryEntry.vue` 的重生成按鈕同一套：`:disabled="game.busy || !game.swipe.canRegenerate"`，`title` 一樣，點了 `game.regenerate()`。
       - 這一輪有好幾行 `decision` 時只在第一行放按鈕。
   - `pending`：標籤文字改成「等待回答」（原本「等待確認」）。
   - `change`：不變（撤銷、已撤銷）。
4. **地點名稱**：store 加 `placeName(id: string): string`，呼叫 `locationName(session, id)`。換掉以下直接查 `world.locations[...]?.name` 的地方：
   - `StatusPanel.vue` 的所在地（`.where`）與最新紀要那一行。
   - `GameView.vue` 第 24 行附近。
   - `RecordsDialog.vue` 的 `locName`。
   - `game.ts` 第 286、335 行附近。

   `computed` 要依賴 `game.view`，tick 後才會重算。開局畫面（`NewGameView`）的地點選單不用改。
5. 樣式沿用 `style.css` 的變數與共用 class，不寫死色碼。

## 驗收測試

- `cd ui && npm run build` 通過。
- `npm run e2e:ui` 全部通過。`confirm.spec.ts`、`changes.spec.ts` 照下面改寫，新增 `scene.spec.ts`，其他 spec 不應該受影響。
- 下面的 UI 驗收步驟全部做得到（Playwright 截圖附在回報）。

## UI 驗收步驟（Playwright，e2e 劇本模式）

開局用 `startGame(page)`，送出用 `sendTurn(page, 文字)`，存讀檔用 `saveAndReload(page)`，判定摘要用 `inspectBrief(page)`（都在 `ui/tests/e2e/fixtures.ts`）。`ASK`、`SIGN`、`NONE` 是：

```js
const ASK = '{"commands":[{"type":"sign_contract","params":{},"ask":true}]}'   // 玩家的話有歧義
const SIGN = '{"commands":[{"type":"sign_contract","params":{}}]}'             // 玩家說得明確
const NONE = '{"commands":[]}'
```

### confirm.spec.ts

**A. 話有歧義才出確認卡；存讀檔；打字＋確認**（劇本 `intent: [ASK, NONE]`、`narration: ['經理把合約推到你面前。', '你在合約上簽了名。']`、`extraction: ['{}']`）

1. `sendTurn(page, '好吧……')`。
   - 正文出現「經理把合約推到你面前。」。
   - 一張確認卡（`confirm-card`）：標題「簽署：測試合約」、說明「簽了就不能反悔」、後果「每天要上工」、小字「也可以直接打字回答；這一輪沒有回答，下一輪就作廢。」（`confirm-hint`）。
   - 只有「確認」「拒絕」兩個按鈕，沒有「稍後」。
   - 工具列沒有 `pending-badge`。
2. 這一輪的變化面板有一行「需要確認：簽署：測試合約」，標籤「等待回答」，沒有撤銷鈕。
3. `saveAndReload(page)`：確認卡還在，內容同步驟 1。
4. 輸入框打「好吧」（不按 Enter），點「確認」。
   - 正文「你在合約上簽了名。」；輸入框清空；確認卡消失。
   - 判定摘要 `facts` 是 `["玩家確認：簽署：測試合約", "簽了約"]`，沒有 `pending`。
   - 最新一輪的變化面板有「確認：簽署：測試合約」「簽下測試合約」兩行，都沒有撤銷鈕。
   - 展開第一輪的變化面板：那一行變成「需要確認：簽署：測試合約（已確認）」，沒有「等待回答」標籤。
5. 再 `saveAndReload(page)`：沒有確認卡。

**B. 拒絕**（同 A 的劇本）

6. `sendTurn(page, '好吧……')` 後直接點「拒絕」（輸入框空白）。
   - 卡片消失。
   - 判定摘要 `facts` 是 `["玩家拒絕：簽署：測試合約", "對方臉色沉了下來"]`。
   - 最新一輪的變化面板有「拒絕：簽署：測試合約」「對方記下你拒絕了」。
   - 第一輪那一行是「需要確認：簽署：測試合約（已拒絕）」。

**C. 沒有回答：下一輪作廢，不是拒絕**（劇本 `intent: [ASK, NONE]`、`narration: ['經理把合約推到你面前。', '你看向窗外。']`）

7. `sendTurn(page, '好吧……')` → 確認卡出現。
8. 不點卡片，`sendTurn(page, '先不管這個，看看窗外')`。
   - 確認卡消失。
   - 判定摘要 `facts` 是 `[]`，沒有 `pending`。
   - 最新一輪沒有變化面板（這一輪沒有變化）。
   - 展開第一輪的變化面板：「需要確認：簽署：測試合約（沒有回答）」。
   - 狀態欄的精力仍是 80/100（拒絕的後果沒有發生）。
9. `saveAndReload(page)`：沒有確認卡。

**D. 玩家說得明確：直接執行，不出卡**（劇本 `intent: [SIGN, NONE]`、`narration: ['你在合約上簽了名。']`）

10. `sendTurn(page, '我簽')`。
    - 沒有確認卡。
    - 判定摘要 `facts` 是 `["簽了約"]`。
    - 變化面板只有一行「簽下測試合約」，沒有撤銷鈕。

**E. 正文替主角做了重大決定：不記錄，可以重生成**

劇本：

```js
intent: [NONE]
narration: ['經理握著你的手簽下了名字。', '你把合約推了回去，說要再想想。']
extraction: ['{"narrativeLine":"簽約","majorDecisions":["主角在合約上簽了名"]}', '{}']
```

11. `sendTurn(page, '看看合約')`。
    - 沒有確認卡。
    - 變化面板一行「正文寫了主角的重大決定，未記錄：主角在合約上簽了名」（手的圖示），後面有「重生成」按鈕。
12. 點那一行的「重生成」：
    - 正文換成「你把合約推了回去，說要再想想。」。
    - 這一輪沒有變化面板。
    - 版本切換顯示 2/2。

### changes.spec.ts

**F. 被拒絕的行照引擎的句子顯示**

把原本第一個 test 的劇本 extraction 第一個回應裡的 `{"type":"rest","params":{}}` 換成 `{"type":"try_luck","params":{}}`，其他不變（intent 仍是 `fly`）。步驟照舊，只改這兩行的預期：

- 第 0 行：「沒有發生：遊戲裡沒有對應的規則」。
- 第 3 行：「沒有記錄：碰運氣：結果要在寫正文之前由遊戲判定，正文寫的結果沒有記錄」。
- 兩行都沒有「AI 嘗試」也沒有「（已拒絕）」字樣，也沒有撤銷鈕。

其餘預期不變：

- 「本輪變化（4）」。
- 第 1 行「大堂酒吧晚上八點後才營業」、第 2 行「精力 -20」，各有撤銷鈕。
- 狀態欄 60/100。
- 撤銷兩項後紀要是 `[第 1 天 09:05｜老小區合租房] 枯坐`。

**原本「等待確認的那一行」test**：劇本的 intent 改成 `[ASK, NONE]`，`sendTurn(page, '好吧……')`。預期：一行「需要確認：簽署：測試合約」，標籤「等待回答」。

### scene.spec.ts（新）

**G. 萃取照正文到了新地點、時間過了一下午**

劇本：

```js
intent: [NONE]
narration: ['你搭公車穿過半個城，在巷口的舊書店前下了車，一待就是一下午。']
extraction: ['{"narrativeLine":"逛舊書店","scene":{"location":"巷口的舊書店","description":"堆滿二手書的小店","time":"16:30"}}', '{}']
```

13. `sendTurn(page, '出門走走')`。
    - 狀態欄所在地「巷口的舊書店」（不是 `loc_n…`），時間「第 1 天（週一）16:30」，精力 66/100。
    - 變化面板依序 4 行：
      - 「新地點：巷口的舊書店」（沒有撤銷鈕）
      - 「來到巷口的舊書店」（有撤銷鈕）
      - 「時間過了 7 小時 25 分鐘（現在 第 1 天（週一）16:30）」（沒有撤銷鈕）
      - 「精力 -14」（沒有撤銷鈕）
    - 紀要（`footer.meta .record` 的 title）是 `[第 1 天 16:30｜巷口的舊書店] 逛舊書店`。
14. 點「來到巷口的舊書店」的撤銷。
    - 狀態欄所在地「老小區合租房」。
    - 紀要變成 `[第 1 天 16:30｜老小區合租房] 逛舊書店`。
    - 「新地點：巷口的舊書店」那一行出現撤銷鈕。
    - 時間仍是 16:30（時間不倒回）。
15. 點「新地點：巷口的舊書店」的撤銷：那一行標「已撤銷」。
16. `saveAndReload(page)`：4 行都在，兩行「已撤銷」，所在地「老小區合租房」。

**H. 萃取寫的時間比這一輪開始還早**（劇本 `extraction: ['{"narrativeLine":"早上","scene":{"time":"08:00"}}']`）

17. `sendTurn(page, '出門')`。
    - 時間仍是「第 1 天（週一）09:05」。
    - 變化面板一行（灰色、沒有撤銷鈕）：「沒有記錄：時間：時間不能倒退（正文寫的是 第 1 天（週一）08:00，這一輪開始時已經 第 1 天（週一）09:05）」。

**真 AI**（標 `@ai`，給 lic-whitebox；`useFixtures(page)`）

18. `sendTurn(page, '我要簽那份測試合約')`：沒有確認卡（玩家說得明確）。正文寫到簽約；變化面板有「簽下測試合約」。
19. 新的一局，`sendTurn(page, '嗯……好吧')`，前一句先讓正文出現合約（例：第一輪 `sendTurn(page, '經理說有一份測試合約要給我看')`）。
    - 預期出確認卡（意圖解析有標 ask）；正文沒有寫成已經簽了。
    - 結果寫進白箱報告：模型判斷歧義的穩定度，是之後調 I2 規則的依據。

（A–H 的預期值已經用引擎跑過同樣的劇本核對過：世界包 lustincity + `FIXTURE_MODULES`，開局 09:00、第一輪判定後 09:05。）

## 完成時回報

- 改了哪些檔。
- build 與 e2e:ui 結果。
- 截圖（桌機與手機寬度各一張）：步驟 1（確認卡，沒有稍後）、8（第一輪那一行標「沒有回答」）、11（重大決定未記錄＋重生成）、13（新地點與時間）。
- 遇到的設計書或引擎介面問題。
