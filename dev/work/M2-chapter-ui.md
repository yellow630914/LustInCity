# M2-chapter-ui

- 交給：lic-ui
- 目標：接上引擎新的 AI 任務「章節摘要」（`summarization`）與「整理記憶」階段：設定、提示詞、世界書畫面認得新任務；回合紀要的對話框看得到章節摘要；檢視看得到章節摘要的 prompt；e2e 劇本可以回應新任務。
- 設計書出處：02 章 §2.3、§6；01 章 §9；`dev/adr/0010-記憶的儲存與向量檢索.md` 決定 5
- 層：介面
- 前置：`dev/work/M2-chapter.md`（**那張單會讓 ui 的 build 失敗**，這張修好，兩張一起提交）
- 可以改的路徑：
  - `ui/src/stores/settings.ts`、`ui/src/services/ai/engineBridge.ts`、`ui/src/services/ai/e2e.ts`
  - `ui/src/views/WorldView.vue`、`ui/src/views/PromptsView.vue`、`ui/src/views/GameView.vue`
  - `ui/src/components/dialogs/RecordsDialog.vue`、`ui/src/components/dialogs/InspectDialog.vue`、`ui/src/components/dialogs/SettingsDialog.vue`（只在需要時）
  - `ui/tests/e2e/fixtures.ts`（`Script` 加 `summarization`；`settingsFor` 的 `routes` 加 `summarization`）、`ui/tests/e2e/chapter.spec.ts`（新檔，寫下面的 UI 驗收步驟）
- 可以用的介面（engine，以 `@engine/*` 引用）：
  - `engine/src/prompts/types.ts`：`TASK_IDS` 多了 `'summarization'`。
  - `engine/src/ai/router.ts`：`defaultAiConfig().routes.summarization`。
  - `engine/src/pipeline/turn.ts`：`TurnStage` 多了 `'memory'`（一輪的最後整理記憶）；`TurnResult.memoryPrompts?: ComposedPrompt[]`（這一輪有送出章節摘要或人物筆記整理時才有，依送出順序）。
  - `engine/src/core/types.ts`：`ChapterSummary { id, fromTurn, toTurn, fromTime, toTime, text, keyFacts: string[], characters: string[] }`。
  - 章節存在 `state.modules['core.memory'].chapters`（依時間舊到新；`MEMORY_ID` 從 `@engine/modules/core/memory` 匯入）。
  - 摘要失敗時引擎在 `TurnResult.warnings` 放「章節摘要失敗：…（下一輪再試）」，介面照現有方式顯示警告即可。
- 不可以做的事：
  - 不改 `engine/`、不 commit。
  - 不在介面判斷「何時該壓縮」（引擎決定）。
  - 回合紀要的對話框以紀要為主，章節是另一個頁籤，不搶版面。

## 要做的事

1. **AI 路由（`settings.ts`）**
   - `AiFeature` 加 `'summarization'`；`AI_FEATURES` 在 `extraction` 後面加 `{ id: 'summarization', name: '章節摘要', desc: '每隔一段時間把回合紀要壓縮成章節摘要，並整理人物筆記（JSON），可以用便宜的模型', prose: false }`。
   - 舊設定沒有 `summarization` 的路由：載入時預設等於 `extraction` 的來源（不是 0）。`defaultRoutes()` 照舊；在讀設定的地方（現在第 73 行附近）補：`if (saved.routes?.summarization === undefined) routes.summarization = routes.extraction`。
   - `engineBridge.ts`：`settings.sourceFor(task)` 的型別對得上即可（`TaskId` 與 `AiFeature` 都有 `summarization`）。
2. **任務名稱**：`WorldView.vue` 的 `TASK_NAMES` 加 `summarization: '摘要'`；`PromptsView.vue` 的加 `summarization: '章節摘要'`。
3. **階段文字**：`GameView.vue` 的 `STAGE_TEXT` 加 `memory: '整理記憶中…'`。
4. **e2e 劇本（`services/ai/e2e.ts`）**：`E2eScript.replies` 的鍵加 `'summarization'`；`seq('summarization', '{"text":"（這一章的摘要）","keyFacts":[]}')` 一起傳給 `createFakeProvider`。`fixtures.ts` 的 `Script` 加 `summarization?: string[]`；`settingsFor` 的 `routes` 預設值加 `summarization: 0`（真 AI 時用 `ai.routes.extraction` 有的話同一個來源；`CPP_API_KEY` 那一段的 `routes` 加 `summarization: cheap`）。
5. **回合紀要對話框（`RecordsDialog.vue`）**：上方加兩個頁籤「回合紀要」「章節」（預設回合紀要）。
   - 「章節」：`chapters = computed(() => ((st.value?.modules[MEMORY_ID] as { chapters?: ChapterSummary[] } | undefined)?.chapters ?? []).slice().reverse())`。
   - 每一章一張卡（`data-testid="chapter"`）：標題「第 a–b 輪」+ 淡色的 `formatWorldTime(fromTime)–formatWorldTime(toTime)`；摘要全文；`keyFacts` 是小字清單；`characters` 用人物名稱做 chip（點了開人物對話框，和紀要的 chip 一樣）。點標題跳到第 a 輪的正文（沿用 `jump`）。
   - 沒有章節時：「還沒有章節摘要（每 15 輪或每過一個遊戲週整理一次）。」
   - 搜尋框也搜章節的 `text` 與 `keyFacts`。
6. **檢視（`InspectDialog.vue`）**：`TASKS` 多一個「章節摘要」頁籤，`last.memoryPrompts?.length` 有值才能按；有多個時（章節 + 人物筆記整理）上方用小按鈕「1」「2」…切換。顯示方式和其他任務一樣（system / user / 複製）。
7. **完成後**：`npm run build` 通過；`npm run e2e:ui` 原有的測試全部通過。

## 驗收測試

- `cd ui && npm run build` 通過。
- 下面的 UI 驗收步驟寫成 `ui/tests/e2e/chapter.spec.ts`，`npm run e2e:ui` 全部通過（截圖附在回報）。

## UI 驗收步驟（Playwright，e2e 測試模式）

開局用 `startGame(page)`、送出用 `sendTurn(page, 文字)`、劇本用 `useScript(page, 劇本)`（在 `startGame` 之前）、存讀檔用 `saveAndReload(page)`（都在 `ui/tests/e2e/fixtures.ts`）。劇本：

```typescript
const script = {
  intent: ['{"commands":[]}'],
  narration: ['（正文）'],
  extraction: ['{"narrativeLine":"主角在合租房裡和周以寧聊天","characters":[{"id":"roommate_zhou","name":"周以寧"}],"facts":[]}'],
  summarization: ['{"text":"這半個月主角都待在合租房，和室友周以寧漸漸熟了起來。","keyFacts":["周以寧在濱江金融區當行政助理"]}'],
}
```

1. 設定畫面的 AI 路由表有「章節摘要」一列，預設和「記憶萃取」同一個來源。
2. 提示詞畫面有「章節摘要」頁籤，看得到預設的規則（S1、S2 鎖定）。
3. 世界書畫面編輯一條條目時，「送給」多一個「摘要」選項。
4. `useScript(page, script)` → `startGame(page)` → `sendTurn` 15 次（「聊天 1」…「聊天 15」）。第 15 輪送出後，等待中的階段文字出現過「整理記憶中…」（可以不驗，因為很快；改驗下一步）。
5. 工具列打開回合紀要 →「章節」頁籤：有一張章節卡，標題「第 1–15 輪」，內容包含「周以寧漸漸熟了起來」，重要事實包含「行政助理」，有「#周以寧」chip。截圖。
6. 工具列「檢視」→「章節摘要」頁籤可以按，user 包含「要壓縮的回合紀要」與「第 15 輪」。
7. `saveAndReload(page)` → 回合紀要的「章節」頁籤仍有那一章。
8. 用預設的舊設定（`localStorage` 的 `lustincity.settings` 沒有 `summarization` 路由，`extraction` 指向來源 2）開設定畫面：「章節摘要」顯示來源 2（用 `page.addInitScript` 在載入前寫入舊格式的設定）。
9. 手機寬度：章節卡不溢出對話框。截圖。

## 完成時回報

改了哪些檔、build 與 e2e 結果、步驟 5、9 的截圖、引擎介面和工單不一致的地方。

## 引擎完成後的補充（M2-chapter 做完時，2026-12-16）

引擎介面和上面寫的一致；以下是實作時多出來或要注意的地方。

**ui 的型別錯誤（`npx vue-tsc --noEmit -p tsconfig.app.json`，M2-chapter 做完時）**：

| 檔案 | 錯誤 | 對應的步驟 |
|---|---|---|
| `src/services/ai/engineBridge.ts(22)` | `settings.sourceFor(task)`：`'summarization'` 不能指定給 `AiFeature` | 第 1 點 |
| `src/views/PromptsView.vue(16)` | `TASK_NAMES` 少了 `summarization` | 第 2 點 |
| `src/views/WorldView.vue(33)` | `TASK_NAMES` 少了 `summarization` | 第 2 點 |

`GameView.vue` 的 `STAGE_TEXT` 是 `Record<string, string>`，不會報錯，但沒有 `memory` 時等待中的文字是空的（第 3 點照做）。

**篇幅與條數寫在提示詞（ADR 0019、0021、0023）**：摘要要求 300–500 字、重要事實最多 8 條、每條 40 字內，都只寫在摘要的提示詞；引擎照收，只把失控的輸出截到安全網（摘要 3000 字、每條事實 200 字），**條數不限**。章節卡要能放比 500 字長的摘要與 8 條以上的事實：文字自動換行、卡片不設固定高度（對話框本身捲動），手機寬度不溢出（第 9 步照驗）。

**可以直接用的引擎函式**（`@engine/modules/core/memory`，也從 `@engine/modules/core` 匯出）：

- `chaptersOf(state)`：這個分支的章節（舊到新；沒有時是空陣列），取代第 5 點手寫的轉型。
- `chapterText(world, chapter)`：章節給 AI 看的寫法（〈第 a–b 輪的摘要（日子）〉＋摘要＋事實）。介面照第 5 點自己排版，不必用它。
- `CHAPTER_TURNS`（15）、`CHAPTER_SPAN`（7 天）：空狀態的說明文字若要寫數字，從這裡取。

**警告**：除了「章節摘要失敗：…（下一輪再試）」，`keyFacts` 格式不對時摘要照記，另有「章節摘要的重要事實不是清單，沒有記錄」「章節摘要的重要事實有 n 筆格式不對，沒有記錄」。照現有方式顯示即可。

**檢視（第 6 點）**：`TurnResult.memoryPrompts` 這一批只有章節摘要一個；有上一章時 user 依序是「上一章的摘要」「要壓縮的回合紀要」「要寫的」。人物筆記整理（M2-entity）之後才會出現第二個。

**AI 路由**：介面自己替 `TASK_IDS` 的每個任務建路由（`createUiRouter`），所以第 1 點的設定一定要有 `summarization`。引擎另外有 `ROUTE_FALLBACK`（`@engine/ai/router`：設定裡沒有 `summarization` 時沿用 `extraction` 的路由），只是命令列與直接傳舊設定的退路，介面不要依賴它。

**e2e**：劇本沒有 `summarization` 時，第 15 輪會有「章節摘要失敗：輸出不是 JSON（下一輪再試）」的警告；第 4 點把預設的 `seq('summarization', …)` 加上之後就不會。既有的 e2e 有跑到 15 輪以上、又檢查「沒有警告」的，要確認一次。

**檢索紀錄（M2-recall-ui 的畫面）**：章節在檢索紀錄裡是 `kind: 'chapter'`，理由「最近的章節」（釘選，另有「一律帶入」）或「較早的章節」；被章節涵蓋的紀要狀態是 `covered`。檢索紀錄的種類名稱若有對照表，加上「章節」。

## 同一批的其他引擎變動（M2-knowledge、探針 P-10 f、g、i；ADR 0023）

不會讓 ui build 失敗，介面不改也能用；做這張單時順手確認：

- **檢索紀錄的世界知識**：id 從整條的 `lore:<條目 id>` 換成片段 `kn:<條目 id>#<第幾段>`（一個條目最多 3 段），`kind` 仍是 `knowledge`；理由從「被關鍵字觸發」改成「被關鍵字觸發：命中的關鍵字」。只給敘事的片段（世界書條目 `audience: 'narrator'`）送進 prompt 時開頭多一行「（敘事背景：主角目前不知道這件事，正文不要讓主角或旁白說破）」；檢索紀錄的預覽取片段本身的文字，看不到這一行。
- **世界書條目的新欄位 `audience?: 'narrator' | 'all'`**（`@engine/world/types` 的 `LoreEntry`）：世界編輯器目前不顯示，匯入匯出會保留。要讓玩家編輯時，另開工單（建議一個「只給敘事（主角不知道）」的勾選）。
- **提示詞組的規則多了選填的 `segments`**（`RuleEntry`，只有預設的萃取規則有）：萃取拆成三個請求時規則依段挑。提示詞編輯器不必顯示；存回去時帶不帶都可以（讀取時以預設為準）。
- **事實的寫法**：等待的事實從「過了 720 分鐘」改成「過了 12 小時」（和萃取推進時間一致）。e2e 有比對這句的要改。
