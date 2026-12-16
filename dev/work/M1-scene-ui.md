# M1-scene-ui

- 交給：lic-ui
- 目標：配合 M1-scene（場景模式）改介面：
  - 進行中的場景模式在正文欄上方有一條標示（模式名稱、參與者），玩家一眼看得出「現在在約會裡」。
  - 「結束〈模式〉」按鈕由按鈕列提供（引擎的 `end_scene` 動作，`M1-actions-ui` 已經會畫），不另外做。
  - 在模式中寫的那幾輪，正文旁邊標出模式名稱。
  - 狀態欄的「場景」群組由引擎的 status 群組提供（現有的 StatusPanel 照樣畫），確認看得到即可。
- 設計書出處：01 章 §7（場景模式）；17 章 §5.1（停止鍵常駐）；02 章 §2.2.1（回合紀要的「場景」）；`dev/adr/0014-場景模式.md`；`dev/architecture.md` §11
- 層：介面
- 前置：`dev/work/M1-actions-ui.md`（按鈕列、`fixtures: 'all'`）
- 可以改的路徑：
  - `ui/src/stores/game.ts`
  - `ui/src/views/GameView.vue`
  - `ui/src/components/game/SceneBanner.vue`（新）
  - `ui/src/components/game/StoryEntry.vue`
  - `ui/tests/e2e/scene-mode.spec.ts`（新；注意既有的 `scene.spec.ts` 是別的東西，不要改它）
- 不可以做的事：
  - 不在介面判斷能不能進入或結束模式、模式中能做什麼（引擎把關：按鈕清單已經過濾，打字的指令由引擎拒絕）。
  - 不做「進入模式」的按鈕或選單（進入是模組登記的動作或玩家打字，例：測試模組的「約會」按鈕）。
  - 不寫死任何模式的名稱或 id（用引擎給的 `label`）。
  - 不改 `engine/`、不 commit。

## 引擎介面有什麼變了

| 東西 | 在哪裡 | 說明 |
|---|---|---|
| `sceneOf(session): SceneView \| null` | `@engine/pipeline/session` | 進行中的模式：`{ mode, label, turn, since, participants: { id, name }[] }`（`name` 已經是分辨同名的名稱）；一般正文時是 `null` |
| `sceneLabel(session, mode?)` | `@engine/pipeline/session` | 模式給人看的名稱；`narrative` 或省略且不在模式中時是「一般正文」 |
| `GameState.scene?` | `session.state.scene` | 狀態裡的模式（舊存檔沒有）。介面一律用 `sceneOf` 讀 |
| `TurnRecord.sceneMode`、`NarrativeBrief.sceneMode` | 紀要、判定摘要 | 這一輪判定完之後的模式 id（一般正文是 `narrative`） |
| 按鈕 `end_scene` | `availableActions` | 模式中常駐「結束〈模式〉」（`flag`，排在最後） |
| 狀態欄群組 `scene` | `kernel.status` | 「場景」：模式（說明：從第幾輪開始、已經多久）、參與（名字）；一般正文時沒有這個群組 |
| 變化面板 | `ChangeLine` | 「開始：約會」「結束：約會（玩家停止）」「結束：約會（時間到了）」；模式中玩家打字要做不允許的事：「沒有發生：休息：約會中不能這樣做」（`rejected`） |
| 測試模組 | `sceneFixture`（`ALL_FIXTURE_MODULES`） | 按鈕「約會」（對象是最近見過的人）→ 約會模式；模式中的按鈕只剩「牽手」「結束約會」；每一輪 10 分鐘、擲一次氣氛（變化面板「約會第 N 回合：氣氛 X」），第 3 回合後自動結束「時間到了」 |

## 要做的事

1. **store**（`stores/game.ts`）：`scene`：`computed`，依賴 `game.view`，值是 `sceneOf(session)`（`session` 不在時 `null`）。`sceneLabelOf(mode: string): string` → `sceneLabel(session, mode)`。
2. **場景標示**（新元件 `components/game/SceneBanner.vue`，放在 `GameView.vue` 正文欄 `.column` 的最上方、工具列下面）：
   - 只有 `game.scene` 不是 `null` 時顯示；容器 `data-testid="scene-banner"`。
   - 內容：`GameIcon name="play"` +「〈label〉中」；有參與者時接「・和〈名字、名字〉」（頓號連接）。`title` 是「從第 N 輪開始」。
   - 不放結束按鈕（按鈕列已經有）。
   - 樣式：一條細的強調色帶（沿用 `style.css` 的強調色變數），不要擋住正文；手機版一樣顯示。
3. **正文的模式標記**（`StoryEntry.vue`）：這一輪的紀要 `record.sceneMode` 存在而且不是 `'narrative'` 時，在正文的 footer（現有的 `footer.meta`）加一個小標籤 `data-testid="entry-scene"`，文字是 `game.sceneLabelOf(record.sceneMode)`。
4. 按鈕列與狀態欄不用改（引擎已經給「結束〈模式〉」按鈕與「場景」群組）。確認狀態欄的「場景」群組在模式中看得到、結束後消失。

## 驗收測試

- `cd ui && npm run build` 通過。
- `npm run e2e:ui` 全部通過；新增 `scene-mode.spec.ts`，其他 spec 不應該受影響。
- 下面的 UI 驗收步驟全部做得到（Playwright 截圖附在回報）。

## UI 驗收步驟（Playwright，e2e 劇本模式，全部的測試模組）

一律 `useScript(page, replies, undefined, { fixtures: 'all' })`。`NONE = '{"commands":[]}'`、`BODY = '兩個人沿著河邊走，風有點涼。'.repeat(3)`。`actionButton(page, label)` 見 `M1-actions-ui`。變化面板的行用 `getByTestId('change-line')` + `filter({ hasText })`。開局的室友是周以寧。

### scene-mode.spec.ts

**A. 按「約會」進入；模式中的按鈕、標示、狀態欄**

劇本：`intent: [NONE]`、`narration: [BODY]`、`extraction: ['{}']`。

1. `startGame(page)`；沒有 `scene-banner`；按鈕有「約會」。
2. 點「約會」，等這一輪結束。
3. `scene-banner` 看得到「約會中」與「周以寧」。
4. 按鈕列依序只有「牽手」「結束約會」。
5. 變化面板有「開始：約會」，沒有「撤銷」鈕。
6. 狀態欄（`statusPanel(page)`）含「場景」「約會」「周以寧」。
7. 最新一段正文有 `entry-scene`，文字「約會」。
8. `inspectBrief(page)` 的 `sceneMode` 是 `'test_date'`。
9. 截圖 `scene-mode-date-<project>`。

**B. 模式中打字要做不允許的事：被拒絕**

劇本：`intent: [NONE, '{"commands":[{"type":"rest","params":{}}]}']`，其餘同 A。

1. `startGame`；點「約會」；`sendTurn(page, '去睡一下')`。
2. 變化面板有「沒有發生：休息：約會中不能這樣做」；還有一行「約會第 1 回合：氣氛」開頭的。
3. `scene-banner` 仍然在。

**C. 按「結束約會」**

劇本：同 A。

1. `startGame`；點「約會」；點「結束約會」，等這一輪結束。
2. 沒有 `scene-banner`；按鈕依序是「休息」「上班」「約會」。
3. 變化面板有「結束：約會（玩家停止）」。最新一段正文上方的玩家行動是「結束約會」；它的 `entry-scene` 不存在（判定完已經回到一般正文）。
4. 狀態欄沒有「場景」群組（不含「參與」）。

**D. 第 3 回合後自動結束；存讀檔後模式還在**

劇本：同 A。

1. `startGame`；點「約會」；`sendTurn(page, '繼續聊')`。
2. `saveAndReload(page)`；`scene-banner` 仍然看得到「約會中」；按鈕仍是「牽手」「結束約會」。
3. 再 `sendTurn` 兩次。第二次之後：變化面板有「結束：約會（時間到了）」；沒有 `scene-banner`；按鈕回到「休息」「上班」「約會」。
4. 前面幾段在模式中的正文仍然有 `entry-scene`「約會」（紀要記的是當時的模式）。
5. 截圖 `scene-mode-ended-<project>`。
