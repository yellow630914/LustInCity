# M2-knowledge

- 交給：lic-architect（核心框架）
- 目標：世界書的知識類條目在載入世界時切成知識片段；條目被關鍵字觸發時，只把和這一輪相關的片段送進記憶，不再整條塞進 prompt；只給敘事的知識標明主角不知道。換一套世界觀照樣能用。
- 設計書出處：02 章 §2（世界知識）、§2.5、§3.2；附錄 B §1（知識類條目）、§4 第 2 點（知識類改為按需檢索）；13 章 §3.5–3.6（知識解鎖，之後由模組用過濾掛點做）；`dev/adr/0010-記憶的儲存與向量檢索.md`
- 層：核心框架（world、pipeline）
- 前置：`M2-retrieval`（記憶段、`collectMemory`、過濾掛點）
- 可以改的路徑：
  - `engine/src/world/knowledge.ts`（新檔：切片段）
  - `engine/src/world/types.ts`（`LoreEntry.audience`）、`engine/src/world/pack.ts`（消毒與匯出保留 `audience`）
  - `engine/src/pipeline/memory.ts`（世界知識的候選改成片段）
  - `engine/src/kernel/types.ts`（`MemoryItem.audience`）、`engine/src/kernel/index.ts`（匯出型別）
  - `engine/src/index.ts`、`engine/tests/`、`dev/architecture.md`
- 可以用的介面：`engine/src/world/lore.ts`（`selectLore`）、`M2-retrieval` 的 `collectMemory` / `rankMemory` / `MemoryItem`
- 不可以做的事：
  - 不寫任何世界觀的名詞或條目 id 進程式（切法只看格式：標題、段落、長度）。
  - 不改世界包資料（`audience` 的資料是 `M2-knowledge-data`）。
  - 不做向量、不做「沒被觸發但語意相關」的補充（ADR 0010）。
  - 常駐條目（`constant`）照舊整條放 system，不切。
- 驗收測試：`engine/tests/M2-knowledge.test.ts`（完成後從 `pending/` 移進主套件）全部通過；`npm test`、`npm run typecheck` 不變紅。
- 完成時回報：改了哪些檔、測試結果、魔都迷途世界書每一條切成幾段（最長、最短）。
- 實作備註（2026-12-16，ADR 0023）：
  - 切法的順序是「先把超過上限的小節切開，再往後合併」（第 3、4 點對調）：短小節可以和大小節的第一段合併（例：概述併進下一節的前半）。大小節切成長短接近的幾段（不是塞滿 800 再切），避免最後剩一小段；接續段併進前一段所在的組時，補上的標題行拿掉。
  - 最後一組太短時不往前併（照「合併只往後」）：例 st17 的「三、注意事項」只有兩行 `#` 開頭的註解，自成一段（正文 0 字、約 40 字）。
  - 另外匯出 `entryChunks(world, entryId)`（一條條目的片段）；快取以 `World` 物件為鍵，`world.lore` 陣列換了就重算。
  - `pipeline/memory.ts`：世界知識的候選寫成 `knowledgeItems(s, q)`（匯出，測試與之後的工具呼叫可以單獨看）；關鍵詞相關度抽成純函式 `keywordScores(texts, q)`，`rankMemory` 與片段挑選共用。`world/lore.ts` 匯出 `loreHits(entry, scanText)` 寫理由「被關鍵字觸發：命中的關鍵字」。
  - `M2-retrieval` 的測試原本比對整條的 `lore:<id>` 與理由「被關鍵字觸發」，改成 `kn:<id>#0` 與「被關鍵字觸發：碼頭」。

## 要做的事

### 1. 知識片段（`world/knowledge.ts`）

```typescript
export interface KnowledgeChunk {
  /** kn:<條目 id>#<第幾段，0 起> */
  id: string
  entryId: string
  /** 條目名稱 */
  title: string
  /** 片段文字（已經加上〈條目名稱〉與小節標題） */
  text: string
  /** 條目的觸發關鍵字 */
  keys: string[]
  /** narrator：只給敘事模型當背景，主角不知道（02 章 §2.5） */
  audience: 'narrator' | 'all'
  /** 條目送給哪些任務（LoreEntry.tasks，省略時 narration）；narrator 的只有 narration */
  tasks: TaskId[]
}

export const CHUNK_MAX = 800   // 一段正文（不含〈名稱〉與小節標題）的字數上限
export const CHUNK_MIN = 200   // 小於這個字數的小節和下一節合併

export function chunkLore(entry: LoreEntry): KnowledgeChunk[]
/** 世界裡會被觸發的條目（enabled、不是 constant）的所有片段；同一個 World 物件只算一次（WeakMap 快取） */
export function knowledgeChunks(world: World): KnowledgeChunk[]
```

切法（字數一律用 `[...text].length`，只看格式，任何世界觀與語言都適用）：

1. 內容依行切開。**標題行**：去掉開頭空白後以 `#` 開頭的行（Markdown 標題、YAML 註解標題都算）。
2. 小節 = 一個標題行加上到下一個標題行之前的行；第一個標題之前的行自成一節。
3. 相鄰的小節合併，直到合併後超過 `CHUNK_MIN`（合併只往後，不跨過會讓結果超過 `CHUNK_MAX` 的節）。
4. 超過 `CHUNK_MAX` 的小節依行切成好幾段，每段不超過 `CHUNK_MAX`；單一行就超過的，那一行硬切。切出來的第二段以後，開頭補上這一節的標題行（讓 AI 知道它屬於哪一節）。
5. 每段的文字：`〈條目名稱〉\n` + 內容（去頭尾空行）。
6. 內容的每一個非空行，依原本的順序出現在剛好一段裡（不遺失、不重複；補上的標題行不算重複）。
7. 條目沒有內容 → 沒有片段。category 是 `directive` 的不切（整條一段）。

### 2. `LoreEntry.audience`

- `world/types.ts`：`audience?: 'narrator' | 'all'`（省略 = all）。說明：narrator＝敘事模型可以知道、用來寫伏筆，但主角不知道（02 章 §2.5「知識與主角認知分開」）。
- `pack.ts` 的消毒：只接受這兩個值，其他值丟掉並回報問題（`where` 是 `lore[i]`，`message` 寫出欄位名 `audience`）；匯出時保留。

### 3. 檢索（`pipeline/memory.ts` 的 `collectMemory`）

把 `M2-retrieval` 暫時的「整條 `lore:<id>`」換成片段：

1. 依 `selectLore(world, task, q.text).triggered` 找出這一輪被觸發的條目（掃描文字照舊：玩家輸入 + 最近幾段正文 + 地點；另外把 `q.focus` 也併進去掃）。
2. 每個被觸發的條目，取它的片段（`tasks` 含這個任務的；`audience: 'narrator'` 的只在 `narration`）。
3. 一個條目最多 `KNOWLEDGE_PER_ENTRY = 3` 段：第 0 段（通常是條目的概述）一定在；其餘依「片段和查詢的關鍵詞相關度」（`M2-retrieval` 的 relText 與 relFocus 取大的，只在這個條目的片段之間算 IDF）取前 2 段，相關度 0 的不取。
4. 做成記憶段：`{ id: chunk.id, kind: 'knowledge', text: chunk.text, importance: 3, minRelevance: 0.5, audience: chunk.audience, reasons: ['被關鍵字觸發：〈命中的關鍵字〉'] }`（沒有 time、entities）。
5. 照常進過濾掛點（模組可以把 narrator 改成 all，例：13 章的知識解鎖、塞壬的發現階段；或回 null 擋掉）與打分。

- `MemoryItem.audience?: 'narrator' | 'all'`（kernel/types.ts）。
- `memoryUnit`：`audience === 'narrator'` 的段，文字前面加一行固定的提示：`（敘事背景：主角目前不知道這件事，正文不要讓主角或旁白說破）`。這行字寫成常數 `NARRATOR_ONLY_NOTE` 匯出（測試用它比對）。

### 4. 文件

- `dev/architecture.md` 的「記憶與檢索」一節：世界知識片段的切法、觸發、`audience`、模組用過濾掛點做知識解鎖。
- `dev/invariants.md`：ADR 0010 的 M2-INV-5（接續編號）。

## 驗收測試

`engine/tests/M2-knowledge.test.ts`（原 `pending/`）：

- 切法：長條目切成多段、每段不超過上限、不遺失不重複、順序不變、短條目一段、id 與 keys。
- 只有會被觸發的條目（enabled、非常駐）有片段。
- 正文的記憶：被觸發的大條目只送相關的片段（最多 3 段，含概述）；沒被觸發的不送；不再整條送。
- `audience: 'narrator'`：只送給正文，加上提示；模組的過濾掛點可以改成 all。
- 消毒保留 `audience`。
- 換一套世界觀（測試裡自己寫的小世界包）照樣能切、能觸發。

## 完成時回報

改了哪些檔、測試結果、魔都迷途世界書每一條的片段數與長度（給 `M2-knowledge-data` 參考）。
