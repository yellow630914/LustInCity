# M6-shop

- 交給：lic-feature（題材模組）
- 目標：商店：世界包的店（實體店、網路商店）；敘事地點的「在這裡購物」（按鈕開清單、那一輪的正文寫商品、萃取記下、之後固定）；買東西（標價、錢、在不在、營業、大額要確認）；網購配送（待收包裹）；正文議價（判定）；購物面板；功能標籤。
- 設計書出處：05 章 §2（物品、`create_item`）、§6（商店；§6.1.1 是 2026-12-17 的使用者決定）；04 章 §6.5（標籤與功能）；06 章 §2（付款）；01 章 §3.6（大額交易）；`dev/adr/0045-M6手機與商店的模組設計取捨.md` §5–§8；`dev/work/M6-overview.md` §3.2、決定 D7–D11
- 層：題材（`engine/src/modules/common/shop/`）
- 前置：M6-support（`economy.canPay`、`economy.majorAmount`）。不用 M6-core 的掛點。
- 可以改的路徑：
  - `engine/src/modules/common/shop/**`（新）
  - `engine/tests/`（把 `engine/tests/pending/M6-shop.test.ts` 移到 `engine/tests/M6-shop.test.ts`）
  - `dev/invariants.md`（INV-76、77、78 完成時移到上表；INV-57 的「測試」欄補 `tests/M6-shop.test.ts`）
- 可以用的介面：`kernel/index.ts`；查詢 `core.space.find`、`core.space.tags`、`core.space.ancestors`、`core.space.children`、`economy.canPay`、`economy.majorAmount`、`economy.format`、`inventory.containers`、`hours.isOpen`（可選）、`housing.homes`（可選）、`relations.get`（可選）；後續指令 `charge`、`create_item`、`add_container`、`adjust_relation`。
- 不可以做的事：
  - 不 import 其他模組；不改 `modules/common/index.ts`。
  - 不用 `create_shop`、`shop_created`、`shop_removed`、實體種類 `shop`（測試模組 `shopFixture` 的名稱；ADR 0045 §5）。店不是實體種類。
  - 不做庫存數量與補貨、收購、二手、試穿、尺寸落差、退貨、場景模式 `shopping`（ADR 0045 §5、§7）。
  - 不自己扣錢、不自己建物品：一律用後續指令（`charge`、`create_item`、`add_container`）。
  - `open_shop` 的驗證不讀地點標籤（INV-56）；標籤只用在按鈕的顯示條件。
- 驗收測試：`engine/tests/pending/M6-shop.test.ts` 全部通過；`npm test`、`npm run typecheck` 不變紅。
- 完成時回報：改了哪些檔、測試結果、和這張單不一樣的地方。

## 1. 資料

```typescript
/** world.modules.shop */
export interface ShopData {
  /** 世界包的店：店 id → 定義 */
  shops?: Record<string, ShopDef>
  /** 「在這裡購物」出現在合併後的標籤有這些字的地點（預設 ['商店']） */
  openTags?: string[]
  /** 按鈕開的清單最多幾樣（1–30，預設 12） */
  maxGoods?: number
  /** 議價（05 §6.4）：基礎機率（0–1，預設 0.4）、成功的倍率（0.5–1，預設 0.85）、下限（0.5–1，預設 0.7；成功時的倍率是 max(下限, 倍率)，
   *  資料把倍率寫得比下限低時照下限）、冷卻小時（1–720，預設 24；也是成功倍率的有效時間）、失敗時店主的好感變化（−20–0，預設 −2） */
  haggle?: { chance?: number; multiplier?: number; min?: number; cooldownHours?: number; failAffinity?: number }
  /** 網購：預設送達小時（1–720，預設 24）、送到哪個地點（省略：最新的住處，沒有住處時隨身）、容器名稱（預設「待收包裹」） */
  delivery?: { hours?: number; pickup?: string; container?: string }
}

export interface ShopDef {
  name: string
  /** 實體店的地點 id；省略＝網路商店（隨時可以買、配送） */
  location?: string
  /** 店主（人物 id）：議價看好感、失敗扣好感 */
  owner?: string
  goods: Goods[]
  /** 網路商店的送達小時（省略：delivery.hours） */
  deliveryHours?: number
}

export interface Goods {
  name: string
  /** 單價（元，正整數） */
  price: number
  kind?: '衣物' | '消耗品' | '其他'
  description?: string
  /** 衣物：穿在哪裡、風格（照 create_item 的參數） */
  wear?: string
  style?: string[]
}
```

`checkData`（每一條問題寫出店 id 與欄位）：`name` 非空；`location` 是世界包的地點；`owner` 是世界包的人物；`goods` 非空、名稱在一家店裡不重複、`price` 是 1–10,000,000 的整數、`kind` 是三種之一；`openTags` 是非空字串；`maxGoods`、`haggle`、`delivery` 的範圍照上面的註解；`delivery.pickup` 是世界包的地點。

## 2. 狀態、店的識別、查詢

```typescript
export interface ShopState {
  /** 按鈕開的清單：地點 id → 清單（INV-76） */
  opened: Record<string, { name: string; goods: Goods[]; turn: number }>
  /** 網購的訂單（送達前） */
  orders: Order[]
  /** 議價：店 id → 成功的倍率（失敗時沒有）、倍率有效到、上次議價的時間 */
  deals: Record<string, { multiplier?: number; until: GameTime; at: GameTime }>
}

export interface Order {
  id: string
  shop: string
  goods: Goods & { quantity: number; unit: number }
  total: number
  at: GameTime
  due: GameTime
}
```

- 店 id：世界包的店用資料的鍵；按鈕開的清單是 `place:<地點 id>`，名稱是開的時候的地點名稱。
- 這裡的店：世界包的實體店 `location` 等於目前地點的，加上 `opened[目前地點]`（依資料順序，按鈕開的在後）。
- 找店（`shop` 參數）：店 id → 這裡的店的名稱（`nameKey` 相同）→ 網路商店的名稱；恰好一家才算。省略時：這裡的店裡有賣那樣商品的恰好一家（`buy`）、這裡恰好一家店（`haggle`）。網路商店一定要寫 `shop`（意圖解析的提示詞寫）。
- 找商品：名稱相同 → `nameKey` 相同 → 名稱包含（恰好一樣）。
- 現在的單價：`max(1, round(price × 倍率))`；倍率是 `deals[店].multiplier`（有、而且 `until` 在現在之後），否則 1。
- 「N 折」的寫法（事實、面板、prompt、事件摘要共用一個小工具）：`round(倍率 × 100)`，個位是 0 時去掉（0.85 →「85 折」、0.7 →「7 折」、0.9 →「9 折」）。
- 有商品清單的地方：世界包的實體店的 `location`，加上 `opened` 裡有商品的地點（空的清單不算）。上層＝`core.space.ancestors(這裡)`；底下＝其他有清單的地方 `p` 之中 `core.space.within(p, 這裡)` 是 `true` 的。

| 查詢 | 回傳 |
|---|---|
| `shop.here()` | 這裡的店 id |
| `shop.online()` | 網路商店的 id |
| `shop.get(id)` | `{ id, name, location?, online, owner?, goods: (Goods & { unit })[], deal? }` 或 `null`（複本） |
| `shop.orders()` | 訂單（複本） |

## 3. 指令

| 指令 | 層 | 來源 | 參數 | 說明 |
|---|---|---|---|---|
| `open_shop` | L1 | `['ui']` | `place`（省略：目前地點） | `label` 在這裡購物 |
| `stock_goods` | L2 | `['extraction']` | `name`、`price`、`kind`、`description`、`wear`、`style` | `label` 商品 |
| `buy` | L1 | `['ui', 'intent']` | `shop`、`item`、`quantity` | `label` 買 |
| `haggle` | L1 | `['intent']`，`judged` | `shop` | `label` 議價 |

### 3.1 `open_shop`（INV-57、INV-76）

- `validate`：地點用 `core.space.find`（沒有 →「沒有〈地點〉這個地方」）；那裡有世界包的實體店 →「這裡已經有店了」；`opened` 那裡有商品 →「這裡的商品清單已經有了」。**不讀標籤、不看上下層。**
- `resolve`：`shop_opened { place, name: 地點名稱 }`（已經有空的清單時換成新的、`turn` 是這一輪）；事實「在〈地點〉看看有什麼賣」；鉤子「主角在〈地點〉逛：這一段寫出這裡賣的東西與價格（5–10 樣，照地點的描述與檔次，價格寫清楚）」。

### 3.2 `stock_goods`

- `validate`：`opened[目前地點]` 存在而且 `turn` 是這一輪（不是 →「只在剛開始逛這家店的那一輪記商品」）；`name` 非空（截到 30 字）；`price` 是正數（四捨五入成整數；不是正數 →「價格要是正整數（元）」；上限 10,000,000）；同名（`nameKey`）→「已經有〈名稱〉」；已經 `maxGoods` 樣 →「商品已經記滿 N 樣」；`kind` 不是三種之一時拿掉。
- `resolve`：`goods_stocked { place, goods }`。萃取送的可以撤銷（`goods_removed`）。
- 萃取的狀態片段（§7）只在開店的那一輪出現，所以平常萃取看不到這個用法。

### 3.3 `buy`（INV-77）

- `validate`：找店、找商品（§2；找不到 →「這裡沒有賣東西的店」「〈店〉沒有賣〈商品〉」「要寫哪一家店」）；`quantity` 省略是 1，四捨五入，1–99 之外 →「數量要是 1–99」；總額 `unit × quantity` 用 `economy.canPay` 檢查（有理由就拒絕，理由照抄）。
- `plausibility`（實體店）：目前地點不是店的地點 →「要在〈地點〉才能買」；`hours.isOpen(地點)` 是 `false` →「〈店〉現在沒開」（沒有載入 hours 時不檢查）。網路商店不檢查。
- `confirm`：總額 ≥ `economy.majorAmount()`（不是 `null` 時）→ `{ title: '買〈商品〉', summary: '在〈店〉買〈商品〉×N：〈總額〉', consequences: ['花 〈總額〉'] }`（金額用 `economy.format`）。
- `resolve`：
  - 一律 `dispatch('charge', { amount: 總額, what: '〈商品〉×N', category: '購物', to: 店名 })`。
  - 實體店：`dispatch('create_item', { name, kind, description, wear, style, quantity, price: unit, from: 店名 })`（有值的才放）；事實「在〈店〉買了〈商品〉×N（〈總額〉）」。
  - 網路商店：`order_placed { order }`（`id` 是 `ord` ＋ `ctx.state.nextSeq`；`due` 是現在 ＋ 送達小時 × 60，不擲骰）；事實「在〈店〉下單〈商品〉×N（〈總額〉），預計〈時間〉送到」。

### 3.4 `haggle`（INV-78）

- `validate`：找店（同上，網路商店 →「網路商店不能議價」）；冷卻：`deals[店].at + cooldownHours × 60` 在現在之後 →「〈店〉剛議過價（〈時間〉之後再試）」。
- `plausibility`：同 `buy` 的實體店（在那裡、營業中）。
- `resolve`：機率 `p = clamp(chance + (店主 ? relations.get(店主).affinity / 200 : 0), 0, 1)`；`ctx.rng.chance(p)`：
  - 成功：倍率 `max(min, multiplier)`；`price_haggled { shop, success: true, multiplier, until: 現在 + cooldownHours × 60, at: 現在 }`；事實「〈店〉答應打 〈N〉 折（〈時間〉前有效）」（「N 折」見 §2）。
  - 失敗：`price_haggled { shop, success: false, until: 現在, at: 現在 }`；事實「〈店〉不肯降價」；有店主、`failAffinity` 不是 0、而且有 relations 時 `dispatch('adjust_relation', { npc: 店主, affinity: failAffinity, reason: '議價' })`。
- 判定的行動：萃取送來被拒絕（沒有 `recordAs`）。正文不得寫出判定以外的折扣（§7 的提示詞）。

## 4. tick：送達（`hour`）

`orders` 裡 `due` ≤ 現在的，依 `due`：

1. 送到哪：`delivery.pickup` → `housing.homes()` 的最後一個（可選查詢）→ 隨身。
2. 有地點時容器 id 是 `parcels:<地點 id>`；`inventory.containers()` 裡沒有 → `dispatch('add_container', { id, name: delivery.container ?? '待收包裹', kind: 'parcel', location: 地點 })`。
3. `dispatch('create_item', { …商品, quantity, price: unit, from: 店名, to: 容器 id（隨身時省略） })`。
4. `parcel_arrived { order: id, place }`（reducer 從 `orders` 拿掉）；事實「〈店〉的包裹送到了〈地點〉（〈商品〉×N）」（隨身時「送到了」）。

## 5. 事件

| 事件 | payload | 摘要 | 撤銷 |
|---|---|---|---|
| `shop_opened` | `{ place, name }` | 「在〈地點〉建立了商品清單」 | 不能（介面） |
| `goods_stocked` | `{ place, goods }` | 「〈店〉：〈商品〉 〈價格〉」 | `goods_removed` |
| `goods_removed` | `{ place, name }` | 不顯示 | — |
| `order_placed` | `{ order }` | 「網購：〈商品〉×N（〈總額〉）」 | 不能 |
| `parcel_arrived` | `{ order, place }` | 「包裹送到：〈商品〉×N」 | 不能 |
| `price_haggled` | `{ shop, success, multiplier?, until, at }` | 成功「〈店〉議價成功：〈N〉 折」、失敗「〈店〉議價沒成功」 | 不能 |

## 6. 動作、面板、貢獻

- 動作 `shop.open`：`label` 在這裡購物、`command` `open_shop`、`icon: 'cart'`；`when`：這裡沒有世界包的實體店、`opened[這裡]` 沒有商品、而且 `core.space.tags(這裡)` 有 `openTags` 的任何一個；`hint`（「有商品清單的地方」見 §2）：上層有清單時「上層「〈名稱〉」已有商品清單（照樣可以建）」（名稱：最近的一層的店名；世界包的店用店名、按鈕開的用清單的名稱）；底下有清單時「底下有 N 個地方有商品清單（照樣可以建）」（N 是地點數）；兩種都有時兩句用「；」接起來；都沒有時 `null`。
- 貢獻 `placeFeatures(locId)`：世界包的實體店在那裡、或 `opened[locId]` 存在 → `['shop']`（世界包 `core.space.featureTags.shop` 換成「商店」標籤，INV-57）。
- 分頁：宣告 `{ id: 'shopping', title: '購物', icon: 'cart', order: 32 }`。
- 面板 `shop.here`（分頁 `shopping`、`icon: 'store'`、`order` 10、`title` 這裡的店；`when`：這裡有店）：每家一節，`note` 是「營業中」或「沒開」（有 hours 時）、有效的議價「議價：〈N〉 折（到〈時間〉）」；每樣商品一列（`label` 名稱、`text` 現在的單價、`sub` 描述），按鈕「買」（`buy { shop, item: 名稱 }`，一次一個）；按鈕開的空清單只有一列「還沒有記下商品：再按一次「在這裡購物」」。
- 面板 `shop.online`（分頁 `shopping`、`icon: 'cart'`、`order` 20、`title` 網購；`when`：有網路商店或有訂單）：每家網路商店一節（按鈕「下單」，`buy { shop, item }`）；有訂單時一節「配送中」（每筆：商品、數量、預計送達時間）。魔都迷途用 `tabs.assign` 放進手機（M6-stage-data）。

## 7. prompt

- 狀態片段 `shop.state`（`placement: 'state'`、`tasks: ['narration', 'intent']`）：
  - 這裡有店時：「這裡的店：〈店名〉（營業中／沒開）——〈商品〉 〈單價〉、……」（每家最多 12 樣）；有效的議價：「〈店〉打 〈N〉 折（到〈時間〉）」。
  - 正文另外加一句：「價格照「這裡的店」；折扣只照判定摘要寫，不要自己給折扣。」
  - 意圖解析另外加：「玩家說要買這裡賣的東西 → buy（item 照「這裡的店」的名稱、quantity 照玩家說的）；網購要寫 shop（網路商店：〈名稱〉、……）。玩家跟老闆殺價、說自己是熟客要便宜 → haggle（結果由遊戲判定）。」（有網路商店時列名稱）
  - 有訂單時（兩個任務都放）：「網購配送中：〈商品〉（預計〈時間〉送到）」。
  - 都沒有時 `null`。
- 萃取的狀態片段 `shop.stocking`（`tasks: ['extraction']`）：只在 `opened[目前地點].turn` 是這一輪時：「主角這一輪在〈地點〉逛：正文寫到的每樣商品送一個 stock_goods（name、price 元、kind、一句 description），最多 N 樣，價格照正文」。

## 驗收（`engine/tests/pending/M6-shop.test.ts`）

- 資料：測試資料沒有問題；壞資料的問題寫出店 id。
- 世界包的實體店：這裡的店、面板（買的按鈕）、功能標籤「商店」；`buy`（介面、意圖解析的數量）→ 扣錢、物品；不在那裡、沒開、錢不夠、沒有這樣商品、萃取送的 → 被拒絕。
- 大額：總額 ≥ 3000 時意圖解析標 `ask` → 確認卡；低於門檻照常執行；介面直接執行。
- 網購：哪裡都能買、扣錢、訂單；送達前沒有物品；時間到 → 待收包裹（容器在送達地點）＋物品；沒有送達地點時隨身。
- 「在這裡購物」：只在標籤符合、沒有清單的地方出現；按下去 → 鉤子、萃取記下商品（那一輪限定、上限、同名）；之後按鈕消失、可以買；萃取漏了（空的清單）按鈕還在、面板有提示、可以再開；意圖解析與萃取送 `open_shop` 被拒絕，介面送的不看標籤；上層或下層有清單不擋（提示），沒有時沒有提示。
- 議價：機率 1 → 打折後的價格、買的時候照折扣扣錢；冷卻；過期恢復原價；倍率照下限；機率 0 → 失敗、店主好感 −2；萃取、介面、網路商店、不在那裡被拒絕。
- 存讀檔、每個分支都能重播。

## 修正批（2026-12-22，M6 白箱之後；使用者決定照建議）

依據：`dev/reviews/whitebox-2026-12-21-M6.md`、`dev/bugs/2026-12-21-M6-WB-01.md`。設計書已同步（05 章 §6.1「店的識別」、§6.1.1、§6.5）。和上面各節不一致時以這一節為準。

| 項目 | 改成 |
|---|---|
| M6-WB-01 意圖解析把地點 id 填進 `shop`，打字的購買與議價全被拒絕 | §2 的「找店」改成：店 id → **地點**（`core.space.find` 的 id、名稱、別名；那個地點本身的實體店優先，沒有就看它底下的地點）＝那裡的店 → 這裡的店的名稱 → 網路商店的名稱；恰好一家才算，好幾家時拒絕（不猜） |
| 意圖解析看不到店的 id | `shop.state.intent` 的「這裡的店」帶店的 id（`這裡的店：雅序精品店〔shop_boutique〕……`）、網路商店也帶 id；說明改成「實體店不寫 shop（就是所在的店，shop 不是地點 id）；網購才寫 shop」。正文的片段不帶 id。`buy`、`haggle` 的 `shop` 參數說明加「不要填地點 id」 |
| `stock_goods` 帶小數（¥19.9 → ¥20，和正文差一角）、正文列了整條街約 25 個價格 | `shop.stocking`：「price 寫整數元（正文有角、分的先四捨五入），每樣只寫一個價格」；`open_shop` 的鉤子：「價格寫整數元，每樣只寫一個價格，不要列整條街」。引擎照舊四捨五入 |
| 被拒絕的購買與議價，正文自己編原因（POS 故障、店規） | 先觀察（修好 WB-01 之後再看常不常見；05 章待確認 8） |

測試：`engine/tests/M6-shop.test.ts` 補「`shop` 填地點 id／名稱＝那裡唯一的店」「好幾家時拒絕」與提示詞的斷言；`ui/tests/e2e/wb-m6-bugs.spec.ts` 的 M6-WB-01 拿掉 `test.fail`。
