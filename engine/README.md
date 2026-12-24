# 魔都迷途 — 引擎與 AI 管線

純 TypeScript 的遊戲引擎：不依賴 Vue，也不使用瀏覽器專屬 API。之後的 `ui/` 會包住它；現在可以用命令列試玩。

## 指令

```bash
npm install
```

```bash
npm test
```

```bash
npm run typecheck
```

```bash
npm run import-worldbook
```

```bash
npm run play -- --fake
```

```bash
npm run play
```

- `import-worldbook`：把 `../source/worldbook_v2_四季國際中心.json` 轉成 `src/worlds/lustincity/data/worldbook.json`，處理包括簡轉繁、地名替換，以及依附錄 B 設定分類與開關。
- `play -- --fake`：不呼叫 AI，只檢查流程。
- `play`：需要 `ANTHROPIC_API_KEY`，或先執行 `ant auth login`。可選的設定檔見 `scripts/play.ts` 開頭的說明；`*.local.json` 不會被提交。
- 試玩時的指令：`/changes` 本輪變化、`/undo <事件 id>`、`/pending`、`/yes <id>`、`/no <id>`、`/regen` 重生成正文、`/again` 再記一次、`/side` 側欄再試一次、`/rejudge` 重新判定、`/versions`、`/switch <版本 id>`。

## 結構

| 目錄 | 內容 | 設計書 |
|---|---|---|
| `src/core/` | 遊戲時間、指令、事件、判定摘要、回合紀要；遊戲狀態的資料形狀（含 `modules` 模組狀態、存檔種子）；亂數（`rng.ts`）；年齡驗證 | 01、02 §2.2.1、16 §1 |
| `src/kernel/` | 模組系統：`GameModule` 介面、`Kernel`（指令匯流排、驗證、玩家確認、事件定義（reducer、摘要、撤銷）、重播、tick、事件訂閱與後續指令、地點動作、場景模式、prompt 片段、萃取提示、狀態欄、查詢、本輪狀態變化、被拒絕的指令的還原點、kernel 要用的模組能力）；內建模組 `kernel`（確認請求、被拒絕的嘗試、撤銷、場景模式的進出與結束） | 01 §3、§4.4、§5、§6、§7；03 |
| `src/world/` | 世界包（`lic-world`）：世界概述、世界書條目、地點、角色、開局、曆法；消毒、疊加、匯出；曆法計算（`calendar.ts`）；世界書觸發；SillyTavern 匯入 | 04、06 §7、附錄 B、D14 |
| `src/prompts/` | 提示詞組（`lic-promptset`）：任務規則（可開關，locked 不可關）、文風、自訂區塊、正規表示式與標籤清理、巨集；prompt 組裝；Context 預算分配器 | 01 §10、14、16 |
| `src/ai/` | Provider 介面；Anthropic（官方 SDK，prompt 快取）、OpenAI 相容（fetch + SSE）、假服務；模型來源與任務路由 | 01 §11 |
| `src/pipeline/` | 一輪的流程：意圖解析 → 判定 → 檢索 → 敘事 → 萃取 → 記帳；`Session`；分支與快照（`timeline.ts`）；Swipe（重生成正文、重新判定、版本切換）；本輪狀態變化、撤銷、回答確認、玩家直接改資料（`changes.ts`）；地點動作的按鈕（`actions.ts`）；地圖與點地圖前往（`map.ts`）；照常過幾天（`routine.ts`） | 01 §4、§5 |
| `src/modules/core/` | 核心模組（任何世界觀都載入）：回合紀錄、時間、行事曆、空間、人物、事實 | 01、02、04、06 §7 |
| `src/testing/` | 測試用模組（`FIXTURE_MODULES`；`ALL_FIXTURE_MODULES` 另有事件訂閱與場景模式的範例）：用到每一個掛點的範例；engine 的測試與介面的 e2e 測試模式共用，正式遊戲不載入 | — |
| `src/modules/common/` | 題材模組（現代都市生活，同題材的世界可沿用）：身體、經濟、衣櫃、關係…（陸續實作） | 05–13 |
| `src/worlds/lustincity/` | 世界觀專屬：`index.ts` 的 `WorldDefinition`、`data/`（`base.json` 預設世界、`worldbook.json` 匯入的世界書、`clothing.json` 服裝庫）、`modules/`（四季國際中心、塞壬…） | 04、附錄 B |

分層與「換一套世界觀」的做法見 `../dev/architecture.md`；`tests/layers.test.ts` 會擋住違反分層的 import。

## 一輪的流程

```
玩家輸入
  → intent      AI：輸入 + 可用指令清單 → JSON 指令
  → resolve     引擎：kernel 的指令匯流排（各模組註冊的 move / wait…）→ 結構檢查 → 合理性檢查 → 重大決定 → 事件與事實
                → 每一步之後的事件訂閱與後續指令 → 場景模式的一輪 → 時間有前進就跑 tick
  → narration   AI：判定摘要 + 狀態 + 記憶 + 最近正文 → 正文（串流），套用清理規則
  → extraction  AI：照正文記錄，分三段——時空（地點、時刻）、角色（人物、新角色（年齡驗證）、NPC 筆記（重要度、取代哪一條舊事實））、事件與狀態（narrativeLine、事實、模組的指令、正文替主角做的重大決定）
                （同時）場景有側欄時：便宜的 AI 寫旁邊的人說的話，屬於這一版正文（ADR 0051）
  → bookkeeping 引擎：寫入事件，萃取指令走同一條匯流排（只做結構檢查），組裝 ≤ 120 字的回合紀要
  → memory      AI（只在到期的那一輪）：把累積的回合紀要壓縮成章節摘要（約 15 輪一次）、把筆記超過 12 條的人物整理得更精簡（summarization；並行送出，失敗只有警告，下一輪再試）
```

任何一步拋出錯誤時，狀態都會還原到這一輪開始之前；只有萃取失敗例外，這時保留正文，紀要只放引擎事實。

每一步都寫成事件（`turn_started` → `intent_parsed` → 判定的事件 → `turn_resolved` → `narration_written` → `extraction_parsed` → 萃取的事件 → `record_written` →（到期時）`chapter_summarized`、`npc_facts_merged`），LLM 的輸出以事件 payload 保存，重播不呼叫 LLM（01 §5.3）。

- **萃取不做合理性審查**（01 §3.3、§4.2）：正文寫出來就是結果。萃取照正文記錄地點（`arrive`，沒有的地點照正文新建）與時間（`advance_time`，不設上限、不倒退）；判定類的行動（擲骰）不記錄。萃取三段可以合成一個請求（預設）或拆開並行送（`AiConfig.extractionSplit`）。
- **主角的重大決定**（01 §3.6）：玩家自己的話（意圖解析）與介面按鈕直接執行；玩家的話有歧義時意圖解析標 `ask`，存成 `state.pending` 的請求，只活一輪。介面用 `runTurn(s, 輸入, { commands: [answerCommand(id, 'confirm')] })` 回答，玩家也可以直接打字回答。正文替主角做的重大決定不記錄，標在本輪變化。
- **地點動作**（ADR 0013）：`availableActions(s)` 是畫面上的按鈕（灰掉的附理由）；`runAction(s, id)` 送那個 L1 指令跑一整輪，不經意圖解析。
- **地圖與安靜的一輪**（ADR 0038）：`mapView(s)` 是地圖的節點（層級、標籤、各模組的註記、路程，灰掉的附理由）；`runTravel(s, 地點 id)` 送移動跑一整輪，預設是安靜的一輪（`TurnOptions.quiet`：不呼叫正文與萃取，正文是判定摘要的系統紀錄，`NarrativeEntry.quiet`），`describe: true` 寫一般的正文。
- **照常過幾天**（architecture §39）：`runRoutine(s, { days, first?, onDay })` 一天一輪安靜的回合，該上班、上課、睡覺都照算；有事就停下來，回傳理由、沒去成的事與這幾天的變化。不同類的事撞在一起時讓玩家選哪一類優先（`first`；開始前用 `routineClashes(s, days)` 查會不會撞）。模組用貢獻點 `routine` 說主角照常會做什麼。
- **場景模式**（ADR 0014）：`sceneOf(s)` 是進行中的模式（一般正文時 `null`）；判定摘要帶 `sceneMode`；模式中常駐「結束〈模式〉」按鈕。
- **本輪狀態變化**（01 §4.4）：`TurnResult.changes` / `turnChanges(s)`；`undoChange(s, eventId)` 撤銷最新一輪由 AI 提出的變化。
- **玩家直接改資料**（ADR 0046）：`runInstant(s, { type, params })` 改已知事實、人物、筆記，移除與恢復人物；立刻生效、不花一輪，重生成與倒回都不退回。改過什麼由 `pipeline/corrections.ts` 寫進提示詞。
- **Swipe**（01 §5）：`regenerateTurn(s)` 判定不變、只重寫正文；`rejudgeTurn(s)` 重跑整輪；`turnVersions(s)`、`switchVersion(s, versionId)` 切換版本。`reextractTurn(s)` 再記一次：正文不變，只重跑萃取；`reextractState(s)` 是能不能用與最新一輪有沒有記到（ADR 0060）。`rerunSide(s)`：場景的側欄沒寫出來時再試一次（ADR 0051）。`rewindTurn(s)` 回到最新一輪開始前（分出新分支、不重跑；原本那一輪留在 `branch.parentId`，`switchBranch` 切回去），`canRewind(s)` 是不能倒回的理由（ADR 0040）。分支樹在 `session.timeline`，存檔用 `saveGame(s)`（state + timeline），讀檔交給 `createSession`。
- **亂數**（01 §3.5）：模組在判定裡用 `ctx.rng`，值由「存檔種子（`state.seed`）+ 事件序號」決定，結果寫進事件 payload；重播不擲骰，重生成正文不重擲，重新判定重擲。
- **在場人物**（ADR 0020）：`presentNpcIds(s)`——場景參與者、上一筆紀要在這裡標在場的人，加上世界包角色在常駐地點（同一個時段以萃取最後一次記錄她的紀要為準，下一個時段回到常駐地點）。判定摘要、正文的「在場人物」與介面的狀態欄共用。
- **AI 輸出的限制寫在提示詞**（ADR 0019）：意圖解析與萃取只做結構檢查（格式、對象存在、年齡、數字溢位、資料的一致），不設故事上的條數或範圍上限。
- **曆法與行事曆**（06 §7）：世界包的 `calendar` 決定日期與星期（`formatWorldTime`：「第 12 天（週五）21:40」）；核心模組 `core.calendar` 記下約定（`add_calendar_entry`）、到時提醒、狀態欄「行事曆」一組。
- 決策紀錄：`../dev/adr/0002`（確認）、`0003`（變化與撤銷）、`0004`（分支與 Swipe）、`0005`（亂數）、`0006`（曆法與行事曆）、`0007`（萃取不做合理性審查）、`0008`（確認簡化）、`0019`（限制寫在提示詞）、`0020`（常駐地點與時段）、`0022`（記憶檢索）、`0023`（章節摘要與知識片段）。

## 自訂

### 提示詞組

`loadPromptSet(json)` 會把玩家的設定疊在預設值上。

- 每個任務（intent / narration / extraction / summarization）都有前言、規則清單和輸出格式；舊的提示詞組沒有的任務補上預設。
- 規則可以開關、改寫或新增。標記為 `locked` 的規則（判定不可改變、只輸出正文、成年角色……）一律還原為預設內容。
- 文風條目可以同時開多條，並指定套用到哪些任務。
- 自訂區塊可放在三個位置：`system_end`、`user_start`、`user_end`。
- `vars` 定義巨集，以 `{{名稱}}` 帶入。內建巨集有 `{{player}} {{user}} {{city}} {{world}} {{language}} {{perspective}}`。

### 世界包

`loadWorld([...])` 依序疊加世界包。

- `base` 包提供世界概述、開局與 meta；`addon` 包只增加或覆蓋條目、地點與角色。
- 世界書條目分為四類：directive、setting、knowledge、rule。每條可以設為常駐或關鍵字觸發，也可以指定送到哪些任務。關鍵字觸發的條目切成知識片段（依 `#` 標題與長度），被觸發時只送相關的幾段；`audience: 'narrator'` 的條目只給正文、標明主角不知道（ADR 0023）。
- 角色必須有年齡，未滿 18 歲的角色在讀入時就被略過。角色的 `locationId` 是常駐地點（ADR 0020）。
- `base` 包可以寫 `dayParts`（一天裡的時段：`[{ id, name, start: "HH:MM" }]`）；省略時用 04 章 §5 的五個時段（`DEFAULT_DAY_PARTS`）。

### 模型

`AiConfig` 由兩部分組成：模型來源清單，以及每個任務的路由（來源、模型、輸出上限、effort）。舊設定沒有 summarization 的路由時沿用 extraction 的（`ROUTE_FALLBACK`）。

- 預設模型是 `claude-opus-5-5`。intent、extraction、summarization 用 low effort，narration 用 medium effort。
- 匯出設定時會去掉金鑰。

### prompt 預覽

`intentPrompt` / `narrationPrompt` / `extractionPrompt` 只組裝 prompt，不呼叫 AI。`runTurn` 的結果也附有這一輪實際送出的 prompt。

## 尚未實作

進度與里程碑見 `../dev/plan.md` 與 `../dev/status.md`。
