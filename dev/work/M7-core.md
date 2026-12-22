# M7-core

> **已完成**（2026-12-22）。這份留著當其他工單的介面說明。

- 交給：lic-architect
- 目標：玩家直接改資料的核心掛點；事實與人物的編輯指令；移除人物；更正過的資料寫進提示詞；停用內建人物與資料警告。
- 設計書出處：01 章 §3.3、§4.4、§5.2；02 章 §2.4、§2.5；16 章 §1；`dev/adr/0046-玩家直接改資料（立刻生效、不退回、移除人物）.md`
- 層：核心框架
- 驗收測試：`engine/tests/M7-core.test.ts`、`M7-core-prompt.test.ts`、`M7-core-world.test.ts`

## 1. 給模組用的

```typescript
// kernel/types.ts
interface CommandHandler { instant?: true }          // 玩家直接改資料：立刻執行、不花一輪、不退回
interface GameEvent { manual?: true }                // kernel 自動標；模組不用管
interface PanelButtonDef { ask?: { …; value?: string } }   // 輸入框先填好的字
interface PanelButtonView { instant?: true }         // 指令是 instant 時自動是 true
interface ChangeLine { manual?: true }               // 「你改的」

// 查詢（ctx.query）
'core.people.active' (id) → boolean                  // 這個人還在故事裡：存在，而且沒有被玩家移除
'core.people.label'  (id) → string | undefined       // 名字；移除的人照樣有；沒有這個人時沒有值

// kernel 公開入口多匯出
parseAge, earlier
```

`instant` 指令的規定（寫錯時建立 kernel 或執行時就丟錯）：

- 來源要含 `ui`；不能有 `judged`、`confirm`、`input`、`scenes`。
- `resolve` 只發自己模組的事件。
- reducer 會在別的分支上執行，那裡的狀態可能不一樣：寫改完的值，不寫增量；對象不在時用 payload 帶的整條補上；刪除時對象不在就什麼都不做；輪次與時間用 `earlier(事件的, 狀態現在的)`；不丟錯。

模組要讓一個人出現或列出來之前先問 `core.people.active`；只是要寫名字時用 `label`。

## 2. 給介面用的

```typescript
// @engine/pipeline/changes
runInstant(s, { type, params }) → { ok: boolean; reason?: string }   // 一輪進行中不要呼叫

// @engine/modules/core
factsStateOf(state).items      // FactRecord[]：{ id, text, supersededBy?, expired?, mergedFrom? … }
activeFactRecords(factsStateOf(state))   // 只看還成立的
personActive(s, id)            // 還在故事裡嗎（s 是 session）
state.npcs[id].removed         // 玩家移除過

// @engine/pipeline/session
worldProblems(world, modules) → { module: string /* 給人看的名稱 */; problem: string }[]

// @engine/world/types
WorldPack.removeCharacters?: string[]
```

| 指令 | 參數 | 不能執行時的理由 |
|---|---|---|
| `edit_fact` | `{ factId?, text }`；沒有 `factId` 是新增；200 字內 | 要寫內容、這一條已經不在了、沒有要改的、已經有一樣的一條 |
| `delete_fact` | `{ factId }` | 這一條已經不在了 |
| `edit_person` | `{ npcId, name?, age?, description?, aliases? }`；`aliases` 是字串陣列；名字 40 字、描述 600 字內 | 名字不能空白、年齡檢查的理由、沒有要改的、沒有這個人、這個人已經移除了，先恢復再改、主角的資料不在這裡改 |
| `edit_note` | `{ npcId, factId?, text }`；200 字內 | 同事實與人物 |
| `delete_note` | `{ npcId, factId }` | 同上 |
| `remove_person` | `{ npcId }` | 主角不能移除、這個人已經移除了、沒有這個人、〈名字〉正在〈場景〉裡，先結束再移除 |
| `restore_person` | `{ npcId }` | 這個人沒有被移除 |

- 改名字而沒有同時給 `aliases` 時，舊名字自動留在稱呼裡。
- `world/pack.ts`：`mergePacks` 依序疊加，每一包先加自己的人物，再拿掉自己 `removeCharacters` 列的；後面的包可以再加回來。

## 3. 改了什麼

- 核心：`core/{types,state}.ts`、`kernel/{types,kernel,index}.ts`、`pipeline/{changes,timeline,turn,context,maintain,bookkeep,session}.ts`、新的 `pipeline/corrections.ts`、`world/{types,pack}.ts`、`modules/core/facts.ts`、`modules/core/people.ts` 改成資料夾 `people/{index,edit,data}.ts`。
- 題材模組的必要小改：`encounters`（移除的人不出現在偶遇）、`housing`（沒有這個人時寫「房東」）。
- 既有測試的期望沒有改動。
