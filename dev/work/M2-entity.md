# M2-entity

- 交給：lic-architect（核心框架）
- 目標：人物的實體記憶。萃取記下的人物筆記變成「人物事實」：有重要度、可以被新的事實取代、太多時請 AI 合併；在場人物的檔案只放重要度最高的 8 條；沒在場但被提到的人物，檔案是記憶段。這是「50 輪後重遇的角色能提起舊事」的主要來源。
- 設計書出處：02 章 §2.4（實體記憶）、§4（寫入流程）、§3.2（實體相關度）；01 章 §10.1（在場 NPC 屬於保護類）、§10.3（實體檔案的事實條數在寫入時決定）；`dev/adr/0010-記憶的儲存與向量檢索.md`
- 層：核心框架（`core.people`、pipeline）
- 前置：
  - **M1-entities**（ADR 0009）：人物的別名、萃取以 id 回報已知人物、角色一段的新寫法。這張單在 M1-entities 之後的 `NpcState` 與萃取「角色」一段上加欄位；以那時的程式為準，不要回頭改它的辨識規則。
  - `M2-retrieval`（記憶掛點、`core.people` 的 `people` 掛點）。
  - `M2-chapter`（`summarization` 任務、`maintainMemory` 階段）：合併用。
- 可以改的路徑：
  - `engine/src/core/state.ts`（`NpcFact`、`NpcState.facts`、`lastSeenTime`；拿掉 `notes`）
  - `engine/src/modules/core/people.ts`（事件、檔案的寫法、記憶掛點、查詢）
  - `engine/src/pipeline/extract.ts`（角色一段的 `npcNotes` 加 `importance`、`replaces`）、`engine/src/pipeline/bookkeep.ts`
  - `engine/src/pipeline/context.ts`（「在場人物」改用 `core.people.profile`）
  - `engine/src/pipeline/maintain.ts`（合併）
  - `engine/src/kernel/kernel.ts`（`ensureState` 的舊存檔轉換，或 M1-entities 之後的同等位置）、`engine/src/pipeline/session.ts`（時間線的根狀態也要轉換；有時間線的舊存檔從根重播重建目前的狀態）
  - `engine/src/index.ts`、`engine/tests/`、`dev/architecture.md`、`dev/invariants.md`
- 可以用的介面：`M2-retrieval` 的 `MemoryHook`、`MemoryItem`；`M2-chapter` 的 `maintainMemory`、`summarization` 任務；`engine/src/kernel` 的 `formatDay`
- 不可以做的事：
  - 不改 M1-entities 的人物辨識（名字、別名、id 的比對）。
  - 關係數值不放這裡（12 章，題材模組 `relations`）；這裡只有質性的事實。
  - 不改 ui。**這張單會讓 ui 的 build 失敗**（`NpcState.notes` 拿掉了：`CharacterDialog.vue`、`stores/game.ts` 有用到）：總指揮接著派 `dev/work/M2-entity-ui.md`，兩張一起提交。
- 驗收測試：`engine/tests/pending/M2-entity.test.ts` 全部通過；`npm test`、`npm run typecheck` 不變紅。
- 完成時回報：改了哪些檔、測試結果、ui build 的錯誤清單。

## 要做的事

### 1. 人物事實（`core/state.ts`）

```typescript
/** 人物的一條事實（02 章 §2.4 Fact）：質性的「發生過什麼、知道什麼」，數值不放這裡 */
export interface NpcFact {
  /** f + 產生它的事件序號（重播一致、所有分支唯一）；舊存檔轉過來的是 fo1、fo2… */
  id: string
  /** 最多 40 字 */
  text: string
  turn: number
  /** 舊存檔轉過來的沒有 */
  time?: GameTime
  /** 1–5 */
  importance: number
  /** 被哪一條取代或合併（之後不進檔案、不進檢索） */
  supersededBy?: string
  /** 合併產生的：合併了哪些事實 */
  mergedFrom?: string[]
}
```

- `NpcState`：`facts: NpcFact[]` 取代 `notes: string[]`；加 `lastSeenTime?: GameTime`。
- **舊存檔**（人物有 `notes`、沒有 `facts`）：轉換要和重播一致，所以分兩種：
  - 一律先轉 `timeline.root.state`（和沒有時間線時的 `state`）：`notes` → `facts`（依序 `fo1`、`fo2`…，`importance: 3`，`turn` 用 `lastSeenTurn ?? 0`，沒有 `time`），刪掉 `notes`。寫成一個純函式（例：`migrateNpcNotes(state)`），`ensureState` 或 `createSession` 呼叫它。
  - 存檔有時間線、根之後還有事件時（M1-swipe 之後的存檔）：目前的狀態**不直接轉**，改成從（轉好的）根重播重建（和 `stateAt` 同樣的做法），舊格式的 `npc_noted` 事件重播出 `f<seq>` 的事實。這樣讀檔後的狀態和「從根重播」完全一樣（INV-3），Swipe、撤銷之後事實的 id 不會變。
  - 沒有時間線的舊存檔（`version: 1`）：根就是目前的狀態，直接轉（`fo1`…）。
- 「有效的事實」= 沒有 `supersededBy` 的。

### 2. 事件（`core.people`）

| 事件 | payload | 處理 |
|---|---|---|
| `npc_noted`（改） | `{ npcId, note, factId?, importance?, replaces? }` | 新增事實：id = `factId ?? 'f' + e.seq`；文字截到 40 字；重要度夾在 1–5，省略時 3；同一個人已經有文字相同的有效事實就不加。`replaces` 是這個人的一條有效事實 id 時，把那一條標 `supersededBy`。舊的事件（只有 npcId 與 note）照樣能重播。摘要：「〈名字〉：〈note〉」，有取代時後面加「（取代：〈舊的文字〉）」。可以撤銷 |
| `npc_note_removed`（改） | `{ npcId, factId }`（舊事件是 `{ npcId, note }`：照文字找） | 移除那一條；被它取代的事實拿掉 `supersededBy`（撤銷取代時舊的回來） |
| `npc_seen`（改） | 不變 | 另外記 `lastSeenTime = e.at` |
| `npc_facts_merged`（新） | `{ npcId, merged: string[], facts: { text, importance }[] }` | 新事實的 id = `'f' + e.seq + '_' + 第幾條`，`mergedFrom = merged`，`turn`、`time` 取事件的；`merged` 裡每一條標 `supersededBy` = 第一條新事實的 id。沒有摘要（整理記憶，不是狀態變化） |

### 3. 檔案（給 AI 看的人物描述）

- 查詢 `core.people.profile(id, opts?: { ids?: boolean })` → 字串：
  - 第一行：和現在 `context.ts` 的 `npcProfile` 一樣，`〈名字〉（〈年齡〉 歲）：〈描述〉`（例：`周以寧（24 歲）：合租房的室友……`；世界包還沒登場的角色用世界包的描述）。
  - 有效事實依（重要度高到低、輪次新到舊、同一輪依產生的順序）取前 `PROFILE_FACTS = 8` 條，**再依產生的順序（輪次舊到新）排**，每條一行：`- 〈文字〉（〈第 N 天〉）`（沒有時間的不寫日子）；`ids: true` 時行首加 `[f12] `。
  - 常數 `PROFILE_FACTS` 從 `modules/core/people.ts` 匯出。
- `context.ts` 的「在場人物」（保護類）改用這個查詢；萃取的 prompt（`task === 'extraction'`）用 `ids: true`，讓萃取器能用 `replaces` 指到舊事實；其他任務不帶 id。
- `core.people` 的記憶掛點 `people`（M2-retrieval 做的）改用這個檔案；`importance` = 有效事實的最高重要度（沒有就 3），`time` = `lastSeenTime`。

### 4. 萃取「角色」一段

在 M1-entities 之後的 `npcNotes` 說明加兩個欄位（寫法照那時的格式；人物用 id）：

- `"importance": 1–5`：這件事對這個人物與主角的關係有多重要（1 外表或瑣事、3 值得記住、4 約定、欠債、秘密、衝突、5 改變關係的大事）。
- `"replaces": "f12"`：這條新事實取代「在場人物」裡標了 id 的哪一條舊事實（例：還清了錢、搬家了）；沒有就省略。

解析：`importance` 整數夾在 1–5，不是數字就省略；`replaces` 必須是字串。記帳發 `npc_noted` 時帶上。

### 5. 合併（`pipeline/maintain.ts`）

- 常數：`MERGE_AT = 12`（有效事實超過這個數就合併）、`MERGE_TO = 6`（合併後最多幾條）、`MERGE_PER_TURN = 2`（一輪最多合併幾個人，依有效事實多寡、再依 id 選）。
- `maintainMemory` 在章節之外，對需要合併的人各送一個 `summarization` 請求（和章節一起 `Promise.allSettled` 並行）：
  - `buildPrompt`：`task: 'summarization'`、`withMemory: false`、`withRecent: false`、`withState: false`。input：
    - `{ id: 'npc', title: '要整理的人物筆記', text }`：第一行和檔案一樣 `〈名字〉（〈年齡〉 歲）：〈描述〉`，接著每條有效事實一行 `[id] 文字（重要度 n，〈formatDay〉）`（沒有時間的不寫日子：`[fo1] 文字（重要度 3）`）。
    - `{ id: 'spec', title: '要寫的', text: '"facts": [{"text": "整理後的一條事實（40 字內）", "importance": 1–5}]：把上面的筆記整理成最多 6 條，合併重複與過時的，保留約定、欠債、秘密、關係的變化' }`。
  - 解析：`facts` 陣列、每條 text 非空（截 40 字）、importance 夾 1–5（省略時取被合併事實的最高重要度）；超過 `MERGE_TO` 條只取前面的；0 條算失敗。
  - 成功：發 `npc_facts_merged`（`merged` = 送出時這個人所有有效事實的 id）。失敗：警告「整理〈名字〉的筆記失敗：…」，事實不變，下一輪再試。
  - 事件的順序固定：章節先，再依人物 id。
  - 這些 prompt 也放進 `TurnResult.memoryPrompts`。

### 6. 文件

- `dev/architecture.md`「記憶與檢索」：人物事實、檔案、取代與合併。
- `dev/invariants.md`：ADR 0010 的 M2-INV-1（人物事實部分）、M2-INV-4（在場人物檔案），接續編號；M2-INV-3 已在 M2-retrieval 寫成 **INV-35**，這張單把「被取代與被合併的事實不載入」加進 INV-35。

## 驗收測試

`engine/tests/pending/M2-entity.test.ts`：

- 萃取的筆記帶重要度變成事實；沒給時 3；同樣的話不重複。
- 取代：舊的不再出現在檔案；萃取的 prompt 看得到事實的 id，正文的看不到。
- 撤銷：新事實移除，被它取代的舊事實回來。
- 在場人物的檔案只放重要度最高的 8 條。
- 最後出現的時間。
- 超過 12 條時請 AI 合併：舊的標成被合併、不再出現在檔案；合併失敗時事實不變；重播一致、重播不呼叫 AI。
- 舊存檔：沒有時間線的 `notes` 轉成 `fo1`…；有時間線的從根重播（舊格式的 `npc_noted` 事件照樣能重播），讀檔後每個分支都能重播。
- 沒在場、被提到的人物：檔案（含事實）是記憶段。

## 完成時回報

改了哪些檔、測試結果、ui build 的錯誤清單（給 `M2-entity-ui`）。
