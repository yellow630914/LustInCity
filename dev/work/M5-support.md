# M5-support

- 交給：lic-feature（題材模組：改三個既有模組）
- 目標：合約與住處要用、既有模組還沒有的東西：系統的扣款與固定支出（`economy`）、系統的發卡收卡與容器（`inventory`）、營業時段的員工例外（`hours`）。
- 設計書出處：06 章 §2、§6.5–6.6；04 章 §4.2、§5、§9；05 章 §2.3；`dev/adr/0042-M5組織職業合約住處的模組設計取捨.md` §2、§8；`dev/work/M5-overview.md` §3.5
- 層：題材（`engine/src/modules/common/economy/`、`inventory/`、`hours/`）
- 前置：M5-core。
- 可以改的路徑：
  - `engine/src/modules/common/economy/**`、`engine/src/modules/common/inventory/**`、`engine/src/modules/common/hours/**`
  - `engine/tests/`（把 `engine/tests/pending/M5-support.test.ts` 移到 `engine/tests/M5-support.test.ts`；既有的 M3／M4 測試只有在行為真的改變時才改，逐條回報）
  - `dev/invariants.md`（INV-68、INV-70 移到上表；INV-54 補「例外見 INV-68」）
- 可以用的介面：`ModuleContext`（`gather`、`dispatch`、`query`、`emit`、`has`）；`core.space` 的查詢（`within`、`ancestors`）。
- 不可以做的事：
  - 不 import 其他模組；不寫合約、住處、組織的規則（它們用這裡的指令）。
  - 新指令都**只限系統**（`sources: ['system']`）：意圖解析、萃取、導演、介面都不能送（INV-70）。不改既有指令給 AI 的參數說明（`locked`、`ref`、`start` 不寫進 `params`，見下）。
  - 不改 `modules/common/index.ts`。
- 驗收測試：`engine/tests/pending/M5-support.test.ts` 全部通過；`npm test`、`npm run typecheck` 不變紅。
- 完成時回報：改了哪些檔、測試結果、改了哪些既有測試的期望（逐條原因）。

## 1. economy

### 1.1 型別

```typescript
export interface Expense {
  // …既有欄位
  /** 開這筆支出的東西（合約 id 等）：系統用 end_expense { ref } 停掉 */
  ref?: string
  /** 從這個時間起才扣（預付的月份）；省略：立刻 */
  start?: GameTime
}
```

開局資料（`world.start.modules.economy.expenses`）可以寫 `ref`（字串，1–60 字；不是字串時丟掉並在 `checkData` 回報）。

### 1.2 `charge`（L2，只限系統）

給已經由玩家決定的事的後果付款（押金、預付、違約金、墊付扣款）。**不是重大決定**（沒有 `confirm`）：它只能由系統送（ADR 0042 §2）。

| 參數 | 說明 |
|---|---|
| `amount` | 正整數（元） |
| `what` | 付什麼（例：押金與預付租金、第 9.2 條違約金） |
| `category` | 類別（省略：其他） |
| `to` | 付給誰（人物 id 或名稱，可省略） |

- `validate`：金額是正整數，否則拒絕「金額要是正整數（元）」。**錢不夠不拒絕**。
- `resolve`：
  - 全部帳戶（照 `payOrder`）付得出：和 `spend` 一樣扣（`money_spent`，事實「花了 ¥X（what）」）。
  - 付不出：**整筆**記成逾期帳單（`bill_overdue { bill: { id: 'bill' + 序號, name: what, amount, due: 現在 } }`，沒有 `expense`、沒有 `account`），事實「〈what〉付不出來，記成逾期帳單」，鉤子「〈what〉的 ¥X 還沒付」；有 `body` 時壓力加 `overdueStress`（和固定支出逾期同一個後續指令）。之後用既有的 `pay_bill` 付。

### 1.3 `add_expense` 的系統參數

- 來源是 `system` 時多收三個參數：`locked`（`true` 才算）、`ref`（字串，1–60 字）、`start`（遊戲時間的整數，`isGameTime`）。**其他來源送的這三個參數一律忽略**（不拒絕）。`params` 的說明不寫這三個（AI 看不到）。
- 名稱重複照舊拒絕。
- 每日結算：`start` 晚於這一次的扣款時間時不扣（也不記逾期）。

### 1.4 `end_expense { ref }`（L2，只限系統）

- 拿掉所有 `ref` 相同的固定支出（包括 `locked`）；一筆都沒有時拒絕「沒有這筆固定支出」。
- 每一筆發既有的 `expense_removed { expense }`（摘要不變）。撤銷照舊（玩家只能撤銷 AI 提出的變化，kernel 的 `undoBlocker`；系統送的不在其中）。

## 2. inventory

### 2.1 型別

```typescript
export interface ItemInstance {
  // …既有欄位
  /** 系統給的物品記下來源（合約 id 等）：revoke_item { ref } 收回 */
  ref?: string
}
```

### 2.2 指令（都是 L2、只限系統）

| 指令 | 參數 | 檢查（拒絕的理由） | 結果 |
|---|---|---|---|
| `grant_item` | `def`（目錄 id）、`to?`（容器 id，省略：隨身）、`ref?`、`from?`、`quantity?` | 目錄沒有「沒有這種物品」；容器不存在「沒有這個容器」 | `item_granted { item }`：目錄物品（**任何組件都可以**，包括 `access`），`origin: 'world'`、`ref`；摘要「拿到了〈名稱〉」；事實同摘要。不能撤銷 |
| `revoke_item` | `ref` | 沒有這個 `ref` 的物品「沒有要收回的物品」 | 每一件發既有的 `item_removed { id, item, reason: 'revoked' }`（不管在哪個容器）；摘要「交還了〈名稱〉」（`reason: 'undo'` 照舊沒有摘要，其他照舊「丟掉了」） |
| `add_container` | `id`、`name`、`kind`、`location?` | `id` 已經有「已經有這個容器」；`id`、`name` 是 1–60 字的字串 | 既有的 `container_created { container }` |
| `remove_container` | `id`、`into` | 容器不存在、是隨身（`carried`）、`into` 不存在或和 `id` 相同：「沒有這個容器」／「隨身的不能拿掉」／「要搬到另一個容器」 | `container_removed { container, into, items: 物品 id[] }`：裡面的物品全部改到 `into`，容器拿掉；摘要「〈名稱〉的東西搬到了〈into 的名稱〉」（沒有物品時沒有摘要） |

- `wardrobe` 已經訂閱 `item_removed`（`wardrobe.item_gone`），收回的卡如果被當成衣物引用會照舊處理；不用改 `wardrobe`。
- 敘事建立的物品照舊不能有 `access` 等組件（INV-50）。

## 3. hours：員工例外（04 §5、決定 D16）

- 收集貢獻點 **`hoursPass(locId) → { why: string } | null`**：有任何一個貢獻的值是物件、`why` 是非空字串，就算通過（取第一個的 `why`）。
- 規則 `hours.move`：目的地通過時不擋（其餘不變：只擋介面與意圖解析、沒有 `parentCommandId`、`with` 非空不擋、用到達時間）。
- 地圖註記 `placeNote`：本來會寫「到達時沒開（…開）」、而目的地通過時，改寫「營業時間外（〈why〉）」（`icon: 'clock'`）。
- 檔頭的「待 M5」改成說明這個例外；prompt 不變。
- INV-54 補一句「例外：在那裡工作的人（INV-68）」。

## 驗收（`engine/tests/pending/M5-support.test.ts`）

- `charge`：付得出時扣錢、`money_spent`；付不出時整筆逾期帳單、鉤子；意圖解析送的被拒絕。
- `add_expense`：系統送的 `locked`、`ref`、`start` 存下來；意圖解析送的這三個被忽略；`start` 之前不扣。
- `end_expense`：拿掉鎖住的支出；意圖解析送的被拒絕。
- `grant_item`：可以給門禁卡（`access` 組件）、記下 `ref`；萃取送的被拒絕。`revoke_item`：收回、摘要「交還了」。
- `add_container`、`remove_container`：容器建立、拿掉時物品搬過去。
- `hours`：有 `hoursPass` 時介面的移動不被擋、地圖註記寫「營業時間外」；沒有時照舊被擋。
