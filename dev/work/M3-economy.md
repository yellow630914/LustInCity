# M3-economy

- 交給：lic-feature
- 目標：主角的錢：帳戶、收入與支出、生活檔次的日扣款、固定支出與逾期帳單、私人借款與還款、月度結算；帳單排進行事曆。寫成題材模組 `economy`。附錄 C 階段 3 的驗證「月底扣房租，餘額不足觸發逾期事件」。
- 設計書出處：06 章 §1、§2.1–2.3、§3.1、§3.3、§4、§5.5、§7；01 章 §3.6（大額交易、借貸）；03 章 §2（finance 群組）、§7；12 章 §1（leverage）；`dev/adr/0031-M3生活基盤的模組設計取捨.md` §4–8；`dev/work/M3-overview.md` §3.2、§8（D6–D9、D11–D13）
- 層：題材模組（`engine/src/modules/common/economy/`）
- 前置：`M3-core`
- 可以改的路徑：
  - `engine/src/modules/common/economy/`（新資料夾）
  - `engine/tests/M3-economy.test.ts`（把 `engine/tests/pending/M3-economy.test.ts` 移過來）
- 可以用的介面：kernel 公開入口（`calendarDate`、`periodIndex`、`dayStart`、`dayNumberOf`、`formatDay`、`parseDayRef`、`MINUTES_PER_DAY`、`isGameTime`、`clipText`）；`core.calendar` 的指令 `add_calendar_entry`（後續指令；`ref` 只有模組送的才會記）與查詢 `core.calendar.entries`；`ctx.entities.find('npc', ref)`（人物的辨識）；查詢 `core.people.label`（給人看的人物名稱）、`core.people.isProtagonist`（是不是主角）；`parseDayRef(calendar, v, now)` 回傳第幾天
- 不可以做的事：
  - 不 import 別的模組；`body`、`relations` 只用 `ctx.has(...)` 之後的查詢與後續指令（沒有它們時照樣能玩）。
  - **不改 `engine/src/modules/common/index.ts`**；不改 kernel、pipeline、ui、世界包資料。
  - 不寫世界觀名詞（貨幣符號、房租金額、帳戶名稱都在世界資料）。
  - 收入、支出的金額不設故事上的上限（寫在參數說明）；程式只檢查正整數、帳戶存在、餘額不變負、不溢位。
  - 不做借貸產品、利率、催收、合約（決定 D9）。
- 驗收測試：`engine/tests/pending/M3-economy.test.ts` 全部通過（移到 `engine/tests/`）；`npm test`、`npm run typecheck` 不變紅。
- 完成時回報：改了哪些檔、測試結果、和這張單不一樣的地方。

## 要做的事

入口：`engine/src/modules/common/economy/index.ts` 匯出 `economyModule`（`GameModule<EconomyState>`）、`ECONOMY_ID` 與本單列出的型別；驗收測試從這裡 import。

### 1. 型別與狀態

```typescript
export const ECONOMY_ID = 'economy'

export interface Account { id: string; name: string; kind: 'cash' | 'bank' | 'wallet'; balance: number }

export interface Expense {
  id: string
  name: string
  amount: number
  every: 'day' | 'week' | 'month'
  /** every 是 month 時：每月幾號（1–31，大於當月天數時算月底）；-1 = 月底。沒有月份的曆法：每 30 天（第 30、60…天） */
  dueDay?: number
  /** 從哪個帳戶扣 */
  account: string
  category?: string
  /** 開局或之後的模組（住處、合約）設的：remove_expense 不能拿掉 */
  locked?: boolean
  since: GameTime
}

/** 逾期的帳單 */
export interface Bill { id: string; expense?: string; name: string; amount: number; due: GameTime }

/** 私人債務（06 §5.5）；creditor 是人物 id */
export interface Debt { id: string; creditor: string; amount: number; principal: number; due?: GameTime; note?: string; since: GameTime; dueNoticed?: boolean }

export interface Transaction {
  id: string
  at: GameTime
  /** 正：收入；負：支出（各帳戶 parts 的合計） */
  amount: number
  category: string
  what: string
  /** 對方（人物 id 或名稱） */
  party?: string
  parts: { account: string; amount: number }[]
}

export interface MonthReport { id: string; label: string; income: Record<string, number>; expense: Record<string, number>; net: number; at: GameTime }

export interface EconomyState {
  accounts: Account[]
  expenses: Expense[]
  bills: Bill[]
  debts: Debt[]
  /** 生活檔次：類別 → 檔次 id（例：{ food: 'frugal', transport: 'public' }） */
  lifestyle: Record<string, string>
  ledger: Transaction[]
  reports: MonthReport[]
}
```

- 金額一律是元的整數；餘額不會是負的（M3-INV-1）。
- 給人看的金額：`formatMoney(n)` = 正負號 + `currency.prefix` + 千分位 + `currency.suffix`（例：`¥3,100`、`-¥1,950`）。

### 2. 世界資料（`world.modules.economy`）與開局（`world.start.modules.economy`）

```typescript
interface Tier { id: string; name: string; monthly: number; recovery?: number }
interface EconomyData {
  currency: { prefix: string; suffix: string }
  /** 生活費、沒指定帳戶的平常花費從哪一種帳戶先扣 */
  payOrder: ('cash' | 'wallet' | 'bank')[]
  /** 帳單、房租與還欠款的順序（省略：銀行卡在前、其他照 payOrder） */
  billOrder: ('cash' | 'wallet' | 'bank')[]
  /** 罰款的順序（省略：照 payOrder） */
  fineOrder: ('cash' | 'wallet' | 'bank')[]
  /** 生活檔次：類別 → 檔次清單（06 §3.1）。類別的顯示名稱寫在 lifestyleNames */
  lifestyle: Record<string, Tier[]>
  lifestyleNames: Record<string, string>
  /** 大額交易（重大決定）的門檻；null = 沒有（借錢仍然是） */
  majorAmount: number | null
  /** 帳單逾期時壓力加多少（有 body 模組時） */
  overdueStress: number
  /** 資產的檔位字（現金＋帳戶的總額） */
  wealthBands: { min: number; label: string }[]
  /** 欠某人的錢 → 籌碼：round(欠款 / per × points)，最多 max */
  leverage: { per: number; points: number; max: number }
  /** 私人借款：分數（好感＋信任）≥ minScore + 金額 / yuanPerPoint 才借得到 */
  personalLoan: { minScore: number; yuanPerPoint: number }
  /** 幾天內到期的帳單排進行事曆 */
  billLookaheadDays: number
}
interface EconomyStart {
  accounts?: Account[]
  expenses?: Omit<Expense, 'since'>[]
  lifestyle?: Record<string, string>
  debts?: { creditor: string; amount: number; due?: string; note?: string }[]
}
```

預設：`currency { prefix: '', suffix: ' 元' }`、`payOrder ['cash', 'wallet', 'bank']`、`lifestyle {}`（沒有生活費）、`majorAmount null`、`overdueStress 10`、`wealthBands [{0,'身無分文'},{1,'手頭很緊'},{10000,'過得去'},{50000,'寬裕'}]`、`leverage { per: 1000, points: 10, max: 60 }`、`personalLoan { minScore: -20, yuanPerPoint: 100 }`、`billLookaheadDays 7`；開局沒有帳戶時給一個 `{ id: 'cash', name: '現金', kind: 'cash', balance: 0 }`。

`checkData`：帳戶 id 不重複、種類合法、餘額是 ≥ 0 的整數；支出的帳戶存在、金額是正整數、`every` 合法；開局的生活檔次在 `lifestyle` 裡；檔次的 `monthly` ≥ 0。

### 3. 指令

| 指令 | 層 | 來源 | 參數（說明就是提示詞） | 驗證（結構） | 重大決定 | 結果 |
|---|---|---|---|---|---|---|
| `spend` | 2 | intent、extraction、system、director | `amount`「金額（元，照正文；參考狀態區的生活水準）」、`what`「買了什麼、花在哪」、`account`「哪個帳戶付（id；正文沒寫就省略）」、`category`「類別（餐飲、交通、購物、娛樂……）」、`to`「付給誰（可省略）」 | 正整數；帳戶存在；沒指定帳戶時依 `payOrder` 加總；指定的帳戶不夠時先扣它、剩下的依同一順序從別的帳戶付（AI-07；帳單與欠款用 `billOrder`、罰款用 `fineOrder`，06 章 §2.2）；全部加起來不夠 → 拒絕「錢不夠（全部只有 ¥3,100）」 | 金額 ≥ `majorAmount` | `money_spent` |
| `earn` | 2 | 同上 | `amount`「金額（元，照正文）」、`what`「什麼收入（打賞、工資、賣掉舊衣服）」、`account`「入哪個帳戶（省略：現金）」、`category`、`from`「誰給的（可省略）」 | 正整數；帳戶存在；加上去不超過 `Number.MAX_SAFE_INTEGER` | — | `money_earned` |
| `transfer` | 1 | 預設（含 ui） | `from`、`to`（帳戶 id）、`amount` | 兩個帳戶存在、不同；正整數；`from` 夠 | — | `money_transferred` |
| `pay_bill` | 1 | 預設 | `bill`「逾期帳單的 id 或名稱」、`account`（可省略） | 帳單存在；錢夠（同 `spend`）；不夠 → 「錢不夠（還差 ¥1,250）」 | — | `bill_paid` |
| `borrow` | 1 | ui、intent（判定；萃取不能用、沒有 `recordAs`） | `from`「向誰借（人物 id 或名字）」、`amount`、`due`「說好什麼時候還（第幾天或日期，可省略）」、`note`「一句說明（可省略）」、`account`「入哪個帳戶（省略：現金）」 | 對象是一個認得的人物（`ctx.entities.find('npc', from)` 剛好一個；主角自己 → 拒絕）；正整數；`due` 看得懂（`parseDayRef`） | **一律**（`confirm`：標題「向〈名字〉借 ¥500」、後果「欠〈名字〉¥500」） | 見 §5 |
| `repay` | 1 | 預設 | `debt`「債務 id 或債主名字」、`amount`「還多少（省略：全部還清）」、`account` | 債務存在；金額 > 剩下的 → 夾到剩下的（`clamp`，理由「最多還到還清」）；錢夠 | 金額 ≥ `majorAmount` | `debt_repaid` |
| `add_expense` | 2 | intent、extraction、system、director | `name`、`amount`、`every`「day／week／month」、`dueDay`「每月幾號（-1 月底）」、`account`、`category` | 正整數；`every` 合法；帳戶存在（省略：第一個 bank，沒有就第一個帳戶） | — | `expense_added` |
| `remove_expense` | 1 | 預設 | `expense`「固定支出的 id 或名稱」 | 存在；`locked` → 拒絕「〈名稱〉要等相關的事結束才會停」 | — | `expense_removed` |
| `set_lifestyle` | 1 | ui、intent | `category`（例：food）、`tier`（檔次 id 或名稱） | 類別與檔次存在；和現在一樣 → 拒絕「已經是這個檔次」 | — | `lifestyle_set` |

- 介面送不了 L2 的 `spend`、`earn`（花錢、賺錢是正文的事）。
- 每個指令寫 `label`（「花錢」「收入」「轉帳」「繳帳單」「借錢」「還錢」「新的固定支出」「取消固定支出」「生活檔次」）。

### 4. 事件

| 事件 | payload | 摘要（= 推進的事實） | 撤銷 |
|---|---|---|---|
| `money_spent` | `{ tx }` | `花了 ¥120（午餐）` | `transaction_reverted { tx }`（各帳戶加回、明細移除） |
| `money_earned` | `{ tx }` | `收入 ¥800（打賞）` | `transaction_reverted` |
| `money_transferred` | `{ from, to, amount, txId }` | `從銀行卡轉 ¥500 到現金` | 反向 `money_transferred` |
| `bill_paid` | `{ bill, tx }` | `繳清房租 ¥2,500` | `bill_reopened { bill, tx }` |
| `debt_added` | `{ debt, tx }` | `向周以寧借了 ¥500` | `debt_removed { debt, tx }`（錢扣回；扣不回的部分照扣到 0） |
| `debt_repaid` | `{ debtId, amount, tx, cleared }` | `還周以寧 ¥200（還欠 ¥300）`／`還清周以寧 ¥500` | 反向（債務與錢都還原） |
| `debt_due` | `{ debtId }` | `說好還周以寧錢的日子到了（¥500）` | 不能 |
| `borrow_refused` | `{ from, amount }` | `周以寧不肯借 ¥5,000` | 不能（引擎判定） |
| `expense_added` | `{ expense }` | `新的固定支出：健身房月費 ¥300（每月）` | `expense_removed` |
| `expense_removed` | `{ expense }` | `取消固定支出：健身房月費` | `expense_added` |
| `lifestyle_set` | `{ category, tier, previous }` | `飲食改成日常標準` | 反向 |
| `living_charged` | `{ from, to, days, amount, parts, unpaid }` | `生活費 ¥350（7 天）`；`unpaid` > 0 時加「，有 ¥120 付不出來」 | 不能 |
| `bill_charged` | `{ expense, name, amount, account, tx }` | `房租 ¥2,500 已扣款` | 不能 |
| `bill_overdue` | `{ bill }` | `房租逾期：銀行卡的錢不夠（¥2,500）` | 不能 |
| `month_settled` | `{ report }` | `九月收支：收入 ¥0；支出 ¥1,850；結餘 -¥1,850` | 不能 |

- 每一筆錢的變化都寫一筆 `Transaction`（`tx`，id = `tx` + 事件序號）進 `ledger`；reducer 依 `tx.parts` 改各帳戶。
- 「不能撤銷」的是引擎判定的結果（tick、判定行動）。

### 5. 私人借款（`borrow`，決定 D8）

- 分數 = 有 `relations` 模組時 `ctx.query('relations.get', npcId)` 的 `affinity + trust`（查不到當 0）；沒有 `relations` 模組時不判定、一律借到。
- 需要 = `personalLoan.minScore + amount / personalLoan.yuanPerPoint`。分數 ≥ 需要 → `debt_added`（入帳、記債務），事實「向〈名字〉借了 ¥500，說好〈due〉還」；否則 `borrow_refused`，事實「〈名字〉不肯借 ¥5,000」、鉤子「被拒絕了：正文寫對方怎麼拒絕」。
- 人物名稱用查詢 `core.people.label`（和 kernel 的被拒絕的一行同一個寫法）。

### 6. tick

**`economy.daily`（`day`）**：照時間順序模擬 `(span.from, span.to]` 裡每一個日界 T（每天 0:00）：

1. 當天的生活費 = round(Σ 各類別目前檔次的 `monthly` ÷ 30)，累加進「這一段的生活費」。
2. 當天到期的固定支出（`day`：每天；`week`：T 跨過週界；`month`：見 `dueDay`，用 `calendarDate` 判斷當天是幾號、是不是月底）：有的話，先把累加的生活費結算成一個 `living_charged`（依 `payOrder` 從各帳戶扣，付不出的記在 `unpaid`），再依支出的順序處理：支出的帳戶夠 → `bill_charged`；不夠 → `bill_overdue`（帳單 id = `bill` + 事件序號、`due` = T），事實「房租逾期：銀行卡的錢不夠」、鉤子「房租逾期了：房東或催款的人可能會找上門」；有 `body` 模組時 `ctx.dispatch('modify_stress', { delta: overdueStress, reason: '〈名稱〉逾期' })`。
3. 到期的債務（`due` ≤ T、還沒 `dueNoticed`）→ `debt_due`，事實與鉤子。

迴圈結束把剩下的生活費結算成一個 `living_charged`。`unpaid` > 0 時事實「錢花光了，這幾天吃住都很省」、鉤子。

最後排行事曆：`span.to` 之後 `billLookaheadDays` 天內到期的每一筆固定支出（`every: month`），`core.calendar.entries` 裡沒有 `owner === 'economy'` 而且 `ref === 'bill:<支出 id>:<到期日的 dayNumber>'` 的 → `ctx.dispatch('add_calendar_entry', { title: '〈名稱〉扣款（¥2,500，〈帳戶名〉）', day: 到期日的 dayNumber, time: '00:00', minutes: 1, remind: 1440, ref })`。

（逐日模擬讓「一次等 60 天」和「一天一天等」的餘額、逾期、金額相同：M3-INV-9。一次 tick 的生活費事件最多「到期的帳單數＋1」個。）

**`economy.monthly`（`month`）**：每一個在 `span` 裡結束的月份，依 `ledger` 裡那個月的明細算月報（收入、支出依類別加總；生活費的類別是「生活費」、帳單用支出的類別），發 `month_settled`；`label` 用 `calendarDate` 的年月（例：「2025 年 9 月」或曆法的月名）。

### 7. 給 AI 的內容

- prompt 片段 `economy.state`（`state`，`tasks: ['narration']`，`order: 25`）：

  ```
  錢：現金 ¥300、微信錢包 ¥150、銀行卡 ¥2,650（共 ¥3,100，手頭很緊）
  逾期：房租 ¥2,500（第 30 天）
  欠款：周以寧 ¥500（說好第 30 天還）
  接下來的帳單：第 15 天 水電網路通訊 ¥400；第 30 天 房租 ¥2,500
  生活：極限節約、公共交通（每天約 ¥50）
  ```

  沒有的行不寫；「接下來的帳單」列 14 天內的。
- prompt 片段 `economy.state.ids`（`tasks: ['intent', 'extraction']`）：同樣的內容，帳戶寫 `[cash] 現金 ¥300`、逾期寫 `[bill12] 房租 ¥2,500`、欠款寫 `[debt20] 周以寧 ¥500`、固定支出寫 `[rent] 房租 每月 ¥2,500（月底）`。
- 萃取提示（`segment: 'events'`）：「主角花錢、收錢時用 spend、earn 記（金額照正文；付款方式照正文，沒寫就省略帳戶）。錢不夠付的事不要記。借錢是主角的重大決定：萃取不要記（要玩家自己開口，引擎判定對方肯不肯）。錢的收支、借還都用指令記，不寫成已知事實。新的月費、訂閱用 add_expense。」
- 記憶掛點 `economy.memory`：
  - 欠款：`{ id: 'economy:debt:' + id + ':' + amount, kind: 'debt', text: '欠〈名字〉¥500（〈formatDay(since)〉借的，說好〈due〉還）', importance: 3, time: since, entities: [creditor] }`。
  - 月報：`{ id: 'economy:month:' + report.id, kind: 'report', text: 摘要那一句, importance: 2, time: report.at }`。

### 8. 介面

- 狀態欄群組 `economy`（標題「經濟」、`icon: 'wallet'`、`order: 20`、`panel: 'economy.finance'`）：
  - `{ label: '錢', text: '¥3,100｜手頭很緊' }`
  - 有逾期時 `{ label: '逾期', text: '房租 ¥2,500', hint: '到帳務面板付清' }`
  - 有欠款時 `{ label: '欠款', text: '周以寧 ¥500' }`
- 面板 `economy.finance`（標題「帳務」、`icon: 'wallet'`、`toolbar: true`、`order: 20`）：
  - 節「帳戶」：每個帳戶一列（label 名稱、text 金額）。
  - 節「逾期帳單」（有才列）：每筆一列（`emphasis: 'warn'`），按鈕「付清」→ `pay_bill { bill: id }`（錢不夠時引擎試算灰掉）。
  - 節「欠款」（有才列）：每筆一列（sub：借的日子、說好還的日子），按鈕「還錢」→ `repay { debt: id }`，`ask { param: 'amount', label: '還多少（元）', kind: 'number' }`。
  - 節「固定支出」：每筆一列（text 金額與週期、sub 下一次扣款的日子；非 `locked` 的按鈕「取消」→ `remove_expense`）。
  - 節「生活檔次」：每個類別一列（label 類別名、text 目前的檔次與每月金額），按鈕是其他檔次（「改成日常標準」→ `set_lifestyle`）。
  - 節「最近收支」（`collapsed`）：最近 10 筆明細（新到舊）。
  - 節「月報」（`collapsed`，有才列）：每份一列。
- 貢獻點 `leverage`（本模組貢獻；參數 npcId）：欠這個人的總額 > 0 → `{ value: min(max, round(總額 / per × points)), why: '欠她 ¥500' }`；否則 null。
- 貢獻點 `staminaRecovery`（本模組貢獻）：目前各檔次的 `recovery` 相乘不是 1 → `{ factor, why: '吃得很省' }`（why 用檔次名稱）；否則 null。

### 9. 查詢

`balance(account?)` → number（省略時全部）；`accounts` → 複本；`bills` → 逾期帳單複本；`debts` → 複本；`debtsTo(npcId)` → number；`nextBill` → `{ name, amount, due } | null`；`wealth` → 檔位字；`dailyLiving` → number；`format(n)` → 給人看的金額（別的模組要寫金額時用）。

## 驗收測試

`engine/tests/pending/M3-economy.test.ts`（測試自己帶資料）：

- 開局的帳戶、狀態欄「¥3,100｜…」。
- `spend`：依扣款順序、指定帳戶不夠時從別的帳戶付、全部不夠拒絕（所有來源）、撤銷精確；大額：意圖解析直接執行、萃取不記錄。
- `earn` 沒有上限。
- 等到 9/30：生活費逐日扣、房租扣不到 → 逾期帳單、事實；生活費事件合併；行事曆有房租扣款的項目（owner economy）；面板的「付清」錢不夠時灰掉、理由和真的送出相同；賺錢之後付清。
- 月報。
- 借錢：意圖解析直接借到；萃取不記；關係太差時不肯借（假的 `relations` 模組）；還錢夾到還清；籌碼的貢獻。
- 生活檔次：切換改變日扣款；飲食檔次的恢復倍率。
- 固定支出：新增、撤銷；`locked` 的不能取消。
- prompt 看得到錢與帳戶 id。
- 重播一致、存讀檔一致。
