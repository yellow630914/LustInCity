# M4-access

- 交給：lic-feature
- 目標：門禁：等級、區域（沿地點的層級繼承）、門禁卡（物品的 `access` 組件）、被持卡的人帶進去（護送）、記下誰有哪一區的卡、卡包面板與地圖註記。寫成題材模組 `access`。
- 設計書出處：04 章 §4.1–4.3（不含遠端放行、盲區路線）、§6.4（新地點承接門禁）；05 章 §2（門禁卡是物品）；`dev/adr/0039-M4舞台的模組設計取捨.md` §2–4；`dev/adr/0038-…md` §1、§2、§7、§8；`dev/work/M4-overview.md` §3.1
- 層：題材模組（`engine/src/modules/common/access/`）
- 前置：`M4-core`（`core.space` 的 `route`、`ancestors`、`within`、`moved.legs`、`move.params.with`、貢獻點 `placeNote`、`Kernel.preview`）
- 可以改的路徑：
  - `engine/src/modules/common/access/`（新資料夾）
  - `engine/tests/M4-access.test.ts`（把 `engine/tests/pending/M4-access.test.ts` 移過來）
- 可以用的介面：kernel 公開入口（`engine/src/kernel/index.ts`）；查詢 `core.space.route / ancestors / within / find / children`、`core.people.label`；`inventory.items / components / accessible`（`ctx.has('inventory')` 時）；`relations.get`（`ctx.has('relations')` 時）；`ctx.entities.find('npc', ref)`；`core.space` 的事件 `moved { from, to, legs?, with? }`（訂閱）
- 不可以做的事：
  - 不 import 別的模組；不改 `core.space`、`inventory`、`relations`。
  - **不改 `engine/src/modules/common/index.ts`**；不改 kernel、pipeline、ui、世界包資料。
  - 不寫世界觀名詞（等級、區域、卡名都在世界包；模組的預設資料是空的：沒有資料時什麼都不擋）。
  - 不建立、不發放門禁卡（卡只來自資料或之後的引擎模組；INV-50、INV-55）。
  - 不讀地點標籤（INV-56）。
- 驗收測試：`engine/tests/pending/M4-access.test.ts` 全部通過（移到 `engine/tests/`）；`npm test`、`npm run typecheck` 不變紅。
- 完成時回報：改了哪些檔、測試結果、和這張單不一樣的地方。

## 要做的事

入口：`engine/src/modules/common/access/index.ts` 匯出 `accessModule`（`GameModule<AccessState>`）、`ACCESS_ID`（`'access'`）與本單列出的型別；驗收測試從這裡 import。`dependencies: ['core.space', 'core.people']`（`inventory`、`relations` 是可選的，用 `ctx.has`）。

### 1. 資料與狀態

```typescript
/** world.modules.access */
export interface AccessData {
  /** 門禁等級（區域的種類）；order 小的在前（卡包、提示的順序） */
  levels?: AccessLevel[]
  /** 地點 id → 等級 id。地點沒有時用最近的上層的（core.space.ancestors） */
  places?: Record<string, string>
  /** 開局就知道的持有者：人物 id → 等級 id[] */
  holders?: Record<string, string[]>
  /** 護送：有 relations 時，對方好感 ≥ minAffinity 才肯帶（預設 0）；沒有 relations 時一律肯 */
  escort?: { minAffinity?: number }
}
export interface AccessLevel {
  id: string
  /** 給人看的區域名稱，例：居住層 */
  name: string
  order?: number
  /** 被擋時的一句（給人看），例：「電梯不會停在 41 樓：要高區住戶卡」；省略時「進不去〈name〉：沒有門禁卡」 */
  denied?: string
}
/** 物品目錄定義的組件 components.access（門禁卡）：能進哪些等級 */
export interface AccessComponent { grants: string[] }

export interface AccessState {
  /** 遊戲中記下的持有者（note_access）：人物 id → 等級 id[] */
  known: Record<string, string[]>
}
```

`initState`：`{ known: {} }`。`checkData(world)`：等級 id 重複、沒有名稱；`places` 的地點不存在、等級不存在；`holders` 的人物不存在、等級不存在；`minAffinity` 不是 −100–100 的數字；`world.modules.inventory.items` 裡 `components.access` 的格式不對或 `grants` 指到不存在的等級（`access` 組件的格式由這個模組定義）。

### 2. 等級與憑證

- `levelOf(ctx, 地點)`：`places[地點]`，沒有時沿 `core.space.ancestors` 找第一個有的；都沒有 → `null`。
- 主角的卡：`ctx.has('inventory')` 時，`inventory.items` 裡 `inventory.accessible(id)` 為真、`inventory.components(id).access.grants` 是陣列的物品（拿得到：隨身或所在地點的容器）。沒有 `inventory` 時沒有卡。
- 持有者：資料的 `holders` ∪ 狀態的 `known`。

### 3. 規則 `access.move`（`plausibility: true`，`appliesTo: ['move']`）

1. `route = core.space.route(目前地點, cmd.params.to)`；`null` → 通過。
2. 依序走每一段：`prev = 目前地點`；對每一段的 `to`：`L = levelOf(to)`；`L` 有值而且 `L !== levelOf(prev)` → 這一段要過門禁 `L`。`prev = to`。
3. 要過門禁 `L`：主角有授權 `L` 的卡 → 過；否則 `cmd.params.with` 裡有 `L` 的持有者、而且肯帶（有 `relations` 時 `relations.get(id).affinity >= minAffinity`）→ 過；否則拒絕，理由是 `L.denied ?? '進不去〈L.name〉：沒有門禁卡'`；有持有者但不肯帶時「〈人物〉不肯帶你進〈L.name〉」。
4. 合理性規則：萃取記錄的到達（`arrive`）與它引起的後續指令不擋（INV-54）。

### 4. 護送的紀錄（訂閱 `moved`）

`moved` 有 `legs` 時照 §3 再走一次：每一段「要過門禁、主角沒有卡、由同行的持有者帶」的，發 `escorted { by, level, place }`（`place` 是那一段的 `to`），事實「〈人物〉刷卡帶主角進了〈等級名稱〉」。引擎判定的事件（不能單獨撤銷；撤銷那次移動時一起撤）。之後的訪客紀錄（M7）訂閱它。

### 5. 指令 `note_access`（L2）

- `params: { npc: '人物 id 或名字', level: '區域（等級 id 或名稱）' }`；description：「記下某人有某一區的門禁（例：正文寫他住在樓上、刷卡進了辦公層）」。來源：意圖、萃取、系統。
- `validate`：人物用 `ctx.entities.find('npc', ref)`；等級認 id 或名稱（`nameKey`）；不認得 → 拒絕；已經知道 → 拒絕「已經知道」。
- 事件 `access_noted { npc, level }`（摘要「記下：〈人物〉有〈等級名稱〉的門禁」；`undo` → `access_unnoted`）。

### 6. 給 AI 的內容

- prompt 片段（`placement: 'state'`，任務：意圖解析、正文）：主角拿得到的卡與能進的區域，寫法「門禁：主角拿得到的卡——〈卡名〉（能進〈區域名稱〉、〈區域名稱〉）、〈卡名〉（…）」，例：「門禁：主角拿得到的卡——住戶門禁卡（能進居住層）」（驗收測試比對「〈卡名〉（能進〈區域名稱〉）」）；沒有卡時「門禁：主角沒有任何門禁卡」（有等級資料時才寫，沒有資料時不注入）。
- 萃取提示（`extraction`，人物段）：「正文寫到某人有某一區的門禁（住在那裡、在那裡上班、刷卡進去）時，用 note_access 記下」。

### 7. 介面

- 貢獻點 `placeNote(地點)`：這個地點的等級和它上層的不同時（區域的入口），回 `{ text: '門禁：〈等級名稱〉', icon: 'lock' }`；主角沒有能進的卡時 text 加「（沒有卡）」。其他地點回 `null`。
- 面板「卡包」（`id: 'access.cards'`，分頁 `items`，宣告 `tabs: [{ id: 'items', title: '物品', icon: 'backpack', order: 35 }]`）：每張主角拿得到的卡一列（名稱、能進的區域名稱，依等級的 `order`）；沒有卡時一列「沒有門禁卡」。沒有等級資料時不顯示。

### 8. 查詢

| 查詢 | 回傳 |
|---|---|
| `access.levelOf(地點)` | 等級 id 或 `null` |
| `access.level(id)` | `AccessLevel` 的複本或 `null` |
| `access.credentials()` | `{ item: 物品 id, name, grants: 等級 id[] }[]`（主角拿得到的卡） |
| `access.holders(等級)` | 人物 id 的清單（資料＋記下的） |
| `access.can(地點, with?)` | 現在能不能走到那裡：`null` 可以，否則理由（和規則同一個函式） |

## 驗收測試

`engine/tests/pending/M4-access.test.ts`（測試資料：在魔都迷途的世界包上加一組 `a_` 開頭的地點——大堂、住宅區（`resident`）、住宅區裡的一層與一間、頂樓區（`top`）；測試資料的卡）：

- 沒有卡：意圖解析與介面的移動到住宅區的一層都被拒絕（理由是資料的 `denied` 或預設句）；狀態不變。
- 有卡（開局物品，隨身）：通過；卡放在所在地點以外的容器時不通過；卡只授權 `resident` 時頂樓區仍被拒絕。
- 繼承：敘事新建、掛在住宅區那一層底下的地點也要卡；從住宅區裡面往下走（離開）不檢查。
- 萃取記錄的到達不擋（照記）。
- 護送：同行的人是持有者 → 通過、`escorted` 事件與事實；不是持有者 → 拒絕；`note_access` 記下之後可以帶；撤銷 `note_access` 後又不行；有 `relations` 時好感低於門檻 → 「不肯帶」。
- 地圖：`mapView` 裡住宅區那一層灰掉，理由和 `runTravel` 丟出的、意圖解析送出時被拒絕的那一行相同；入口的註記「門禁：…」。
- 卡包面板列出卡與能進的區域；`checkData` 抓得到壞資料；沒有資料時什麼都不擋。
- 存讀檔、重播一致。
