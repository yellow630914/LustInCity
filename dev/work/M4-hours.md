# M4-hours

- 交給：lic-feature
- 目標：營業時段與氛圍：地點依一天的時段開放（同一層白天與夜晚開放的單位不同），到達時沒開的不能去；這裡與上層的時段氛圍、這一層開著與關著的單位進正文的 prompt；地圖註記。寫成題材模組 `hours`。
- 設計書出處：04 章 §5（時段狀態：白日與入夜，不含 `npcPool`、`encounterTable`）、§13（氛圍）；`dev/adr/0039-M4舞台的模組設計取捨.md` §5；`dev/work/M4-overview.md` §3.2
- 層：題材模組（`engine/src/modules/common/hours/`）
- 前置：`M4-core`（`core.space.route / ancestors / children`、貢獻點 `placeNote`、`Kernel.preview`）
- 可以改的路徑：
  - `engine/src/modules/common/hours/`（新資料夾）
  - `engine/tests/M4-hours.test.ts`（把 `engine/tests/pending/M4-hours.test.ts` 移過來）
- 可以用的介面：kernel 公開入口（`dayPartOf`、`dayPartIndex`、`DEFAULT_DAY_PARTS`，`engine/src/kernel/index.ts`）；查詢 `core.space.route / ancestors / children / find`
- 不可以做的事：
  - 不 import 別的模組；不改 `core.space`。
  - **不改 `engine/src/modules/common/index.ts`**；不改 kernel、pipeline、ui、世界包資料。
  - 不寫世界觀名詞（地點、時段的文字都在世界包）；沒有資料時一律開。
  - 不讀地點標籤（INV-56）。沒有狀態（不存東西）。
- 驗收測試：`engine/tests/pending/M4-hours.test.ts` 全部通過（移到 `engine/tests/`）；`npm test`、`npm run typecheck` 不變紅。
- 完成時回報：改了哪些檔、測試結果、和這張單不一樣的地方。

## 要做的事

入口：`engine/src/modules/common/hours/index.ts` 匯出 `hoursModule`（`GameModule`）、`HOURS_ID`（`'hours'`）與 `HoursData`；`dependencies: ['core.space', 'core.time']`。

### 1. 資料

```typescript
/** world.modules.hours */
export interface HoursData {
  places?: Record<string, PlaceHours>
}
export interface PlaceHours {
  /** 開放的時段（世界包 dayParts 的 id；沒有 dayParts 時是框架預設的 id）。省略：一直開 */
  open?: string[]
  /** 各時段的氛圍（一句話，給正文）；沒寫的時段沒有 */
  ambiance?: Record<string, string>
}
```

`checkData`：地點不存在；時段 id 不在 `world.dayParts ?? 預設` 裡；`open` 是空陣列（永遠不開，多半是寫錯）；氛圍不是字串。

### 2. 開沒開

- `isOpen(ctx, 地點, t)`：地點本身與 `core.space.ancestors` 的每一層，有 `open` 的都要包含 `dayPartOf(world.dayParts, t).id`。
- 規則 `hours.move`（`plausibility: true`，`appliesTo: ['move']`）：`route = core.space.route(目前地點, to)`；到達時間 `t = 現在 + route.minutes`（`route` 為 `null` 時通過）；`isOpen(to, t)` 為假 → 拒絕「〈沒開的那一層的名稱〉現在沒開（〈開放時段的名稱，依時段順序用「、」連接〉開）」。「沒開的那一層」是最先擋住的：目的地本身，否則最近的上層。
- 萃取記錄的到達不擋（正文寫她半夜進了 KTV，就是進了；INV-54）。

### 3. 給 AI 的內容

prompt 片段（`placement: 'state'`，任務：正文）：

- 氛圍：目前地點與上層在現在的時段有氛圍的，近的在前，例：「此刻（晚上）：霓虹燈亮起，KTV 的低音從門縫漏出。」（時段名稱用 `dayPartOf().name`）。
- 這一層的單位：目前地點的 `core.space.children` 裡有 `open` 的，分成「開著：A、B」「關著：C（晚上開）」；目前地點是單位時，看它的上層的 `children`。沒有任何一個有 `open` 時不寫。

### 4. 介面

貢獻點 `placeNote(地點)`：地點本身有 `open` 時，開著回 `{ text: '營業中', icon: 'clock' }`，關著回 `{ text: '現在沒開（晚上、深夜開）', icon: 'clock' }`；上層沒開時（例：整層打烊）回上層的那一句。沒有 `open` 的回 `null`。

### 5. 查詢

| 查詢 | 回傳 |
|---|---|
| `hours.isOpen(地點, time?)` | boolean（`time` 省略時用現在） |
| `hours.openParts(地點)` | 時段 id 的清單；一直開時 `null` |
| `hours.openChildren(地點, time?)` | 直接下層裡開著的 id（沒有 `open` 的也算開著） |
| `hours.ambiance(地點, time?)` | 這裡與上層的氛圍句子（近的在前） |

## 驗收測試

`engine/tests/pending/M4-hours.test.ts`（測試資料：一個 `h_` 開頭的樓層與兩個單位——白天開的辦公室、晚上與深夜開的酒吧；世界包沒有 `dayParts`，用框架預設）：

- 10:00：`openChildren(樓層)` 有辦公室、沒有酒吧；去酒吧被拒絕「…現在沒開（晚上、深夜開）」；21:00 反過來。
- 到達時間算進路程：17:50 出發、路程 10 分鐘 → 18:00 到，可以去酒吧；17:40 出發 → 17:50 到，被拒絕。
- 上層沒開時，下層（沒有自己的時段）也算沒開。
- 萃取的到達照記。
- 正文的 prompt 有現在時段的氛圍、這一層開著與關著的單位；地圖的註記；`mapView` 灰掉的理由和 `runTravel` 丟出的那一行相同。
- `checkData` 抓得到壞資料；沒有資料時一律開。
