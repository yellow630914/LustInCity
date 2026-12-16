# M1-calendar-ui

- 交給：lic-ui
- 目標：狀態欄與紀要的時間帶星期（「第 1 天（週一）09:00」）；狀態欄的「行事曆」一組（引擎畫好的 status 群組）、本輪變化的行程與提醒都能從瀏覽器驗收；e2e 劇本模式可以固定存檔種子，讓擲骰的結果可以驗。
- 設計書出處：03 章 §5.1（「時間：第 12 天（週五）21:40」）、§7（狀態欄）；06 章 §7（行事曆）；01 章 §3.5（亂數）；`dev/adr/0005-亂數.md`、`dev/adr/0006-曆法與行事曆.md`
- 層：介面
- 前置：
  - `dev/work/M1-calendar-data.md`（世界包加上曆法；沒有它時間只會是「第 1 天 09:00」，步驟 1 的星期驗不到）
  - `M1-changes-ui`（本輪變化面板與撤銷）、`M1-swipe-ui`（重生成、重新判定、版本切換）：驗收步驟要用
- 可以改的路徑：
  - `ui/src/components/game/StatusPanel.vue`、`ui/src/components/game/StoryEntry.vue`、`ui/src/components/dialogs/RecordsDialog.vue`
  - `ui/src/stores/game.ts`（只有 `newGame` 那一行）、`ui/src/services/ai/e2e.ts`（`E2eScript` 加 `seed`）
  - `ui/tests/e2e/calendar.spec.ts`（新檔，寫下面的 UI 驗收步驟）
- 可以用的介面（engine，以 `@engine/*` 引用）：
  - `engine/src/world/calendar.ts`：`formatWorldTime(calendar, time): string`——`calendar` 傳 `session.world.calendar`（世界沒有曆法時是 `undefined`，結果和 `formatGameTime` 一樣是「第 N 天 HH:MM」）。
  - `engine/src/pipeline/session.ts`：`newGameFromWorld(world, { seed })`——`seed` 是存檔種子（32 位元無號整數）；不給就隨機。
  - 狀態欄的「行事曆」一組是核心模組 `core.calendar` 的 status 群組（`id: 'calendar'`、`title: '行事曆'`、`icon: 'calendar'`），`StatusPanel.vue` 現有的 `groups` 迴圈就會畫出來，**不用另外寫元件**。項目的 `label`（例「今天 11:00」「進行中」）、`text`（行程名稱，衝突時尾巴加「（時間衝突）」）、`hint`（滑鼠移上去：「第 1 天（週一） 11:00–12:00・商圈」）都由引擎給。
  - 本輪變化（`TurnResult.changes`）多了兩種行：加入或取消行程（圖示 `calendar`，AI 提出的可以撤銷）、到時提醒（圖示 `bell`，系統發出，不能撤銷）。圖示都已經在 `iconPaths.ts`，`ChangesPanel.vue` 照現有邏輯就會畫出來。
  - 測試模組（`FIXTURE_MODULES`）多了 L1 指令 `try_luck`：擲 1–100，本輪變化出現「碰運氣：擲出 N（成功）」或「（失敗）」（不超過精力 80 就成功）。點數由「存檔種子 + 事件序號」決定。
- 不可以做的事：
  - 不在元件裡算日期、星期或行程（一律用 `formatWorldTime` 與引擎的 status 群組）。
  - 不改 `engine/`、不 commit。
  - 正式遊玩的新遊戲不指定種子（只有 `__LIC_E2E__.seed` 有值時才傳）。

## 要做的事

1. **時間帶星期**：下面四個地方的 `formatGameTime(t)` 換成 `formatWorldTime(世界的 calendar, t)`（`import { formatWorldTime } from '@engine/world/calendar'`；世界從 `game.view.world` 或 session 取，和該元件現在取世界的方式一樣）：
   - `StatusPanel.vue` 第 57 行附近的時間（`.when`）
   - `StatusPanel.vue` 第 91 行附近最近紀要的時間
   - `StoryEntry.vue` 第 43 行附近紀要的時間
   - `RecordsDialog.vue` 第 35 行附近紀要的時間
2. **e2e 劇本的種子**：`ui/src/services/ai/e2e.ts` 的 `E2eScript` 加

   ```typescript
   /** 新遊戲的存檔種子（固定擲骰的結果用）；省略時隨機 */
   seed?: number
   ```

   `game.ts` 的 `newGame`：`newGameFromWorld(..., e2eScript()?.seed !== undefined ? { seed: e2eScript()!.seed } : {})`（第二個參數之外照舊）。
3. 不用加新元件：確認「行事曆」一組、行程與提醒的變化行都畫得出來，手機版也看得到。

## 驗收測試

- `cd ui && npm run build` 通過；`npm run e2e:ui` 原本的測試不變紅。
- 下面的 UI 驗收步驟寫成 `ui/tests/e2e/calendar.spec.ts`，全部通過（截圖附在回報）。

## UI 驗收步驟（Playwright，e2e 劇本模式）

開局用 `ui/tests/e2e/fixtures.ts` 的 `startGame(page)`（開局是第 1 天 09:00；有曆法後是 2025 年 9 月 1 日週一）、送出用 `sendTurn(page, 文字)`。「行事曆」指狀態欄標題為「行事曆」的那一組；「變化面板」指 `data-testid="changes-panel"`、每一行是 `data-testid="change-line"`。

### A. 行程與提醒

劇本：

```js
window.__LIC_E2E__ = { replies: {
  intent: [
    '{"commands":[]}',
    '{"commands":[]}',
    '{"commands":[{"type":"wait","params":{"minutes":100,"activity":"等人"}}]}',
    '{"commands":[{"type":"wait","params":{"minutes":30,"activity":"過去商圈"}}]}',
    '{"commands":[{"type":"wait","params":{"minutes":60,"activity":"吃飯"}}]}',
  ],
  narration: ['測試正文。'],
  extraction: [
    '{"narrativeLine":"約了小魚","commands":[{"type":"add_calendar_entry","params":{"title":"和小魚在商圈見面","day":1,"time":"11:00","location":"商圈"}}]}',
    '{"narrativeLine":"約了牙醫","commands":[{"type":"add_calendar_entry","params":{"title":"看牙醫","day":2,"time":"10:00"}}]}',
    '{}',
  ],
} }
```

1. `startGame(page)`：狀態欄的時間是「第 1 天（週一）09:00」；「行事曆」一組只有一行：「今天」「2025 年 9 月 1 日 週一」。
2. `sendTurn(page, '答應小魚')`：時間「第 1 天（週一）09:05」；正文下方紀要的時間也帶「（週一）」。「行事曆」多一行「今天 11:00」「和小魚在商圈見面」，滑鼠移上去的提示是「第 1 天（週一） 11:00–12:00・商圈」。變化面板有一行「行事曆：第 1 天（週一）11:00 和小魚在商圈見面」，有撤銷按鈕。
3. `sendTurn(page, '再約牙醫')`：「行事曆」多一行「明天 10:00」「看牙醫」（排在小魚那一行之後）。在變化面板「行事曆：第 2 天（週二）10:00 看牙醫」那一行按撤銷：那一行標成已撤銷，「行事曆」裡不再有「看牙醫」。
4. `sendTurn(page, '等一下')`：時間「第 1 天（週一）10:50」。變化面板有「提醒：和小魚在商圈見面（第 1 天（週一）11:00）」（鈴鐺圖示，**沒有**撤銷按鈕）。`window.__LIC_E2E__.calls` 最後一個 `narration` 的 `user` 包含「行事曆提醒：第 1 天（週一）11:00 和小魚在商圈見面（商圈），還有 10 分鐘」。
5. `sendTurn(page, '過去')`：時間 11:20；「行事曆」那一行的 label 變成「進行中」。變化面板沒有新的提醒（提醒只發一次）。
6. 快速存檔 → 離開 → 首頁「讀取存檔」→ 讀「快速存檔」：時間與「行事曆」和步驟 5 一樣。
7. `sendTurn(page, '吃飯')`：時間 12:20；「行事曆」只剩「今天」那一行（行程結束後移除）。
8. 手機版（`mobile` project）：做步驟 1–2，打開狀態欄（手機版放狀態欄的地方），看得到「行事曆」一組與「今天 11:00」那一行。

### B. 亂數（存檔種子固定）

劇本：

```js
window.__LIC_E2E__ = { seed: 7, replies: {
  intent: ['{"commands":[{"type":"try_luck","params":{}}]}'],
  narration: ['版本一。', '版本二。', '版本三。'],
  extraction: ['{}'],
} }
```

9. `startGame(page)` → `sendTurn(page, '碰碰運氣')`：變化面板有一行符合 `/^碰運氣：擲出 (\d+)（(成功|失敗)）$/`，記下點數 N。這一行**沒有**撤銷按鈕（引擎判定的結果）。
10. 點「重生成」：正文變成「版本二。」，變化面板的點數仍是 N（重生成不重擲骰）。
11. 點「重新判定」：正文「版本三。」，變化面板有新的一行「碰運氣：擲出 M（…）」（M 可能剛好等於 N，不驗不同）；點「‹」切回第一版：點數是 N。
12. `page.reload()` → 首頁開新遊戲（`startGame(page)`）→ `sendTurn(page, '碰碰運氣')`：點數仍是 N（同一個種子、同一個輸入，結果一樣）。

### C. 真 AI（標 `@ai`，給 lic-tester-whitebox；用骨架注入的真 AI，`__LIC_E2E__ = { fixtures: true }`）

13. `sendTurn(page, '我傳訊息跟周以寧說好，後天晚上七點在商圈一起吃飯')`：「行事曆」多一行「後天 19:00」（名稱由 AI 寫，要提到周以寧或吃飯）；變化面板「行事曆：第 3 天（週三）19:00 …」可以撤銷。萃取沒有記下、日期或時間錯了，寫進白箱報告（萃取品質）。
14. 再送一輪「我跟周以寧說改成大後天」：理想是取消原本那一筆、加一筆第 4 天的（AI 用 cancel_calendar_entry + add_calendar_entry）；實際行為寫進白箱報告。
15. 提醒：連續送「我在家休息到傍晚」這類輸入，讓時間推進到第 3 天 18:30 以後（一輪最多等 720 分鐘）。提醒出現的那一輪：變化面板有「提醒：…」；看正文有沒有自然帶到這個約定（劇情鉤子，AI 可以不採用），寫進報告。

## 完成時回報

改了哪些檔、build 與 e2e 結果、截圖（步驟 2、4、9 的桌機版，步驟 8 的手機版）。如果前置工單還沒做完（例：時間沒有星期），回報卡在哪一步。
