# M1-swipe-ui

- 交給：lic-ui
- 目標：最新一輪可以「重生成」（判定不變，只重寫正文）或「重新判定」（回到這一輪開始前整輪重跑）；各版本保留，可以左右切換；存讀檔後版本仍在。取代現在的「重寫」。
- 設計書出處：01 章 §5（5.1–5.3）；`dev/adr/0004-分支快照與Swipe.md`；`dev/architecture.md` §6
- 層：介面
- 前置：`dev/work/M1-e2e-mode-ui.md`（UI 驗收步驟要用 e2e 測試模式）
- 可以改的路徑：`ui/src/stores/game.ts`、`ui/src/components/game/StoryEntry.vue`、`ui/src/views/GameView.vue`
- 可以用的介面（engine，以 `@engine/*` 引用）：
  - `engine/src/pipeline/turn.ts`：
    - `regenerateTurn(session, { onStage, onText, signal }): Promise<TurnResult>`：重生成正文。
    - `rejudgeTurn(session, { onStage, onText, signal }): Promise<TurnResult>`：重新判定（同樣的輸入、同樣的介面指令）。
    - `swipeState(session): { canRegenerate, canRejudge, reason? }`：按鈕能不能按；不能按時 `reason` 給 tooltip。
    - `turnVersions(session, turn): TurnVersion[]`：`{ versionId, branchId, index, kind: 'original' | 'regenerate' | 'rejudge', current }`，依產生順序。
    - `switchVersion(session, versionId)`：切換到那一版（換到那一版所在分支的最新狀態）。
    - 失敗或中止時引擎自己還原狀態（和 `runTurn` 一樣），介面只要顯示錯誤。
  - `engine/src/pipeline/timeline.ts`：`saveGame(session): { state, timeline }`（存檔要存這兩樣）。
  - `createSession({ ..., state, timeline })`：`timeline` 可以是 `undefined`（舊存檔），引擎會從 `state` 建一個新的；舊存檔的最後一輪不能重來（`swipeState` 會說明原因）。
- 不可以做的事：
  - 不自己保存「上一輪開始前的狀態」或自己還原狀態（引擎的快照與分支負責）。
  - 不改 `engine/`、不動 `ui/tests/`、不 commit。
  - **注意**：`ui/tests/e2e/play.spec.ts` 的第二個測試按的是「重寫」按鈕；這張工單把它拿掉了。這張不改 `ui/tests/`，完成時在回報裡提醒總指揮，請搭 e2e 骨架的人改成「重生成」。

## 要做的事

1. **store**（`game.ts`）
   - `makeSession(state?: GameState, timeline?: Timeline)`：把 `timeline` 一起傳給 `createSession`（有值才傳）。
   - `newGame`：先用 `useWorld().world()` 建好開局狀態，再 `makeSession(state)`（不要建好 session 之後才換掉 `s.state`）。
   - 存檔格式改成 `interface SaveData { version: 2; gameId: string; state: GameState; timeline?: Timeline }`，`save()` 用 `saveGame(s)` 取得 `state` 與 `timeline`。`load()`、`importSave()` 讀 `version` 1 或 2 都可以，`makeSession(data.state, data.timeline)`。
   - `refresh()`：`makeSession(s.state, s.timeline)`（保留分支）。
   - 刪掉 `before`、`canReroll`、`reroll`。
   - 把 `send` 裡「建 pending、AbortController、跑一輪、存 last / warnings、touch、自動存檔、afterTurn、錯誤訊息」抽成共用的 `play(input: string, run: (s: Session, cb: TurnCallbacks) => Promise<TurnResult>, replace = false)`；`send` 用 `runTurn`，新增：
     - `regenerate()`：`play(最新一段正文的 playerInput, (s, cb) => regenerateTurn(s, cb), true)`。
     - `rejudge()`：`play(同上, (s, cb) => rejudgeTurn(s, cb), true)`。
   - `Pending` 加 `replace: boolean`（true 表示這一輪會取代最新一段正文）。
   - `swipe = computed(() => { void tick.value; const s = session.value; return s ? swipeState(s) : { canRegenerate: false, canRejudge: false } })`。
   - `versionsOf(turn: number): TurnVersion[]`：`session` 沒有時回 `[]`。
   - `switchTo(versionId: string)`：`busy` 時不做事；`switchVersion`，`last = null`、`warnings = []`、`touch()`、`save(AUTO_SLOT)`。
2. **`StoryEntry.vue`**（只在 `last` 那一段）
   - 拿掉「重寫」。換成兩個按鈕：
     - 「重生成」（圖示 `refresh`，title「判定不變，只重寫這段正文」）：`game.busy || !game.swipe.canRegenerate` 時 disabled，disabled 時 title 改成 `game.swipe.reason`。
     - 「重新判定」（圖示 `shuffle`，title「回到這一輪開始前，用同樣的輸入整輪重跑，結果可能不同」）：同上，看 `canRejudge`。
   - 版本切換（`data-testid="version-switch"`）：`versions = computed(() => { void game.view; return game.versionsOf(entry.turn) })`，`versions.length > 1` 才顯示：「‹」（`data-testid="version-prev"`）`i/n`「›」（`data-testid="version-next"`），`i` 是 `current` 那一版的 `index`；第一版時「‹」disabled、最後一版時「›」disabled；`busy` 時都 disabled。點了 `game.switchTo(相鄰版本的 versionId)`。
   - 插圖本來就以 `versionId` 為鍵，各版本各自保留插圖，不用改。
3. **`GameView.vue`**：`game.pending?.replace` 時，正文清單不畫最後一段（新的版本會在 pending 區塊串流出來，不要新舊兩段同時出現）；失敗或停止時最後一段照常顯示（引擎已還原）。

## 驗收測試

- `cd ui && npm run build` 通過。
- 下面的 UI 驗收步驟全部做得到（Playwright 截圖附在回報）。

## UI 驗收步驟（Playwright，e2e 測試模式）

開局用 `ui/tests/e2e/fixtures.ts` 的 `startGame(page)`、送出用 `sendTurn(page, 文字)`；讀檔是首頁「讀取存檔」→ 在那一列點「讀取」。時間看狀態欄（開局是第 1 天 09:00）。劇本：

```js
window.__LIC_E2E__ = { replies: {
  intent: [
    '{"commands":[{"type":"wait","params":{"minutes":30,"activity":"等人"}}]}',
    '{"commands":[{"type":"wait","params":{"minutes":90,"activity":"等人"}}]}',
  ],
  narration: ['版本一：你等了一會兒。', '版本二：你等了一會兒，換個說法。', '版本三：你等了很久。'],
  extraction: ['{}'],
} }
```

1. `startGame(page)`：還沒有正文，畫面上沒有「重生成」「重新判定」。
2. `sendTurn(page, '等一下')`：正文「版本一：你等了一會兒。」，時間第 1 天 09:30；這一段有「重生成」「重新判定」，沒有版本切換。
3. 點「重生成」，等「送出」按鈕回來：這一段變成「版本二：你等了一會兒，換個說法。」（畫面上不會同時有版本一和版本二）；時間仍是 09:30（判定不變）；版本切換顯示「2/2」，「›」disabled。
4. 點「‹」：正文「版本一：你等了一會兒。」、「1/2」、時間 09:30。
5. 點「重新判定」，等「送出」回來：正文「版本三：你等了很久。」、時間第 1 天 10:30（重新判定的意圖解析這次回了 90 分鐘）、「3/3」。
6. 點「‹」兩次：版本一、「1/3」、09:30；再點「›」：版本二、「2/3」、09:30。
7. 快速存檔 → 離開 → 讀「快速存檔」：正文是版本二、「2/3」；點「›」：版本三、「3/3」、10:30。
8. `sendTurn(page, '再等')`：第二段正文出現（劇本用完重複最後一個：「版本三：你等了很久。」），時間第 1 天 12:00；第一段沒有按鈕、沒有版本切換；按鈕移到第二段。
9. `page.reload()` → 首頁「繼續遊戲」：兩段正文都在，內容和步驟 8 一樣；第二段有「重生成」「重新判定」。
10. 點「檢視」：重生成之後的那一輪「意圖解析」頁籤是灰的（重生成不跑意圖解析），「敘事正文」可以看。（在步驟 3 之後做也可以。）

**真 AI**（標 `@ai`，給 lic-whitebox；不需要劇本，用骨架注入的真 AI）

11. 送一輪會花時間的輸入（例：「我在大廳等了半小時」）→ 記下時間 → 「重生成」：時間不變、正文不同 → 「重新判定」：可以有不同結果 → 切回第一版，時間回到第一版的值；存讀檔後版本仍在。正文的品質差異寫進白箱報告。

（步驟 2–7 的預期值已經用引擎跑過同樣的劇本核對過。）

## 待定（寫給總指揮，不擋這張工單）

- Q11：Swipe 要不要提供「重新判定」還沒定（00 章待定、01 章待確認）。引擎兩種都做了，這張工單預設顯示「重新判定」；使用者決定不要時只要拿掉按鈕。
- Q07：分支樹（看到所有分支、切到很久以前的分支）的介面還沒設計；這張只在最新一段顯示版本切換。
- 存檔會變大：每次重生成或重新判定都會多一條分支的事件。現在不清理，太大時存檔失敗的訊息照舊顯示。

## 完成時回報

改了哪些檔、build 結果、步驟 3、5、7 的截圖（桌機與手機寬度各一張）、遇到的設計書或引擎介面問題，以及提醒 `ui/tests/e2e/play.spec.ts` 要改按鈕名稱。
