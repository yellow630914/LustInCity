# M2-retrieval

- 交給：lic-architect（核心框架）
- 目標：記憶檢索的骨架。系統每一輪自動挑記憶給 AI：撈候選 → 打分 → 依預算整段裝填；意圖解析順便提出「回想線索」當查詢的一部分；每一輪記下送了哪些記憶、分數與入選理由。沒有向量。
- 設計書出處：02 章 §1、§2.2.1（重要度）、§2.2.2 原則六（裝填去重）、§3.1–§3.3；01 章 §4（意圖解析）、§10（裝填）；`dev/adr/0010-記憶的儲存與向量檢索.md`
- 層：核心框架（kernel、pipeline、prompts、modules/core）
- 前置：**M1-entities**（ADR 0009：人物別名、名字正規化、萃取回報 id）。這張單用到「名字或別名出現在一段文字裡 → 是哪個人物」：用 M1-entities 提供的名字正規化與實體查找（以 ADR 0009 與當時的 `kernel/entities.ts`、`world/names.ts` 為準），不要自己再寫一套比對。
- 可以改的路徑：
  - `engine/src/pipeline/memory.ts`（新檔：查詢、收集、打分、轉成裝填單位、檢索紀錄）
  - `engine/src/pipeline/context.ts`（`memoryUnits` 換成 `recallMemory`；最近正文的裝填單位加 `covers`；`BuildOptions` 加 `focus`）
  - `engine/src/pipeline/intent.ts`（解析 `recall`）、`engine/src/pipeline/turn.ts`（`NarrativeBrief.recall`、`intent_parsed` 的 payload）
  - `engine/src/pipeline/extract.ts`（事件與狀態一段加 `importance`）、`engine/src/pipeline/bookkeep.ts`（紀要的重要度）
  - `engine/src/prompts/packer.ts`（`PackUnit` 的 `covers` / `coveredBy` / `kind` / `score`；`PackResult.covered`）、`engine/src/prompts/compose.ts`（`ComposedPrompt.recall`）、`engine/src/prompts/defaults.ts`（意圖解析的規則 I6 與輸出格式、萃取的 importance）
  - `engine/src/kernel/types.ts`、`kernel/kernel.ts`、`kernel/index.ts`（記憶掛點、`EventDef.importance`）
  - `engine/src/core/types.ts`（`TurnRecord.importance`、`NarrativeBrief.recall`）
  - `engine/src/modules/core/turn.ts`、`facts.ts`、`people.ts`、`calendar.ts`（核心模組的記憶掛點）
  - `engine/src/testing/fixtures.ts`（`energyFixture` 示範記憶掛點與 `EventDef.importance`）
  - `engine/src/index.ts`、`engine/tests/`、`dev/architecture.md`、`dev/invariants.md`、`dev/test-harness.md`
- 可以用的介面：`engine/src/kernel/types.ts`（`GameModule`、`ModuleContext`、`EventDef`）、`engine/src/prompts/packer.ts`（`packContext`）、`engine/src/world/lore.ts`（`selectLore`）、`engine/src/pipeline/context.ts`（`presentNpcIds`、`scanTextFor`）
- 不可以做的事：
  - 不做向量、嵌入、工具呼叫（ADR 0010）。打分的「相關度」只經過一個可以替換的函式，預設是關鍵詞。
  - 檢索不用亂數、不用系統時間；不改狀態（檢索是讀取）。
  - 不改 ui（介面的檢視是 `M2-recall-ui`）。
- 驗收測試：`engine/tests/pending/M2-retrieval.test.ts` 全部通過；原有的 `npm test`、`npm run typecheck` 不變紅。（已完成，搬到 `engine/tests/M2-retrieval.test.ts`）
- 完成時回報：改了哪些檔、測試結果、和設計書不一致的地方、權重實測的感想。

> **2026-12-16 實作時的修改（ADR 0022）**——下面的內容以這幾點為準：
> 1. 回想線索的條數與長度寫在意圖解析的提示詞（規則 I6「最多 5 個，每個是 20 字以內的短詞」），程式不限個數，每個只夾到安全網 `RECALL_TEXT_MAX`（100 字）；模組補充線索的「最多 12 個」拿掉（ADR 0019、0021）。
> 2. `RecallQuery.names?`（id → 名稱）：入選理由寫名稱，`memoryQuery` 會填。
> 3. 釘選的理由是通用的「一律帶入」；為什麼釘選由掛點寫在 `reasons`（章節寫「最近的章節」，見 `M2-chapter`）。
> 4. 掛點的 `tasks` 只管 `query` 與 `collect`；`filter` 不分任務（`Kernel.memoryHooks()` 不給任務時回傳全部）。
> 5. `collectMemory` 的 `filtered` 多帶被過濾的段（`FilteredMemory.item`）；檢索紀錄裡被過濾的分數記 0。
> 6. 意圖解析只帶最近 `INTENT_RECENT`（2）輪正文（探針 P-9）；P-10 d（進入場景模式的事實重複）一起處理。
> 7. `PROMPTSET_VERSION` 3：讀舊的提示詞組時，輸出格式還是舊預設的換成有 recall 的新預設。

## 名詞

- **記憶段**（`MemoryItem`）：裝填的最小單位（01 §10.3），大小在寫入時就控制好，不截斷。
- **候選**：這一輪可能有用的記憶段，由模組的記憶掛點提供（核心模組也一樣）。
- **查詢**（`RecallQuery`）：這一輪「要想起什麼」：玩家輸入、判定結果、目前地點、在場與被提到的人物、意圖解析的回想線索、模組補充的線索（行程、合約）。

## 要做的事

### 1. 型別與掛點（`kernel/types.ts`，從 `kernel/index.ts` 匯出）

```typescript
/**
 * 記憶的一段（01 章 §10.3、02 章 §3）：裝填的最小單位，大小在寫入時就控制好，裝填時不截斷。
 * id 穩定、文字寫入後不變（之後要加向量時，用文字雜湊當快取的鍵；ADR 0010）。
 */
export interface MemoryItem {
  /** 例：rec:rec12、fact:3、ent:npc_x、ch:ch1、kn:st17#2；模組自訂的用「模組 id:…」 */
  id: string
  /** record / fact / entity / chapter / knowledge，或模組自訂（給檢視與檢索紀錄用） */
  kind: string
  text: string
  /** 1–5（02 章 §2.2.1）；省略時 2 */
  importance?: number
  /** 發生的遊戲時間（算新近度）；沒有時間的（世界知識）新近度取 0.5 */
  time?: GameTime
  /** 相關的實體 id（人物；之後的組織、物品……） */
  entities?: string[]
  /** 發生的地點 id */
  location?: string
  /** 一律排在最前面（例：最近 3 章的章節摘要） */
  pinned?: boolean
  /** 相關度的下限（例：被關鍵字觸發的世界書） */
  minRelevance?: number
  /** 載入後蓋掉的鍵（例：章節摘要蓋掉 'chapter:ch1'；最近正文蓋掉 'turn:12'） */
  covers?: string[]
  /** 任一個鍵已經被蓋掉時不載入（02 章 §2.2.2 原則六） */
  coveredBy?: string[]
  /** 給檢索紀錄的入選理由（模組可以先寫，例：「進行中的合約」）；打分會再加上自己的理由 */
  reasons?: string[]
}

/** 這一輪要想起什麼（02 章 §3.1） */
export interface RecallQuery {
  task: TaskId
  /** 掃描文字：玩家輸入、最近幾段正文、目前地點、判定結果 */
  text: string
  /** 回想線索：意圖解析的 recall、模組補充的線索（行程、合約）。短詞，比 text 更聚焦 */
  focus: string[]
  turn: number
  time: GameTime
  /** 目前地點 id */
  location: string
  /** 在場人物 id（presentNpcIds） */
  present: string[]
  /** 名字或別名出現在 text 或 focus 裡、但不在場的人物 id */
  mentioned: string[]
}

/** 模組的記憶掛點（02 章 §3）。換世界觀也用得上：任何世界都有「要讓 AI 想起的事」與「誰知道什麼」 */
export interface MemoryHook {
  id: string
  /** 送給哪些任務；省略時只有 narration（意圖解析的 prompt 現在不帶記憶） */
  tasks?: TaskId[]
  /** 補充查詢（例：行事曆把快到的行程標題加進 focus；之後的合約模組加對方的名字） */
  query?(ctx: ModuleContext, q: RecallQuery): { focus?: string[] } | null
  /** 提供候選；打分與裝填由核心統一做 */
  collect?(ctx: ModuleContext, q: RecallQuery): MemoryItem[]
  /**
   * 載入前過濾或改寫（例：12 章的知情過濾、13 章的知識解鎖）：回傳 null 不載入，回傳新物件改寫。
   * 所有模組的過濾依載入順序套在每一個候選上（包括別的模組與世界知識的）。M2 只留掛點，知情過濾等 M7。
   */
  filter?(ctx: ModuleContext, item: MemoryItem, q: RecallQuery): MemoryItem | null
}
```

- `GameModule.memory?: MemoryHook[]`。
- `EventDef.importance?: 1 | 2 | 3 | 4 | 5`：這種事件進回合紀要時，紀要重要度的下限（02 §2.2.1「涉及合約、改造、首次經歷、身分曝光的記憶至少為 4」由各模組在自己的事件上寫）。
- `Kernel`：`memoryHooks(task)`（依載入順序回傳 `{ moduleId, hook }`）、`eventImportance(type)`。掛點在「不能擲骰」的範圍裡呼叫（和 prompt 片段一樣）。

### 2. 打分（`pipeline/memory.ts`，純函式）

```typescript
export const RECALL_WEIGHTS = { relevance: 0.35, importance: 0.25, recency: 0.2, entity: 0.2 }
export const RECENCY_HALF_LIFE = 7 * MINUTES_PER_DAY
export const ENTITY_SCORES = { present: 1, mentioned: 0.6, location: 0.4 }
export const DEFAULT_IMPORTANCE = 2

export interface ScoreParts { relevance: number; importance: number; recency: number; entity: number }
export interface RankedMemory { item: MemoryItem; score: number; parts: ScoreParts; reasons: string[] }
export interface RankOptions {
  weights?: Partial<ScoreParts>
  /** 換掉相關度（之後加向量的掛點；ADR 0010）。回傳 undefined 時用關鍵詞 */
  relevance?: (item: MemoryItem, q: RecallQuery) => number | undefined
}
export function tokenize(text: string): Set<string>
export function rankMemory(items: MemoryItem[], q: RecallQuery, opts?: RankOptions): RankedMemory[]
```

- `tokenize`：沿用 `context.ts` 現在的寫法（中日韓字二字一組、英數 2 字以上的詞、轉小寫），先用 M1-entities 的正規化（全形、簡繁）處理文字。
- **關鍵詞相關度**（IDF 加權，候選集合內算）：
  - `df(g)` = 候選裡含有詞 g 的段數，`idf(g) = ln(1 + N / df(g))`，N = 候選數。
  - `relText(item)` = Σ_{g ∈ 段 ∩ text} idf ÷ Σ_{g ∈ 段} idf（這一段有多少是在講現在的場景）。
  - `relFocus(item)` = Σ_{g ∈ 段 ∩ focus} idf ÷ Σ_{g ∈ focus} idf（回想線索有多少在這一段找得到；focus 的詞不在任何候選時 idf 用 ln(1 + N)）。
  - `relevance = max(item.minRelevance ?? 0, opts.relevance?.(item, q) ?? max(relText, relFocus))`；段或 focus 沒有詞時那一項是 0。
- **重要度**：`(clamp(importance ?? 2, 1, 5) − 1) / 4`。
- **新近度**：沒有 `time` → 0.5；否則 `0.5 ^ (max(0, q.time − time) / RECENCY_HALF_LIFE)`。
- **人物與地點**：段的 `entities` 有在場的 → 1；有被提到的 → 0.6；`location` 等於目前地點 → 0.4；取最大值，都沒有 → 0。
- **分數** = Σ 權重 × 各項（`weights` 可以覆寫個別權重）。
- **順序**：`pinned` 的排最前面（彼此依 `time` 新到舊）；其餘依分數高到低；同分依 `time` 新到舊（沒有時間的排後面），再依 id 字典序。同樣的輸入一定得到同樣的順序。
- **入選理由**（`reasons`，給人看的短句，檢視畫面照樣顯示）：段自己的 `reasons`，加上：`一律帶入`（pinned；實作改成通用的一句，ADR 0022）、`在場：〈名字〉`、`提到：〈名字〉`、`同一個地點`、`回想線索：〈命中的線索〉`（focus 裡被這一段命中的詞，逗號分開）、`關鍵詞`（relText ≥ 0.15）、`重要度 n`（n ≥ 4）。人物名字用 `locationName` / 人物名稱查，不寫 id。

### 3. 查詢、收集、檢索（`pipeline/memory.ts`）

```typescript
export function memoryQuery(s: Session, task: TaskId, input: { text: string; focus?: string[] }): RecallQuery
export function collectMemory(s: Session, q: RecallQuery): { items: MemoryItem[]; filtered: { id: string; hook: string }[] }
export function recallMemory(s: Session, task: TaskId, input: { text: string; focus?: string[] }, opts?: RankOptions): { query: RecallQuery; ranked: RankedMemory[]; filtered: { id: string; hook: string }[] }
export function memoryUnit(r: RankedMemory): PackUnit
```

- `memoryQuery`：`present` = `presentNpcIds(s)`；`focus` = 傳進來的 focus，加上每個模組 `query` 掛點補充的（去重、保持順序；~~最多 12 個~~ 不限，ADR 0022）；`mentioned` = 名字或別名出現在 `text` 或 `focus` 裡、不在場的人物（`state.npcs` 與世界包的角色都算；主角不算）。順序：先用傳進來的 focus 算一次 `mentioned`，把 q 交給各模組的 `query`，補完 focus 之後**再算一次** `mentioned`（行程標題裡的名字也算被提到）。
- `collectMemory`：依序跑 `memoryHooks(task)` 的 `collect` → 加上世界知識（這張單先把 `selectLore(...).triggered` 的整條條目做成 `{ id: 'lore:<id>', kind: 'knowledge', text: '〈名稱〉內容', importance: 3, minRelevance: 0.5, reasons: ['被關鍵字觸發'] }`；`M2-knowledge` 會換成片段）→ 依序套用所有 `filter`（回 null 的記在 `filtered`，`hook` 寫「模組 id.掛點 id」）→ 同一個 id 只留第一個、去掉空文字。
- `memoryUnit`：`{ id, category: 'memory', text, kind, score, covers, coveredBy }`。
- `buildPrompt`（`context.ts`）：`memory = withMemory === false ? [] : recallMemory(s, task, { text: o.scanText + 判定摘要的 facts, focus: o.focus ?? o.brief?.recall }).ranked.map(memoryUnit)`；`recentUnits` 每一段加 `covers: ['turn:<輪次>']`。刪掉 `memoryUnits`（或只留成呼叫 `recallMemory` 的薄包裝）。

### 4. 核心模組的記憶掛點

| 模組 | 掛點 | 候選 |
|---|---|---|
| `core.turn` | `records` | 每一筆紀要：`{ id: 'rec:<record.id>', kind: 'record', text: record.text, importance: record.importance ?? 2, time: record.time, entities: 人物標籤的 id, location: record.location, coveredBy: ['turn:<turn>'], covers: record.facts 裡**有出現在 record.text 的**每一條的 'fact:<事實文字>' }` |
| `core.facts` | `facts` | `state.facts` 裡**不在狀態區**的舊事實（狀態區只放最後 `STATE_FACTS` = 20 條；常數從 `context.ts` 搬到 `modules/core/facts.ts` 匯出，`context.ts` 改用它）：`{ id: 'fact:<索引>', kind: 'fact', text, importance: 3, time: 最後一個 fact_added（payload.text 相同）事件的 at, coveredBy: ['fact:<事實文字>'] }` |
| `core.people` | `people` | 被提到（`q.mentioned`）、不在場的人物的檔案：`{ id: 'ent:<id>', kind: 'entity', text: 人物檔案（和狀態區「在場人物」同一個寫法；M2-entity 會改成描述 + 重要度最高的事實）, importance: 3, time: 最後出現的時間（沒有就省略）, entities: [id] }`。在場的人物不提供（已經在狀態區，保護類） |
| `core.calendar` | `schedule`（只有 `query`） | 開始時間在 24 小時內或進行中的行程，標題加進 `focus`（「進行中的行程」相關的記憶因此會被想起） |

- 世界包的角色還沒登場（不在 `state.npcs`）也可以被提到：檔案用世界包的描述。
- 之後的模組（合約、組織、秘密）用同樣的掛點加候選、補查詢、過濾；寫在 `dev/architecture.md` §4 的模組寫法裡。

### 5. 裝填的去重（`prompts/packer.ts`）

- `PackUnit` 加 `covers?: string[]`、`coveredBy?: string[]`、`kind?: string`、`score?: number`（後兩個只給檢視用）。
- `fill` 時維護一個「已被蓋掉的鍵」集合：一段載入後，把它的 `covers` 加進集合；一段的 `coveredBy` 任一個在集合裡 → 跳過、不佔預算，id 記進 `PackResult.covered`。原本以 id 與文字去重的規則照舊。
- 順序不變：recent 先裝（所以最近正文涵蓋的輪次，紀要不會再載入）→ memory → recent 回流。
- 已知的小例外：recent 回流（第三次 fill）載入的較早正文，它的紀要可能已經在 memory 裡。接受，寫在 `dev/architecture.md`。

### 6. 回合紀要的重要度

- `TurnRecord.importance?: number`（1–5）。
- 萃取「事件與狀態」一段（`eventsSegment`）的說明加一行：`"importance": 1–5`：這一輪對主角的重要度（1 日常瑣事、2 普通、3 值得記住、4 重大轉折：約定、衝突、第一次、5 改變人生）。解析：整數、夾在 1–5；不是數字就省略。
- 記帳：`record.importance = max(萃取的 importance ?? 2, 這一輪擁有的事件裡 kernel.eventImportance(type) 的最大值)`。
- `energyFixture` 的 `contract_signed` 加 `importance: 4`（範例）；再加一個記憶掛點範例（例：精力低於 30 時提供一段「主角最近精力透支」的記憶，`reasons: ['身體狀態']`）。

### 7. 意圖解析的回想線索（使用者決定 2026-12-16）

不靠工具呼叫，也達到接近「AI 主動查詢」的效果：意圖解析本來就要讀玩家的話，順便列出這一輪需要回想的人、事、約定。

- 預設提示詞組（`defaults.ts`）意圖解析：
  - 規則 `I6`（不鎖定，玩家可以關）：名稱「回想線索」，內容（實作，例子改成世界觀中立的詞）：「玩家這一輪提到、或要接續的過去的人、事、約定、物品，列在 recall，遊戲會依它們想起相關的舊事：最多 5 個，每個是 20 字以內的短詞（例：「房東」「欠的錢」「上週的飯局」）；沒有就省略 recall。」條數與長度的要求只寫在這裡（ADR 0022）。
  - `outputSpec` 改成：`{"commands":[...],"summary":"一句話描述玩家這輪想做什麼","recall":["需要回想的人、事、約定（可省略）"]}`。
- `parseIntent`：`IntentResult.recall: string[]`——只取字串（其他型別丟掉）、去頭尾空白、空字串與重複的丟掉、每個夾到安全網 `RECALL_TEXT_MAX`（100 字）、**不限個數**（ADR 0022；原本寫「截到 20 字、取前 5 個」）；不是陣列或沒有時是空陣列。**舊的使用者提示詞組**（自訂了輸出格式、沒有這條規則）不會輸出 recall：一律退化成只用玩家輸入與掃描文字，不出警告。
- `intent_parsed` 的 payload 加 `recall`；`NarrativeBrief.recall?: string[]`（有才寫；**不**寫進 `renderBrief` 的文字，判定摘要不顯示它）。
- 正文的檢索：`focus` = `brief.recall`。重生成正文沿用 `turn_resolved` 的判定摘要，所以回想線索也一樣（不重跑意圖解析）。
- 意圖解析的 prompt 不帶記憶（現況，`intentPrompt` 是 `withMemory: false`，這張單不改）：回想線索是它從玩家的話、最近正文與狀態提出的。之後要讓意圖解析也帶記憶，只要把 `withMemory` 打開、掛點的 `tasks` 加 `intent`。

### 8. 檢索紀錄（給介面的「檢視」；使用者決定 2026-12-16）

`ComposedPrompt.recall?: RecallTrace`（`buildPrompt` 有載入記憶時才有）：

```typescript
export interface RecallTrace {
  query: { focus: string[]; present: string[]; mentioned: string[]; location: string }   // 人物與地點寫名稱，不寫 id
  items: {
    id: string
    kind: string
    /** 段的前 40 字 */
    preview: string
    score: number
    parts: ScoreParts
    pinned: boolean
    reasons: string[]
    /** included：載入；covered：已經被最近正文或章節摘要涵蓋；budget：預算用完沒載入；filtered：被模組過濾 */
    status: 'included' | 'covered' | 'budget' | 'filtered'
    /** filtered 時是哪個掛點 */
    by?: string
  }[]
}
```

- 依排序列出全部候選（filtered 的排最後）。`included` 的就是 `pack.memory` 的那些 id。
- 不寫進事件與存檔（和 `TurnResult.prompts` 一樣只活在這一輪的結果裡）。介面的檢視讀 `TurnResult.prompts.narration.recall`（`M2-recall-ui`）。

### 9. 之後的擴充（這張單不做，只要不擋住）

- 向量：`rankMemory` 的 `relevance` 選項（ADR 0010）。
- 工具呼叫（02 §3.4 的 `recall(query)`、`lookup_entity(name)`）：選用、預設關，只給支援工具呼叫的服務用，核心流程不依賴它。到時用 `recallMemory(s, 'narration', { text: '', focus: [query] })` 回答 `recall`，用人物檔案回答 `lookup_entity`。所以 `recallMemory` 要能在一輪之外單獨呼叫（只讀狀態）。
- 知情過濾（02 §3.3）：M7 的秘密模組寫 `filter`。

### 10. 文件

- `dev/architecture.md`：加一節「記憶與檢索（M2）」：記憶段、掛點、打分、去重、檢索紀錄、回想線索；§4 模組寫法加「會一直累積、要讓 AI 想起的東西用 `memory` 掛點，不用 `PromptFragment`」。
- `dev/invariants.md`：加入 ADR 0010 的 M2-INV-2、M2-INV-3（接續編號；測試裡的 M2-INV-n 一起改成正式編號）。
- `dev/test-harness.md`：檢索的測試寫法（`rankMemory` 直接測、`prompts.narration.recall` 看入選理由）。

## 驗收測試

`engine/tests/pending/M2-retrieval.test.ts`：

- `rankMemory`：在場 > 被提到 > 同地點；重要度；新近度（半衰期、沒有時間取 0.5）；IDF（少見的詞比常見的詞重要）；回想線索；釘選；`minRelevance`；權重與 `relevance` 可以換；確定性。
- 在一局裡：被提到的人物的舊紀要排在前面；最近正文涵蓋的輪次，紀要不載入；狀態區以外的舊事實想得起來；不在場人物的檔案是記憶段、在場的不重複。
- 紀要的重要度：萃取給的、沒給時 2、事件的下限。
- 模組的記憶掛點：`collect`、`filter`、`query`、`tasks`（`tasks` 用 `recallMemory(s, 'intent', …)` 直接驗，因為意圖解析的 prompt 不帶記憶）。
- 回想線索：意圖解析的 recall 進判定摘要與查詢、命中的舊紀要入選、理由寫出命中的線索；舊格式退化；重生成沿用。
- 檢索紀錄：每個候選都有狀態，入選的和 `pack.memory` 一致，理由是中文句子。
- 確定性、重播一致、沒有額外的 AI 呼叫。

## 完成時回報

改了哪些檔、測試結果（含 `npm test`、`npm run typecheck`）、和設計書不一致的地方。這張單改了 `NarrativeBrief`、`ComposedPrompt`、`PackUnit`、`TurnRecord`：ui 的 build 應該不受影響（都是選填欄位），有紅燈要寫出來。
