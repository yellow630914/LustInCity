# M3-wardrobe

- 交給：lic-feature
- 目標：衣櫃：分層穿著、額外服飾、凌亂、套裝預設、外觀衍生（自動注入正文的 prompt）、服裝規範、洗衣。寫成題材模組 `wardrobe`（依賴 `inventory`）。附錄 C 階段 3 的驗證「換上『上班裝』後外觀描述自動注入 prompt」。
- 設計書出處：05 章 §4（§4.3 改成標記，決定 D1）、§5（不算 `tidiness`、`attractiveness`，決定 D2）；03 章 §2（appearance 群組）、§7；附錄 A「服裝規範」；`dev/adr/0031-M3生活基盤的模組設計取捨.md` §1–3、§13；`dev/work/M3-overview.md` §3.4
- 層：題材模組（`engine/src/modules/common/wardrobe/`）
- 前置：`M3-core`、`M3-inventory`（以它提交後回報的查詢與事件名稱為準）
- 可以改的路徑：
  - `engine/src/modules/common/wardrobe/`（新資料夾）
  - `engine/tests/M3-wardrobe.test.ts`（把 `engine/tests/pending/M3-wardrobe.test.ts` 移過來）
- 可以用的介面：kernel 公開入口；`inventory` 的查詢（`inventory.item`、`items`、`accessible`、`containerAccessible`、`components`、`marks`、`find`、`containers`）、指令（`move_item`、`clear_item_mark`）、事件（`item_removed`、`item_given`、`item_moved`）；`ctx.gather('appearance')`；地點動作（`actions`，範例 `energyFixture`）
- 不可以做的事：
  - 不 import `inventory` 或別的模組（只用查詢、後續指令、訂閱）；不直接改 `inventory` 的狀態。
  - **不改 `engine/src/modules/common/index.ts`**；不改 kernel、pipeline、ui、世界包資料。
  - 額外服飾不限筆數（「一般不超過 8 件」寫在參數說明）；不做保暖、尺寸（決定 D17）。
- 驗收測試：`engine/tests/pending/M3-wardrobe.test.ts` 全部通過（移到 `engine/tests/`）；`npm test`、`npm run typecheck` 不變紅。
- 完成時回報：改了哪些檔、測試結果、和這張單不一樣的地方。

## 要做的事

入口：`engine/src/modules/common/wardrobe/index.ts` 匯出 `wardrobeModule`（`GameModule<WardrobeState>`）、`WARDROBE_ID` 與本單列出的型別；驗收測試從這裡 import。

### 1. 型別與狀態

```typescript
export const WARDROBE_ID = 'wardrobe'

export interface WornEntry {
  item: string
  /** 佔用的部位（含 occupies 展開的，例：洋裝 → dress、top、bottom） */
  slots: string[]
  /** 穿上前所在的容器（脫下時放回去，還能存取的話） */
  from?: string
}

export interface ExtraWear {
  /** 'ex' + 事件序號 */
  id: string
  /** 「綁在左手腕的紅緞帶」 */
  label: string
  /** 「左手腕」「鎖骨下方」 */
  position: string
  /** skin：貼膚；under：衣物內（旁人看不到）；over：衣物外 */
  layer: 'skin' | 'under' | 'over'
  item?: string
  style?: string[]
  exposureDelta?: number
  identifying?: string
  until?: GameTime
}

export interface OutfitPreset { id: string; name: string; items: string[]; extras?: Omit<ExtraWear, 'id' | 'until'>[] }

export interface WardrobeState {
  worn: WornEntry[]
  extras: ExtraWear[]
  /** 衣著凌亂（一句話）；整理後清掉 */
  disarray?: string
  presets: OutfitPreset[]
}
```

- 穿在身上的物品一律在隨身容器（ADR 0031 §2，M3-INV-3）：換上時送 `move_item { to: 'carried' }`，脫下時送回 `from`（`inventory.containerAccessible(from)` 而且不是隨身時）。
- 同一個部位最多一件（M3-INV-3）。

### 2. 世界資料（`world.modules.wardrobe`）與開局（`world.start.modules.wardrobe`）

```typescript
interface SlotDef {
  id: string
  name: string
  aliases?: string[]
  /** 層：大的在外 */
  layer: number
  /** 被哪些部位遮住（那些部位有穿東西時，這個部位看不到） */
  coveredBy?: string[]
  /** 穿這個部位時也佔用哪些部位（洋裝 → ['top', 'bottom']） */
  occupies?: string[]
  /** 這個部位沒穿東西時的暴露度（加總；全部沒穿 = 100） */
  bare?: number
  /** 這個部位的衣物沒寫正式度時用的預設；沒有的部位（飾品）不算進正式度 */
  formality?: number
}
interface DressCode { id: string; text: string; check?: { formalityMin?: number; exposureMax?: number }; locations?: string[] }
interface WardrobeData {
  slots: SlotDef[]
  minutes: { single: number; outfit: number; tidy: number; wash: number }
  /** 可以洗衣服的地點 id */
  laundry: string[]
  dressCodes: DressCode[]
}
interface WardrobeStart { worn?: string[]; extras?: Omit<ExtraWear, 'id'>[]; presets?: { id?: string; name: string; items: string[] }[] }
```

預設（資料缺的時候）：
- `slots`：05 §4.1 的部位——`underwear_top` 內衣（層 0，`coveredBy: ['top', 'dress']`，bare 10）、`underwear_bottom` 內褲（層 0，`coveredBy: ['bottom', 'dress']`，bare 10）、`top` 上衣（層 1，bare 30，正式度 30）、`bottom` 下身（層 1，bare 30，正式度 30）、`dress` 洋裝（層 1，`occupies: ['top', 'bottom']`，正式度 40）、`outerwear` 外套（層 2，正式度 40）、`legwear` 襪子（層 1）、`shoes` 鞋（層 1，bare 5，正式度 30）、`accessory_head` 頭飾、`accessory_neck` 頸飾、`accessory_ear` 耳飾、`accessory_hand` 手飾、`accessory_waist` 腰飾、`accessory_ankle` 腳飾、`bag` 包（層 3）。bare 合計不到 100 時，暴露度照算（資料決定）。
- `minutes { single: 2, outfit: 10, tidy: 5, wash: 60 }`（05 §4.2）、`laundry []`、`dressCodes []`。
- 開局：沒有穿著、沒有套裝。開局 `presets` 沒有 `id` 時用 `'pre0_' + 順序`。

`checkData(world)`：部位 id 不重複、`coveredBy`、`occupies` 指到存在的部位；服裝規範的 id 不重複、文字非空；開局穿著與套裝的物品 id 在 `world.start.modules.inventory.items` 裡（讀資料，不是讀狀態），而且穿著的物品在 `carried` 容器、有 `wearable`（目錄的或開局給的）。

### 3. 部位的解析

物品的 `wearable.slot`（字串或清單；敘事物品是 AI 寫的文字）→ 依部位的 id、名稱、別名比對（`foldText` 正規化）→ 部位 id；再加上每個部位的 `occupies`。解析不了 → 這件不能穿（拒絕「不知道〈名稱〉穿在哪裡」）。

### 4. 外觀（衍生，不存；查詢 `wardrobe.appearance`）

```typescript
export interface Appearance {
  /** 可見的穿著，由外而內（層大的在前，同層照部位的順序），每件「名稱（標記）」，用「、」接 */
  outfit: string
  /** 看不到的穿著與額外服飾（只給 AI），沒有時空字串 */
  hidden: string
  /** 可見的額外服飾：「紅緞帶（左手腕）」 */
  extras: string[]
  disarray?: string
  /** 貢獻點 appearance 收來、不是 hidden 的 */
  looks: string[]
  /** 貢獻點 appearance 收來、hidden 的 */
  hiddenLooks: string[]
  styleTags: string[]
  /** 0–100 */
  exposure: number
  /** 0–100 */
  formality: number
  /** 顯眼的：可見衣物的標記（「白色襯衫濕了」）、凌亂 */
  notable: string[]
  /** 可辨識的：可見衣物與額外服飾的 identifying */
  identifiers: string[]
  /** 給正文的一段：「穿著：…；配戴：…；衣著：…；看起來：…」（沒有的不寫） */
  text: string
}
```

- 可見：穿著的某一件，它佔用的部位裡至少有一個沒有被遮住（`coveredBy` 的部位都沒穿東西）。額外服飾：`under` 看不到，其他看得到。
- 標記：`inventory.marks(itemId)` 的 `name` 接在名稱後面：`白色襯衫（濕了）`。
- 暴露度 = clamp(Σ 沒穿東西的部位的 `bare` + Σ 穿著物品的 `wearable.exposure` + Σ 可見額外服飾的 `exposureDelta`, 0, 100)。
- 正式度 = 可見、主要部位（部位有 `formality` 預設的）的衣物的 `wearable.formality ?? 部位的 formality` 的平均（四捨五入）；沒有時 0。
- 風格 = 穿著物品與額外服飾的 `style` 聯集（依出現順序）。
- 什麼都沒穿：`outfit` 是「沒有穿衣服」。
- 收集 `ctx.gather<{ text: string; hidden?: boolean }>('appearance')`（本模組是收集者；檔頭寫明形狀；形狀不對的略過）。

### 5. 指令

| 指令 | 層 | 來源 | 參數（說明就是提示詞） | 驗證 | 結果 |
|---|---|---|---|---|---|
| `equip` | 1 | 預設（判定；萃取用 `recordAs` → `wear`） | `item`「衣物的 id 或名稱」 | 物品存在（`inventory.find`）、有 `wearable`、部位解析得了；已經穿著 → 拒絕「已經穿著〈名稱〉」；合理性：`inventory.accessible`，否則「〈名稱〉不在身邊（在〈容器名稱〉）」 | `outfit_changed { on, off }`（off = 佔用部位衝突的）；`time_advanced { minutes: single }`；後續指令：搬到隨身、脫下的放回 `from`；事實「換上了白色襯衫」 |
| `unequip` | 1 | 預設（判定；`recordAs` → `take_off`） | `item`「衣物的 id 或名稱」或 `slot`「部位」 | 有穿著 | `outfit_changed { off }`、`time_advanced { single }`、放回 `from`；事實「脫下了外套」 |
| `equip_outfit` | 1 | 預設（判定；`recordAs` → `wear { preset }`） | `preset`「套裝的 id 或名稱」 | 套裝存在；一件都穿不上 → 拒絕「〈套裝〉一件都不在身邊」 | 可存取、還在的物品換上（已經穿著的不動），衝突的脫下；清掉凌亂；`time_advanced { outfit }`；事實「換上了上班裝（白色襯衫、黑色窄裙、低跟鞋）」；有缺的另一條事實「上班裝少了：黑色窄裙（在合租房的衣櫃）」 |
| `wear` | 2 | extraction | `item` 或 `preset` | 物品存在、能穿；套裝存在 | 同上但**不花時間、不檢查存取**（萃取照正文記錄，ADR 0007）；照樣送搬動的後續指令（連鎖起點是萃取，物品的合理性不擋：ADR 0030、M3-core §9） |
| `take_off` | 2 | extraction | `item` 或 `slot` | 有穿著 | 同 `unequip`，不花時間 |
| `save_outfit_preset` | 1 | ui、intent | `name`「套裝的名稱（例：上班裝）」 | 名稱非空（安全網 40 字）；什麼都沒穿 → 拒絕「沒有穿衣服，記不了」 | `preset_saved`（同名的取代） |
| `delete_outfit_preset` | 1 | ui、intent | `preset` | 存在 | `preset_deleted` |
| `add_extra_wear` | 2 | intent、extraction、system、director | `label`「是什麼（例：綁在左手腕的紅緞帶）」、`position`「在哪裡（例：左手腕）」、`layer`「skin 貼膚／under 衣物內／over 衣物外（省略：over）」、`item`「對應的物品 id（可省略）」、`style`、`exposureDelta`、`identifying`「可以認出身分的（例：公司工作證）」、`hours`「幾小時後消失（彩繪、貼紙；可省略）」 | `label`、`position` 非空（安全網 60、40 字）；`item` 有給時存在；參數說明寫「一般同時不超過 8 件」，程式不限 | `extra_added` |
| `remove_extra_wear` | 1 | 預設 | `extra`「id 或名稱」 | 存在 | `extra_removed` |
| `set_disarray` | 2 | intent、extraction、system、director | `note`「衣著哪裡亂（例：襯衫扣子開了兩顆、頭髮亂了）；整理好了寫空字串」 | 字串（安全網 100 字） | `disarray_set` |
| `tidy_up` | 1 | ui、intent（判定） | — | 沒有凌亂 → 拒絕「衣著已經很整齊」 | `disarray_set { note: '' }`、`time_advanced { tidy }`；事實「整理了衣著」 |
| `wash_clothes` | 1 | ui、intent（判定） | — | 合理性：目前地點在 `laundry`，否則「這裡沒有地方洗衣服」；可存取的物品裡沒有 `washable` 的標記 → 拒絕「沒有要洗的衣服」 | 每件送 `clear_item_mark`；`time_advanced { wash }`；事實「洗了衣服（白色襯衫、T 恤）」 |

- 每個指令寫 `label`（「穿上」「脫下」「換上套裝」「換衣服」「脫衣服」「記下套裝」「刪掉套裝」「配戴」「拿掉配戴」「衣著凌亂」「整理衣著」「洗衣服」）。
- 參數說明裡的「部位」寫法：意圖解析與萃取看得到部位清單（§7 的 ids 片段）。

### 6. 事件

| 事件 | payload | 摘要 | 撤銷 |
|---|---|---|---|
| `outfit_changed` | `{ on: WornEntry[], off: WornEntry[], tidy?, recorded? }` | `換上白色襯衫`／`脫下外套`／`換上上班裝` | 只有 `recorded`（萃取記錄的）可以：反向（on ↔ off） |
| `preset_saved` | `{ preset, replaced? }` | `記下套裝：休假裝` | `preset_deleted`（有 `replaced` 時放回） |
| `preset_deleted` | `{ preset }` | `刪掉套裝：休假裝` | `preset_saved` |
| `extra_added` | `{ extra }` | `配戴：紅緞帶（左手腕）` | `extra_removed` |
| `extra_removed` | `{ extra, reason? }` | `拿掉：紅緞帶` | `extra_added` |
| `extra_expired` | `{ id }` | `手背的貼紙掉了` | 不能 |
| `disarray_set` | `{ note, previous }` | `衣著：襯衫扣子開了兩顆`／`衣著整理好了` | 反向 |

### 7. 訂閱與 tick

- 訂閱 `inventory` 的 `item_removed`、`item_given`：那件穿著 → `outfit_changed { off }`（reason 寫在 payload）；額外服飾的 `item` 是它 → `extra_removed`。
- 訂閱 `item_moved`：那件穿著而且新的容器不是隨身 → `outfit_changed { off }`（例：萃取「她把外套脫下放在椅子上」只送了 `move_item`）。
- tick `wardrobe.extras`（`on_time_advance`）：`until` 到了的額外服飾 → `extra_expired`。

### 8. 給 AI 的內容

- prompt 片段 `wardrobe.look`（`state`，`tasks: ['narration']`，`order: 30`）：
  ```
  主角的模樣：穿著：米色風衣、白色襯衫（濕了）、黑色窄裙、肉色絲襪、低跟鞋；配戴：工作證（胸前）；看起來：宿醉：眼睛浮腫
  （只有你知道、旁人看不到：白色蕾絲內衣、同款內褲）
  這裡的服裝要求：商務正裝，不能穿運動服
  ```
  第二行只有 `hidden` 或 `hiddenLooks` 有東西時寫；第三行只在目前地點有服裝規範時寫。
- prompt 片段 `wardrobe.ids`（`tasks: ['intent', 'extraction']`）：
  ```
  穿著：[it12] 白色襯衫（上衣）、[it13] 黑色窄裙（下身）…
  額外：[ex3] 紅緞帶（左手腕）
  套裝：[pre0_1] 上班裝、[pre0_2] 休假裝
  穿著部位：上衣、下身、洋裝、外套、襪子、鞋、內衣、內褲、頭飾、頸飾、耳飾、手飾、腰飾、腳飾、包
  ```
- 萃取提示（`segment: 'events'`）：「主角換衣服、脫衣服時用 wear、take_off 照正文記（換上整套用 preset）；衣服弄濕、弄髒、扯破用 mark_item；衣著凌亂用 set_disarray；綁上、貼上、戴上難以歸類的東西用 add_extra_wear（一般同時不超過 8 件）。正文裡穿不在身邊的衣服是寫錯了，不要記。」
- 貢獻點 `itemStatus`（本模組貢獻；參數 itemId）：穿著中 → `{ text: '穿著中', hideInCarried: true }`；是某個額外服飾的物品 → `{ text: '配戴中', hideInCarried: true }`；否則 null。

### 9. 介面

- 狀態欄群組 `wardrobe`（標題「形象」、`icon: 'shirt'`、`order: 30`、`panel: 'wardrobe.closet'`）：`{ label: '服裝', text: outfit }`；有可見額外服飾時 `{ label: '配戴', kind: 'tags', tags: extras }`；有凌亂時 `{ label: '衣著', text: disarray }`；有風格時 `{ label: '氣質', text: styleTags.join('、') }`。
- 面板 `wardrobe.closet`（標題「衣櫃」、`icon: 'shirt'`、`toolbar: true`、`order: 30`）：
  - 節「現在穿著」：每件一列（label 部位名稱、text 名稱與標記），按鈕「脫下」→ `unequip { item }`；每個額外服飾一列，按鈕「拿掉」→ `remove_extra_wear`；有凌亂時一列（`emphasis: 'warn'`），按鈕「整理衣著」→ `tidy_up`。
  - 節「套裝」：每個套裝一列（text 物品名稱，sub 缺的件數與在哪），按鈕「換上」→ `equip_outfit { preset }`、「刪除」→ `delete_outfit_preset`；最後一列按鈕「記下目前的穿搭」→ `save_outfit_preset`，`ask { param: 'name', label: '套裝名稱', kind: 'text', placeholder: '例：上班裝' }`。
  - 節「可以換的衣物」：可存取、沒穿著、有 `wearable` 的物品（label 部位、text 名稱與標記），按鈕「穿上」→ `equip { item }`。
  - 節「不在身邊」（`collapsed`）：不可存取的衣物（`muted`，sub 容器名稱）。
- 地點動作：`{ id: 'wardrobe.tidy', label: '整理衣著', command: 'tidy_up', icon: 'shirt', when: 有凌亂 }`；`{ id: 'wardrobe.wash', label: '洗衣服', command: 'wash_clothes', icon: 'shirt', when: 目前地點在 laundry 而且有要洗的 }`。

### 10. 查詢

`appearance` → `Appearance`；`isWorn(itemId)` → boolean；`worn` → 複本；`presets` → 複本；`dressCheck(codeId)` → `{ ok: boolean; problems: string[] }`（`formalityMin`：「正式度 20，要 60 以上」；`exposureMax`：「暴露 45，要 30 以下」；沒有 `check` 時 ok）；`dressCodeHere` → 目前地點的服裝規範或 null。

## 驗收測試

`engine/tests/pending/M3-wardrobe.test.ts`（測試帶 `inventory` 與 `wardrobe` 兩個模組與自己的資料）：

- 開局：外觀的可見層與內層；正文的 prompt 有可見層、也有「旁人看不到」的內層；狀態欄「形象」。
- 介面送 `equip_outfit`（上班裝）：時間 +10 分；換下的衣服回到衣櫃、換上的在隨身；**同一輪正文的 prompt 有「白色襯衫」**（附錄 C）。
- 意圖解析穿不在身邊的衣服被擋；萃取的 `wear` 照記、不花時間。
- 敘事建立的洋裝佔上衣與下身。
- 套裝：記下、同名取代、刪除。
- 標記與凌亂進外觀；整理衣著的地點動作。
- 額外服飾不限 8 件；衣物內的看不到。
- 丟掉穿著的衣服自動脫下。
- 服裝規範：在那個地點時進 prompt；`dressCheck`。
- 外觀的貢獻點；`itemStatus`（穿著中不在隨身重複）。
- 洗衣：在洗衣的地點清掉髒；別的地點被擋。
- 重播一致。
