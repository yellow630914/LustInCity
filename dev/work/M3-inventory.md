# M3-inventory

- 交給：lic-feature
- 目標：物品：定義（世界資料的目錄）與實例分離、容器與存取、正文裡的新物品（L3）、使用、移動、丟棄、送人、標記（濕了、髒了、破了）。寫成題材模組 `inventory`；衣櫃（`M3-wardrobe`）建立在它上面。
- 設計書出處：05 章 §1、§2.1–2.3、§3.1、§3.2（不含 `sell_item`、`install_fixture`）、§4.3（改成標記，決定 D1）；01 章 §3.3（L3）；`dev/adr/0009-L3實體的建立與辨識.md`；`dev/adr/0031-M3生活基盤的模組設計取捨.md` §1、§2、§12；`dev/work/M3-overview.md` §3.3
- 層：題材模組（`engine/src/modules/common/inventory/`）
- 前置：`M3-core`
- 可以改的路徑：
  - `engine/src/modules/common/inventory/`（新資料夾）
  - `engine/tests/M3-inventory.test.ts`（把 `engine/tests/pending/M3-inventory.test.ts` 移過來）
- 可以用的介面：kernel 公開入口；`ctx.entities.check / find`（L3 實體，範例 `engine/src/testing/fixtures.ts` 的 `shopFixture`）；查詢 `core.people.label`、`core.people.isProtagonist`；`ctx.gather`（收集 `itemStatus`）
- 不可以做的事：
  - 不 import 別的模組；**不認得衣櫃**（穿著由衣櫃自己處理，見 ADR 0031 §2；「穿著中」的附註由貢獻點 `itemStatus` 收來）。
  - **不改 `engine/src/modules/common/index.ts`**；不改 kernel、pipeline、ui、世界包資料。
  - 價格不設上限（寫在參數說明）；不做容量（決定 D17）、商店、設備欄。
- 驗收測試：`engine/tests/pending/M3-inventory.test.ts` 全部通過（移到 `engine/tests/`）；`npm test`、`npm run typecheck` 不變紅。
- 完成時回報：改了哪些檔、測試結果、和這張單不一樣的地方；給 `M3-wardrobe` 的查詢與事件清單（實際的名稱與 payload）。

## 要做的事

入口：`engine/src/modules/common/inventory/index.ts` 匯出 `inventoryModule`（`GameModule<InventoryState>`）、`INVENTORY_ID`、`CARRIED` 與本單列出的型別；驗收測試從這裡 import。

### 1. 型別與狀態

```typescript
export const INVENTORY_ID = 'inventory'
/** 隨身容器的 id（一定存在；沒有地點，隨時可用） */
export const CARRIED = 'carried'

export interface Container {
  id: string
  name: string
  /** carried／storage／wardrobe／locker／here……（開放；只有顯示用） */
  kind: string
  /** 在哪個地點；沒有 = 跟著主角 */
  location?: string
}

export interface ItemMark {
  /** 標記種類：資料 marks 的 id；不認得的照記（只給 AI 看） */
  kind: string
  note?: string
  since: GameTime
  /** 會自己消失的（例：濕了 3 小時乾） */
  until?: GameTime
}

export interface ItemInstance {
  /** 'it' + 建立時的事件序號；開局的用資料給的 id */
  id: string
  /** 目錄的 id（敘事物品沒有） */
  def?: string
  name: string
  description?: string
  quantity: number
  container: string
  /** 從哪裡來（「自己買的」「客人送的」） */
  from?: string
  at: GameTime
  origin: 'world' | 'narrative'
  price?: number
  marks: ItemMark[]
  /** 敘事物品自己的組件（目錄物品用目錄的） */
  components?: Record<string, unknown>
}

export interface InventoryState { containers: Container[]; items: ItemInstance[] }
```

- 組件：目錄物品用目錄定義的 `components`；敘事物品用自己的 `components`。查詢 `components(itemId)` 回傳合起來的結果（實例的覆蓋目錄的）。
- 已知的組件形狀（其他模組讀；開放，不認得的照存）：
  - `wearable: { slot: string | string[]; style?: string[]; exposure?: number; formality?: number; identifying?: string }`（衣櫃讀；`slot` 是部位的 id 或名稱）
  - `consumable: { stamina?: number; stress?: number }`
  - `stackable: true`、`giftable: { tags?: string[] }`、`perishable: { hours: number }`
- **`SAFE_COMPONENTS` = `wearable`、`consumable`、`stackable`、`giftable`、`perishable`**：敘事建立的物品只能有這些；目錄定義有其他組件（`access`、`evidence`、`fixture`、`device`……會改變規則判定的）時 `create_item` 拒絕（05 §2.3，結構，M3-INV-5）。

### 2. 世界資料（`world.modules.inventory`）與開局（`world.start.modules.inventory`）

```typescript
interface ItemDef { id: string; name: string; aliases?: string[]; description?: string; tags?: string[]; price?: number; components?: Record<string, unknown> }
interface MarkDef {
  id: string
  /** 顯示在物品後面（例：「濕了」→「白色襯衫（濕了）」） */
  name: string
  aliases?: string[]
  /** 幾小時後自己消失 */
  hours?: number
  /** 洗了會消失（衣櫃的洗衣用） */
  washable?: boolean
  /** 消失時的說法（例：「乾了」）；省略時「〈name〉的狀況沒了」 */
  cleared?: string
}
interface InventoryData { items: ItemDef[]; marks: MarkDef[] }
interface InventoryStart {
  containers?: Container[]
  items?: { id?: string; def?: string; name?: string; description?: string; container?: string; quantity?: number; from?: string }[]
}
```

預設：`items []`；`marks [{ id: 'wet', name: '濕了', hours: 3, cleared: '乾了' }, { id: 'dirty', name: '髒了', washable: true, cleared: '洗乾淨了' }, { id: 'damaged', name: '破了' }]`；開局一定有 `carried`（名稱「隨身」）。開局物品沒有 `id` 時用 `'it0_' + 順序`；有 `def` 時名稱、描述、價格用目錄的。

`checkData`：目錄的 id 不重複、有名稱；標記的 id 不重複；開局物品的 `def` 存在、`container` 存在（`carried` 或開局的容器）、數量是正整數。

### 3. L3 實體 `item`

```typescript
entities: [{
  kind: 'item',
  label: '物品',
  nameMax: 40,          // 安全網
  sameName: 'allow',    // 兩件一樣的 T 恤可以並存
  segment: 'events',
  fields: {
    description: { type: 'text', label: '描述', max: 300 },
    kind: { type: 'enum', label: '種類', options: ['衣物', '消耗品', '其他'] },
    wear: { type: 'text', label: '穿在哪裡', max: 20 },
    style: { type: 'list', label: '風格', itemMax: 20 },
    quantity: { type: 'number', label: '數量', min: 1, integer: true },
    price: { type: 'number', label: '價格', min: 0, integer: true },
    from: { type: 'text', label: '來源', max: 60 },
  },
  // 名單：主角身邊與目前可存取的容器裡的物品；hint：容器名稱＋標記＋收集到的附註（例：「隨身，穿著中」）
  list: (ctx) => …,
}]
```

### 4. 存取

- 容器可存取：沒有 `location`，或 `location === ctx.state.locationId`。
- 物品可存取：它的容器可存取。
- 「這裡」：`move_item`、`create_item` 的目標寫「這裡」（或「這裡」「地上」這類，照參數說明）時，用目前地點的容器 `here:<地點 id>`（名稱是地點名稱；沒有就在 resolve 裡先發 `container_created`）。

### 5. 指令

物品的參照（`item` 參數）：先比 id，再用 `ctx.entities.find('item', ref)`；找到好幾件時取可存取的第一件；找不到 → 拒絕「沒有這個東西」。容器的參照：id、名稱、「隨身」、「這裡」。

| 指令 | 層 | 來源 | 參數（說明就是提示詞） | 驗證 | 結果 |
|---|---|---|---|---|---|
| `create_item` | 3 | intent、extraction、system、director | `name`「物品名稱（例：客人留下的打火機）」、`kind`「衣物／消耗品／其他」、`description`「一句描述」、`wear`「衣物才寫：穿在哪裡（照『穿著部位』）」、`style`「衣物的風格（清單）」、`quantity`「數量（省略：1）」、`price`「大約值多少錢（元；照正文與主角的處境估，不要憑空出現名貴的東西）」、`from`「從哪裡來」、`to`「放到哪裡（容器 id 或名稱；省略：隨身）」 | `ctx.entities.check('item', params)`；名稱或別名符合目錄 → 用目錄定義（`def`），目錄有 `SAFE_COMPONENTS` 以外的組件 → 拒絕「〈名稱〉要由對應的系統取得」；`to` 是認得的容器 | `item_created`。敘事物品的組件：`kind` 衣物 → `{ wearable: { slot: wear, style } }`；消耗品 → `{ consumable: {} }`（效果由正文與萃取記）。目錄物品的組件不寫進實例 |
| `use_item` | 1 | 預設 | `item`、`quantity`「用幾個（省略：1）」 | 有 `consumable` 組件，否則拒絕「〈名稱〉不能使用」；數量夾到擁有的；合理性：可存取，否則「〈名稱〉不在身邊」 | `item_used`；目錄的效果 × 數量：有 `body` 模組時送 `modify_stamina`、`modify_stress`（reason「用了〈名稱〉」） |
| `move_item` | 1 | 預設 | `item`、`to`「放到哪裡（容器 id、名稱、隨身、這裡）」 | 容器認得；已經在那裡 → 拒絕「已經在那裡」；合理性：物品與目標都可存取 | `item_moved` |
| `discard_item` | 1 | 預設 | `item`、`quantity` | 合理性：可存取 | `item_removed`（reason `discarded`） |
| `give_item` | 1 | 預設 | `item`、`to`「送給誰（人物 id 或名字）」、`quantity` | 人物認得、不是主角；合理性：可存取 | `item_given`（物品離開主角） |
| `mark_item` | 2 | intent、extraction、system、director | `item`、`mark`「濕了／髒了／破了……（照『標記』）」、`note`「一句說明（例：被雨淋濕、沾了酒漬）」 | 物品存在 | `item_marked`（同種類的取代） |
| `clear_item_mark` | 2 | 同上 | `item`、`mark` | 物品有這個標記 | `item_mark_cleared` |

- 每個指令寫 `label`（「新物品」「使用」「移動物品」「丟掉」「送人」「物品的狀況」「物品恢復」）。

### 6. 事件

| 事件 | payload | 摘要 | 撤銷 |
|---|---|---|---|
| `container_created` | `{ container }` | — | — |
| `item_created` | `{ item }` | `新物品：客人留下的打火機`（數量 > 1 加「×3」） | `item_removed { id, item, reason: 'undo' }` |
| `item_used` | `{ id, quantity, item }` | `用了止痛藥` | `item_restored { item }`（效果的後續指令不撤銷） |
| `item_moved` | `{ id, from, to }` | `白色襯衫放到合租房的衣櫃` | 反向 `item_moved` |
| `item_removed` | `{ id, quantity?, item, reason }` | `丟掉了舊雨傘`（`reason: 'undo'` 不寫） | `item_restored { item }` |
| `item_given` | `{ id, to, quantity?, item }` | `把巧克力送給周以寧` | `item_restored { item }` |
| `item_restored` | `{ item }` | — | — |
| `item_marked` | `{ id, mark, previous? }` | `白色襯衫濕了（被雨淋濕）` | `item_mark_cleared { id, kind, restore: previous }` |
| `item_mark_cleared` | `{ id, kind, restore? }` | `白色襯衫洗乾淨了`（用 `cleared`） | `item_marked { id, mark: 原本的 }` |
| `item_mark_expired` | `{ id, kind }` | `白色襯衫乾了` | 不能 |

- reducer：`item_used`、`item_removed`、`item_given` 減數量，到 0 移除；`item_restored` 放回快照（同 id 的取代）。
- tick `inventory.marks`（`on_time_advance`）：`until` ≤ 現在的標記 → `item_mark_expired`。

### 7. 給 AI 的內容

- prompt 片段 `inventory.carried`（`state`，`tasks: ['narration']`，`order: 35`）：「隨身：手機、錢包、止痛藥 ×2」；收集到 `hideInCarried` 的物品不列（穿在身上的由衣櫃寫）。沒有東西時不注入。
- prompt 片段 `inventory.ids`（`tasks: ['intent', 'extraction']`）：
  ```
  隨身與這裡的物品：[it12] 止痛藥 ×2（隨身）、[it0_3] 白色襯衫（合租房的衣櫃，髒了）
  容器：[carried] 隨身、[home_closet] 合租房的衣櫃（在這裡）
  標記：濕了、髒了、破了
  ```
- 萃取提示（`segment: 'events'`）：「正文裡主角拿到新東西用 create_item（目錄裡有的寫一樣的名稱；價格照正文與處境估）；用掉、丟掉、送人、放到別處用 use_item、discard_item、give_item、move_item；東西被弄濕、弄髒、弄破用 mark_item。門禁卡、證件、合約這類東西不要用 create_item。」

### 8. 介面

- 面板 `inventory.items`（標題「物品」、`icon: 'backpack'`、`toolbar: true`、`order: 40`）：
  - 節「隨身」：每件一列（text 名稱與數量、sub 標記與收集到的附註）；按鈕：有 `consumable` 的「使用」→ `use_item`；不是 `hideInCarried` 的「丟掉」→ `discard_item`；這裡有別的可存取容器時「放進〈容器〉」→ `move_item`（每個容器一個按鈕，最多 3 個）。
  - 節「〈這裡的容器名稱〉」（每個可存取、有東西的非隨身容器一節）：每件一列，按鈕「拿出來」→ `move_item { to: 'carried' }`。
  - 節「別處」（`collapsed`）：不可存取的物品（`muted`，sub 是容器名稱）。
- 狀態欄：不加群組（衣櫃有形象、物品在面板）。

### 9. 查詢與貢獻點

- 查詢：`items` → 複本；`item(id)` → 複本或 null；`containers` → 複本；`accessible(itemId)`、`containerAccessible(containerId)` → boolean；`components(itemId)` → 合起來的組件或 null；`marks(itemId)` → `{ kind, name, note?, washable }[]`；`here` → 目前可存取的容器；`find(ref)` → 物品 id 或 null（照 §5 的參照規則）。
- 收集 `itemStatus`（本模組是收集者；檔頭寫明形狀）：參數 `itemId`；值 `{ text: string; hideInCarried?: boolean }`。用在名單的 hint、prompt、面板。

## 驗收測試

`engine/tests/pending/M3-inventory.test.ts`（測試自己帶資料）：

- 開局的容器與物品（目錄的名稱）；正文的 prompt 有隨身物品。
- `create_item`：敘事物品、符合目錄時用目錄定義、價格沒有上限（負的夾到 0）、會改變規則的目錄物品拒絕、撤銷。
- `use_item`：數量減少、用完移除、不是消耗品拒絕。
- `move_item`：去別的地點之後，意圖解析放回家裡的衣櫃被擋（不在身邊）、萃取照記；「這裡」建立地點的容器。
- `give_item`：送給在場的人物、送給不認得的人拒絕。
- 標記：濕了 3 小時後乾、髒了不會自己消失、清掉。
- L3：萃取的名單與 `ctx.entities.find('item', …)`。
- `itemStatus` 收集：附註進名單、`hideInCarried` 不在隨身的 prompt 重複。
- 重播一致。
