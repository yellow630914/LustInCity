# M2-chapter

- 交給：lic-architect（核心框架）
- 目標：每 15 輪（或跨一個遊戲週）把回合紀要壓縮成一段章節摘要，寫成事件；最近 3 章一律帶進記憶，更早的照分數；被章節涵蓋的普通紀要不再重複載入。為此新增 AI 任務 `summarization` 與一輪最後的「整理記憶」階段。
- 設計書出處：02 章 §2（章節摘要）、§2.2.2 原則六、§2.3、§6；01 章 §5.3（LLM 的輸出存在事件）、§9（LlmTask 的 summarization）、§10.3；`dev/adr/0004-分支快照與Swipe.md`、`dev/adr/0010-記憶的儲存與向量檢索.md`
- 層：核心框架（核心模組 `core.memory`、pipeline、prompts、ai）
- 前置：`M2-retrieval`（記憶段、記憶掛點、`covers` / `coveredBy`）
- 可以改的路徑：
  - `engine/src/modules/core/memory.ts`（新檔：核心模組 `core.memory`）、`engine/src/modules/core/index.ts`（登錄）、`engine/src/modules/core/turn.ts`（紀要的 `coveredBy` 加章節）
  - `engine/src/pipeline/session.ts`（`createSession` 也替 `timeline.root.state` 補上模組狀態，見下面）
  - `engine/src/pipeline/maintain.ts`（新檔：整理記憶的階段）、`engine/src/pipeline/turn.ts`（`TurnStage` 加 `memory`、`TurnResult.memoryPrompts`）、`engine/src/pipeline/context.ts`（`BuildOptions.withState`）
  - `engine/src/prompts/types.ts`（`TASK_IDS` 加 `summarization`）、`engine/src/prompts/defaults.ts`（摘要任務的提示詞）
  - `engine/src/ai/router.ts`（`defaultAiConfig` 的路由）
  - `engine/src/core/types.ts`（`ChapterSummary`）
  - `engine/src/index.ts`、`engine/tests/`、`dev/architecture.md`、`dev/invariants.md`、`dev/test-harness.md`
- 可以用的介面：`M2-retrieval` 的 `MemoryHook`、`MemoryItem`；`engine/src/pipeline/context.ts` 的 `buildPrompt`；`engine/src/ai/json.ts` 的 `parseJsonLoose`；`engine/src/kernel` 的 `formatDay`、`formatWorldTime`
- 不可以做的事：
  - 摘要失敗不能讓那一輪失敗或還原（正文與萃取照樣保留）。
  - 重播不能呼叫 AI：摘要的文字只存在事件 payload。
  - 不改 ui。**這張單會讓 ui 的 build 失敗**（`TaskId` 多了 `summarization`、`TurnStage` 多了 `memory`，ui 有 `Record<TaskId, …>` 與 `Record<TurnStage, …>`）：做完回報，總指揮接著派 `dev/work/M2-chapter-ui.md`，兩張一起提交。
- 驗收測試：`engine/tests/M2-chapter.test.ts`（原 `tests/pending/`，完成後移進主套件）全部通過；`npm test`、`npm run typecheck` 不變紅。
- 完成時回報：改了哪些檔、測試結果、預設摘要提示詞的全文、ui build 的錯誤清單（給 M2-chapter-ui）。
- 修訂（2026-12-16，ADR 0019、0021、0023）：摘要的篇幅與重要事實的條數、長度（300–500 字、最多 8 條、每條 40 字內）是對 AI 輸出的要求，寫在提示詞（「要寫的」一段）；程式只留寬鬆的安全網（摘要 3000 字、每條事實 200 字），不限條數。原本的 `CHAPTER_TEXT_MAX = 600`、`KEY_FACTS_MAX = 8`、「每條截到 40 字」作廢。送給 AI 看的篇幅另加 `CHAPTER_MAX_RECORDS`（一章最多壓縮 45 筆紀要）。

## 要做的事

### 1. 新的 AI 任務 `summarization`（01 §9）

- `prompts/types.ts`：`TASK_IDS = ['intent', 'narration', 'extraction', 'summarization']`。
- `defaults.ts` 加任務（舊的使用者提示詞組沒有這個任務：`loadPromptSet` 照現有邏輯用預設補上，不用另外處理；寫一個測試確認）：
  - `preamble`：「你是文字遊戲的記錄員，負責把一段時間的回合紀要整理成章節摘要，或把一個人物的筆記整理得更精簡。只根據提供的內容。」
  - 規則（`S1`、`S2` 鎖定）：
    - `S1` 只根據提供的內容：不加入紀要與筆記裡沒有的事。
    - `S2` 保留可以追查的細節：人名、地點、金額、約定與承諾、關係的變化、第一次發生的事。
    - `S3` 寫法：第三人稱、過去式、按時間順序，不評論、不預告。
  - `outputSpec`：「只輸出一個 JSON 物件，不要其他文字。欄位照「要寫的」的說明。」
- `ai/router.ts` 的 `defaultAiConfig().routes.summarization = route(4000, 'low')`。
- 世界書條目的「送給哪些任務」本來就以 `TASK_IDS` 列出：多一個選項是正常的。

### 2. 核心模組 `core.memory`（`modules/core/memory.ts`）

```typescript
// core/types.ts
export interface ChapterSummary {
  /** ch + 這個分支上的第幾章（1 起） */
  id: string
  fromTurn: number
  toTurn: number
  /** 這一章第一筆與最後一筆紀要的時間 */
  fromTime: GameTime
  toTime: GameTime
  /** 摘要（300–500 字的要求寫在提示詞；程式只截到安全網 CHAPTER_TEXT_MAX） */
  text: string
  /** 本章確立的重要事實（最多 8 條、每條 40 字內的要求寫在提示詞；不限條數，每條只截到安全網 KEY_FACT_TEXT_MAX） */
  keyFacts: string[]
  /** 這一章出現過的人物 id（紀要的人物標籤，引擎算的，不是 AI 寫的） */
  characters: string[]
}

// modules/core/memory.ts
export const MEMORY_ID = 'core.memory'
export const CHAPTER_TURNS = 15
export const CHAPTER_MIN_TURNS = 3
export const CHAPTER_SPAN = 7 * MINUTES_PER_DAY
export const PINNED_CHAPTERS = 3
/** 一章最多壓縮幾筆紀要（送給 AI 看的篇幅；累積太多時較早的先壓縮，其餘下一輪） */
export const CHAPTER_MAX_RECORDS = 3 * CHAPTER_TURNS
/** 安全網（ADR 0021 的寫法：預期長度的數倍）：摘要文字、每條重要事實 */
export const CHAPTER_TEXT_MAX = 3000
export const KEY_FACT_TEXT_MAX = 200
export interface MemoryState { chapters: ChapterSummary[] }
export interface ChapterDue { id: string; fromTurn: number; toTurn: number; records: TurnRecord[]; previous?: ChapterSummary }
/** 到期了沒：到期時回傳要壓縮的紀要（依輪次）、新一章的 id、上一章，否則 null */
export function chapterDue(state: GameState): ChapterDue | null
/** 章節給 AI 看的寫法（記憶段與下一章的「上一章的摘要」共用） */
export function chapterText(world: World, ch: ChapterSummary): string
```

- 狀態：`state.modules['core.memory'] = { chapters: [] }`（`initState`；舊存檔由 `ensureState` 補上）。
- **舊存檔的根狀態**：`createSession` 現在只對 `state` 呼叫 `kernel.ensureState`；讀進來的 `timeline.root.state` 沒有新模組的 slice 時，從根重播（`kernel.replay`，`tests/helpers.ts` 的 `eachBranchReplays` 就是這樣做）會少一塊。`createSession` 也對 `timeline.root.state` 呼叫一次 `ensureState`（`stateAt` 本來就會補，這裡是讓根本身完整）。
- 事件 `chapter_summarized { chapter: ChapterSummary }`：reducer 複製後 push（INV-12）。**沒有摘要**（不是「本輪狀態變化」，不能撤銷）。
- 查詢：`core.memory.chapters`（全部）、`core.memory.chapterOf(turn)`（涵蓋這一輪的章節，沒有就 undefined）。
- **到期規則**（`chapterDue`）：
  - 待壓縮的紀要 = `state.records` 裡輪次大於最後一章 `toTurn` 的（沒有章節時是全部）；n = 筆數。
  - 起點時間 = 最後一章的 `toTime`；沒有章節時是待壓縮的第一筆紀要的時間。
  - 到期：`n ≥ CHAPTER_TURNS`，或（`n ≥ CHAPTER_MIN_TURNS` 而且最後一筆紀要的時間 − 起點時間 ≥ `CHAPTER_SPAN`）。
  - 範圍是全部待壓縮的紀要（之前失敗累積的也一起），最多 `CHAPTER_MAX_RECORDS` 筆（較早的先壓縮，其餘留到下一輪）。
- **記憶掛點** `chapters`（`tasks` 省略，也就是只給 narration）：
  - 最近 `PINNED_CHAPTERS` 章：`pinned: true`。
  - 每一章：`{ id: 'ch:<id>', kind: 'chapter', text, importance: 3, time: toTime, entities: characters, covers: ['chapter:<id>'], reasons: pinned ? ['最近的章節'] : ['較早的章節'] }`。（打分對釘選的段只加通用的「一律帶入」，為什麼釘選由這個掛點寫；ADR 0022）
  - 文字：`〈第 a–b 輪的摘要（第 x 天–第 y 天）〉` + 摘要 + 換行 + 每條 keyFact 一行 `- …`。日子用 `formatDay(calendar, time)`。
- **紀要的去重**（改 `core.turn` 的記憶掛點 `records`；M2-retrieval 做好的寫法是 `collect: (ctx) => ctx.state.records.map(recordMemory)`，`recordMemory(r)` 是純函式，在它產生的段上再加）：紀要的重要度低於 4（沒有寫時當 2）、而且 `ctx.query('core.memory.chapterOf', turn)` 有章節時，`coveredBy` 多一個 `'chapter:<章節 id>'`。重要度 4 以上的紀要照樣可以載入（02 §2.2.2 原則六）。

### 3. 整理記憶的階段（`pipeline/maintain.ts`）

```typescript
export interface MaintainResult { warnings: string[]; prompts: ComposedPrompt[] }
/** 一輪的最後（記帳之後）：到期就請 AI 壓縮章節。失敗只回警告，不丟例外 */
export async function maintainMemory(s: Session, signal?: AbortSignal): Promise<MaintainResult>
/** 章節摘要的 prompt（給檢視與測試） */
export function chapterPrompt(s: Session, due: NonNullable<ReturnType<typeof chapterDue>>): ComposedPrompt
```

- `turn.ts` 的 `finishTurn`：`record_written` 之後，有東西到期時 `cb.onStage?.('memory')`，呼叫 `maintainMemory`；警告併進 `TurnResult.warnings`；`TurnResult.memoryPrompts?: ComposedPrompt[]`（有送出才有）。重生成正文、重新判定都經過 `finishTurn`，所以一樣會整理。
- `TurnStage` 加 `'memory'`。
- `chapterPrompt`：用 `buildPrompt`，`task: 'summarization'`、`withMemory: false`、`withRecent: false`、`withState: false`（新選項：不放狀態區；摘要只看紀要），input 依序：
  - `{ id: 'prev', title: '上一章的摘要', text }`（有上一章才有）
  - `{ id: 'records', title: '要壓縮的回合紀要', text }`：每筆一行 `第 N 輪〔時間｜地點｜人物〕narrativeLine；事實一；事實二`（時間用 `formatWorldTime`，地點用 `locationName`）
  - `{ id: 'spec', title: '要寫的', text: CHAPTER_SPEC }`：`'"text": "300–500 字的章節摘要", "keyFacts": ["這段時間確立、之後要記得的事實（最多 8 條，每條 40 字內）"]'`。有上一章時再加一行 `CHAPTER_PREV_NOTE`：「「上一章的摘要」是前情，用來接續；這一章只寫「要壓縮的回合紀要」裡的事。」篇幅與條數的要求只寫在這裡（提示詞），程式不擋。
  - 紀要一行的人物：在場的寫名字，被提到、遠端聯絡的加「（提到）」「（遠端聯絡）」；一句話摘要與事實都沒有時寫「（沒有記下的事）」。
- 解析（`parseChapter`，只做結構檢查）：`parseJsonLoose`；`text` 是非空字串才算成功（只截到安全網 `CHAPTER_TEXT_MAX`）；`keyFacts` 取文字（數字也收）、去掉空的與重複的、每條只截到安全網 `KEY_FACT_TEXT_MAX`，**不限條數**；`keyFacts` 不是清單或有格式不對的項目時摘要照記、附警告。不是 JSON 或沒有 text → 警告「章節摘要失敗：…（下一輪再試）」。
- 成功時以 `withCause({ source: 'system' })` 發 `chapter_summarized`：`id = 'ch' + (章數 + 1)`，`fromTurn` / `toTurn` / `fromTime` / `toTime` 取待壓縮的第一筆與最後一筆紀要，`characters` = 這些紀要人物標籤的 id（去重，依出現順序）。
- AI 丟出例外（含 `signal` 中止）：一律接住變成警告，不往外丟（`runTurn` 才不會把整輪還原）。
- 分支：重生成正文在 `turn_resolved` 之後分出，舊分支的 `chapter_summarized` 不在新分支上，新分支到期時自然重新壓縮（02 §6）；切回原版本看得到原本的章節。

### 4. 文件

- `dev/architecture.md`「記憶與檢索」：章節摘要、整理記憶的階段、`summarization` 任務。§6 的表加 `maintainMemory`、`TurnStage` 的 `memory`。
- `dev/invariants.md`：ADR 0010 的 M2-INV-1（章節部分，接續編號）；M2-INV-3 已在 M2-retrieval 寫成 **INV-35**（最近正文的部分），這張單把「被已載入的章節涵蓋、重要度低於 4 的紀要不載入」加進 INV-35。
- `dev/test-harness.md`：假的 AI 回 `summarization` 的寫法（以 `req.user` 是否含「要壓縮的回合紀要」或「要整理的人物筆記」分辨，後者是 `M2-entity`）。

## 驗收測試

`engine/tests/M2-chapter.test.ts`（完成後由 `tests/pending/` 移進主套件）：

- 第 15 輪壓縮成一章（第 1–15 輪），AI 的輸出存在 `chapter_summarized`；第 14 輪還沒有；只有到期的那一輪有 `memory` 階段。
- 跨一個遊戲週（至少 3 輪）也會壓縮。
- 摘要與重要事實比提示詞要求的長、多時照記；篇幅與條數的要求在「要寫的」；只有失控的超長輸出截到安全網；`keyFacts` 格式不對時摘要照記、有警告；一章最多 `CHAPTER_MAX_RECORDS` 筆。
- 舊的 AI 設定沒有 `summarization` 的路由時沿用萃取的（`ROUTE_FALLBACK`）。
- 最近 3 章釘在記憶最前面（新的在前）。
- 被章節涵蓋、重要度低於 4 的紀要不載入；4 以上的照樣載入。
- AI 失敗：那一輪照樣完成、有警告、沒有章節；下一輪再試成功，範圍包含失敗那一輪。
- 重生成正文：新分支重新壓縮；切回原版看得到原本的章節；每個分支都能重播，重播不呼叫 AI。
- 存讀檔；舊存檔補上空的 `core.memory`。
- 提示詞組與 AI 路由有 `summarization`；舊的使用者提示詞組補上預設。

## 完成時回報

改了哪些檔、測試結果、ui build 的錯誤清單（給 `M2-chapter-ui`）。
