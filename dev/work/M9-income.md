# M9-income

> 已決定（使用者 2026-12-23：訂閱與自訂的固定收入、「改成每月發薪」、發薪日每月 28 日，發到前一天為止、收費群能傳照片與影片）。提示詞用 `M9-prompt.md` 的 P4 定稿（A7 試寫過）。談好每月一整筆的，**玩家按過才記**（§6.1）：試寫時萃取把它當成重大決定，兩種寫法都改不掉。

- 交給：lic-feature
- 目標：帳務多一節「固定收入」：自訂的（收費群、固定贊助）、平台訂閱、每月發的薪水，走同一條入帳的路。正規工作改成每月發薪。
- 設計書出處：06 章 §2、§5；08 章 §2.4、§2.7（以 ADR 0059 為準）；`dev/work/M9-overview.md` §2.2、§5.4、§5.5
- 層：題材（`engine/src/modules/common/{economy,occupation}`）
- 前置：`M9-phone`（同樣會改 `economy`）、`M9-core` A（貢獻點 `decisionForms`，只有 §6.1 用到）
- 可以改的路徑：`engine/src/modules/common/{economy,occupation}/**`、`engine/tests/`
- 可以用的介面：查詢 `core.turn.mentions(字詞[])`（這一輪提到任何一個嗎：玩家的話，加上這一輪的正文；M9-core A）、`ctx.gather`、`core.calendar.entries`、`add_calendar_entry`、`cancel_calendar_entry`；訂閱 `org_left`、`position_changed`；照抄 `Expense` 的寫法（`isDue`、`nextDue`、`boundaries`、`accountArg`、`newTx`、`book`／`unbook`）
- 不可以做的事：
  - 不 import 其他模組；程式的文字不出現平台、直播、訂閱（這些字由貢獻的人給）。
  - 不寫人數、金額的上限（合理的數字靠提示詞）；不記群裡傳過什麼（那是 `M9-groups`）；只檢查結構：正整數、有名字、週期認得。
  - 不改 `shift_worked` 的 `pay` 的意思（保底靠它）；沒有每月發薪的職業、沒有固定收入時，事件、擲骰、提示詞、存檔、面板和現在一字不差（只有一個例外：銀行多一節只有「加一筆固定收入」按鈕的 `income`，§6）。
  - 不改世界資料（發薪方式與發薪日在 `M9-stage-data` A）；不改開局的錢；不 commit。
- 驗收測試：`engine/tests/pending/M9-income.test.ts`（37 條，已用拋棄式的參考實作跑通過）

## 1. 資料

```typescript
// economy/types.ts
/** 自訂的固定收入：正文裡真的開了才有，玩家可以直接改 */
export interface Income {
  id: string                       // inc + 事件序號
  name: string
  price?: number; count?: number   // 一人一份：單價 × 人數
  amount?: number                  // 或談好整筆的；和上面二選一
  every: ExpenseEvery
  dueDay?: number                  // 同 Expense
  account: string
  where?: string                   // 在哪裡經營，一個名稱（「Telegram」「微信」）。只存字，這個模組不認得平台
  note?: string                    // 他們付錢是為了什麼，一句話
  from?: string                    // 從哪一個重大決定記下來的（事件 id）；記過就不再給那張表（§6.1）
  since: GameTime
  touched: GameTime                // 上一次有在經營（新增、改、萃取說有動）
}
/** 待發薪水：一份工作一筆 */
export interface Wage { id: string; ref: string; name: string; amount: number }

// EconomyState 加兩個可省略的欄位；舊存檔與新局都沒有，第一次寫入才出現，讀的時候當空的
//   incomes?: Income[]; wages?: Wage[]
// Transaction 加 ref?: string（固定收入與薪水的來源；只有這兩種寫）

// EconomyData 加
payday: number                     // 預設 28：每月幾號發薪，發到前一天為止（那天 0:00 有的待發全部發出去）。寫法同 dueDay
idle: { day: number; week: number; month: number; days: number }   // 預設 0.01、0.05、0.2、60（§3）

// 貢獻點 incomes（economy 定義；參數 { from, to }：這一期的起訖；platform 貢獻）
export interface IncomeTerms {
  ref: string                      // 全遊戲唯一，例 paid:<帳號 id>
  name: string; unit?: string      // 「B站大航海」「艦長」
  every: 'week' | 'month'
  price: number; count: number; cut?: number   // cut：平台抽幾成，0–1
  skip?: string                    // 有值＝這一期不入帳，理由給人看
}

// 貢獻點 incomeCare（economy 定義；參數 { id, from, to }：自訂的那一筆、這一期的起訖；M9-groups 貢獻）
export interface IncomeCare {
  at?: GameTime                    // 這一期裡最後一次有在經營的時間；和 touched 取比較晚的
  more?: number                    // 有在經營時，入帳之後多幾個人（0 以上的整數）
}

// occupation/types.ts：OccupationPay 加
when?: 'shift' | 'month'           // 底薪什麼時候給；省略＝shift。職位（JobView.pay）的優先，其次職業的
// 查詢 economy.wage(ref) → { owed: number; next?: { at: GameTime; amount: number } } | null
// 查詢 economy.payday() → { day: number; next: GameTime | null }：每月幾號、下一次（occupation 的面板用）
// 查詢 economy.received({ ref, period? }) → 那個月從那個來源收到多少（照流水的 ref 加總）；period 是 periodIndex(曆法, 時間, 'month')，省略＝這個月
// 查詢 economy.incomes() → 自訂的那幾筆：{ id, name, where?, price?, count?, amount?, every, note?, since, from, next: { at, amount } }[]；from 是這一期從什麼時候開始（上一個到期日，還沒到過就是 since；M9-groups 用）
```

`when` 不是數字，不要放進 `PAY_FIELDS`。寫錯的值進 `dataProblems`，當 `shift`。

## 2. 每天 0:00 的順序

`dailyRun` 的迴圈裡，每個日界 T 先做這兩件，再照現在的順序（生活費 → 到期支出 → 債務）：

1. **收入**：這一天到期的自訂收入；T 是一週或一個月的開始時 `gather('incomes', { from: 上一期的開始, to: T })`，照 `every` 取。有任何一筆要入帳時，先 `flush()` 前幾天的生活費。
2. **發薪**：T 是發薪日 → 待發的全部發出去。跨過那天 0:00 的班算在前一天，一起發（班先記完，才跑每日結算；不用另外處理）。

先入帳再扣款：同一天發薪又扣房租，房租扣得到。每一筆一個事件 `income_paid { ref, name, count?, tx, after? }` 或 `wage_paid { ref, name, amount, tx, why }`，不和別的收入合併。`tx.category`：自訂「固定收入」、貢獻的「訂閱」（用貢獻者給的字）、薪水「工作」。自訂的入它的 `account`；其他的入第一個銀行帳戶（房租從那裡扣），沒有就第一個帳戶。月報照流水算，不用改。

貢獻的一筆：`round(price × count × (1 − cut))`，有 `skip` 或不到 1 元時不發事件。人數用結算當下的，引擎不存。

判定摘要一筆一句：「固定收入：Telegram 收費群 ¥1,200（40 人）」「發薪：工作室助理 ¥3,600」。

## 3. 有沒有在經營

只管自訂的，入帳的當下判斷。「動過」＝ `touched` 與 `gather('incomeCare', { id, from, to })` 給的 `at` 取比較晚的（好幾個模組都給時取最晚的）：

| 種類 | 條件 | 做什麼 |
|---|---|---|
| 一人一份 | 動過的時間在這一期開始之前 | 這一期照原本的人數入帳，之後人數少掉 `max(1, ⌊人數 × idle[every]⌋)`，摘要寫「退了 8 人，剩 32 人」；剩 0 人就結束 |
| 一人一份 | 這一期動過 | 照原本的人數入帳，之後加上 `more`（所有貢獻者相加；沒有人貢獻就不變），摘要寫「多了 5 人，現在 45 人」 |
| 談好整筆 | 超過 `idle.days`（60 天）沒動過 | 這一期不入帳，結束，鉤子「〈名稱〉這一期沒有匯進來：對方很久沒有和主角往來了」 |

40 人、每月 ¥30 的群，開了就不管：第一年一共約 ¥7,000，而且越來越少。貢獻的與薪水不套用。

人數只有四種變法：這裡的多與少、正文寫了新數字（萃取）、玩家直接改、開的時候。**傳東西的當下不變**，結算那天才變，所以重生成、一次等很多天，結果都一樣。

## 4. 指令

全部標 `unlisted: true`（不列在「可用指令」，不然沒有固定收入的人每一輪都看得到）；給萃取的用法寫在 P4 那一段。

| 指令 | 來源 | 規則 |
|---|---|---|
| `add_income { name, price?, count?, amount?, every, dueDay?, account?, where?, note? }` | `extraction`、`system`、`director` | 有 `amount`，或 `price` 與 `count` 都有。**萃取送的只收一人一份的**；整筆的拒絕，理由「每個月一整筆的，要你按過才記」。同名的已經有＝當作 `set_income`。每月的省略 `dueDay` 時用今天幾號。**第一次入帳是下一個到期日**，開的當下不入帳 |
| `set_income { income, price?, count?, amount?, name?, where?, note? }` | `extraction`、`system` | `income` 收 id 或名稱。更新 `touched`；只寫 `income` 也收（這一輪有在經營，數字沒變），這時不留紀錄行 |
| `end_income { income }` | `extraction`、`system` | |
| `edit_income`、`delete_income` | `ui`、`instant` | 面板上的「改人數」「改單價」（或「改金額」）「改平台」（`where`）「結束」；照 `instant` 的規則寫改完的值 |
| `note_income { text?, name?, amount?, every?, dueDay?, from? }` | `ui`、`instant` | 記一筆談好整筆的（§6.1）。沒填的欄位從 `text` 認；最後還是沒有金額 → 拒絕「沒有寫多少錢」；沒有名稱 → 「固定贊助」；沒有週期 → 每月。同名的已經有＝改那一筆 |
| `accrue_wage { ref, name, amount }` | `system` | 加進那一筆；摘要一句「底薪 ¥180 記進薪水，9 月 28 日發」 |
| `settle_wage { ref }` | `system` | 有待發就全部付清，沒有就什麼都不做（不是錯） |
| `advance_wage { wage?, amount }` | `extraction` | 預支：從待發裡先領；只有一份工作時可以省略 `wage`。超過已累積的，給到已累積的為止，摘要寫實際給了多少；沒有待發就拒絕 |

`add_income`、`set_income`、`end_income`、`advance_wage` 的事件要能撤銷（撤銷預支：錢扣回去、待發補回來）。入帳、累積、發薪是系統的，不能單獨撤銷；倒回與重生成照事件退。

## 5. 上班（`occupation`）

`when` 是 `month` 的職位，`workShift` 照現在的算式與擲骰順序，最後把 `pay` 分成兩份：

- 底薪 `round(時薪 × 時數 × 倍率)` → `accrue_wage`（`ref` 是 `job.key`）。
- 其餘（分成、小費）→ 照現在用 `earn` 當場給；是 0 就不送。
- `shift_worked` 的 `pay` 仍是**這一班賺的全部**，多一個 `owed`（記進薪水的）。合約的保底、每月收入、`occupation.month` 都不用改。

結清：訂閱 `org_left`、`position_changed`（`renewed` 是真的不算）→ `settle_wage { ref: 組織 id }`。合約結束會由 `organization` 發出 `org_left`，不用另外聽。工作因為別的原因消失時，待發的照樣在發薪日發出去，錢不會不見。

沒上班就沒有薪水，不另外扣薪。沒載入 `economy` 時和現在相同。上班面板多一列「發薪」：「每月 28 日・已累積 ¥2,310」。上過的班已經領的不變，換成這一版後從下一班開始累積。

## 6. 給人看的、給 AI 看的

- **銀行**（`economy.finance`）：節 `income`「固定收入」，排在「逾期帳單」後面、「欠款」前面，一直都在。
  - 最後一列 `add` 只有一顆按鈕「加一筆固定收入」（`note_income`，問一個值 `text`：「誰、多少、多久一次」，例「老顧，每月 3000」），沒有標籤與文字。一筆收入都沒有時這一節只有這一列：介面平常不畫（現有的規則：只有改資料按鈕、沒東西可看的節，編輯時才出現）。
  - 列的 id：自訂的用 `Income.id`，貢獻的用 `ref`，薪水用 `Wage.id`。
  - 自訂：「Telegram 收費群｜¥30 × 40 人」，第二行「Telegram・每月・下次入帳 1 月 23 日・每晚一張照片」（沒有 `where` 就不寫），改資料的按鈕。**`where` 是什麼、有沒有那個 App 都照樣能用**：入帳、改人數、結束都在這裡。
  - 貢獻的：「B站大航海｜¥168 × 18 人」，第二行「每月・抽 5 成・下次入帳 1 月 1 日」；`skip` 有值時寫理由。沒有按鈕。
  - 薪水：「工作室助理｜已累積 ¥2,310」，第二行「10 月 28 日發」。
- **側欄**：有待發薪水時「經濟」群組多一列「待發薪水｜¥2,310，10 月 28 日」（好幾份工作時是合計）。
- **行事曆**：`scheduleBills` 多排發薪日「發薪日（工作室助理）」，`ref: pay:<第幾天>`，同樣提前 `billLookaheadDays`，`remind: 0`；待發都沒有了就取消那一筆。
- **日期**寫「〈月〉月〈日〉日」（`calendarDate` 的 `monthName` 或 `month`、`day`；沒有月份的曆法用 `formatDay`）。既有的「第 N 天」不改。
- **狀態區**（三種任務；萃取與意圖解析帶 id）：
  - 「待發薪水：[wage3] 工作室助理 ¥2,310，10 月 28 日發（到那天自動入帳）」
  - 「固定收入：[inc12] Telegram 收費群 每月 ¥30 × 40 人（每晚一張照片）」（名稱裡沒有 `where` 時前面加上，例「微信・老粉小群」）。貢獻的不寫在這裡，由平台自己的狀態行寫。
- **萃取說明**：一個提示詞片段 `economy.income`（`tasks: ['extraction']`、`placement: 'state'`，做法照 `treatment.extraction`；內容是 `M9-prompt.md` 的 P4）。只在下面任一成立時送：已經有自訂收入或待發薪水；`core.turn.mentions` 認得「訂閱、收費、會員、月費、包月、贊助、每個月、每月、每週、薪、預支」。說明的最後一行「用這些指令記了的，不要再寫進 facts」。

### 6.1 談好每月一整筆的：按了才記

對方說「每個月給你三千」、主角答應了，萃取會寫進 `majorDecisions`，「本輪變化」那一行寫著「正文提到…（沒有記錄）」。這裡讓那一行多一顆「記成固定收入」：

- 貢獻 `decisionForms(ctx, { id, text })`（`M9-core` A）：文字裡認得出**每隔一段時間**與**給錢**才回傳，其他一律 null。
  - 週期：每個月、每月、按月、月付 → `month`；每週、每個禮拜、每星期 → `week`。沒有週期的不給表。
  - 給錢的方向：有「給、付、轉、匯、贊助、資助、養」其中一個；文字裡有「房租、月費、會員費、還」而沒有「給主角、給她」時不給（那是主角付出去的）。
  - 金額：阿拉伯數字（含逗號、「3k」「1.5 萬」）、中文數字（三千、一萬二、兩千五）。認不出來就讓那一欄空著，表照樣給。
  - 每月幾號：「1 號」「15 日」，有就填。
  - `id` 已經是某一筆的 `from` → null。
- 表：名稱（文字裡第一個認識的人 ＋「的贊助」，沒有就「固定贊助」）、金額、多久一次、每月幾號（空著＝今天幾號）。都可以改。指令 `note_income { from: id }`。
- 認字寫成一個純函式 `readDeal(text) → { amount?, every?, dueDay? }`，「加一筆固定收入」也用它。只是幫忙先填，不求全對：玩家看過才按。
- 沒有按：就沒有這筆收入，不催、不再提。之後想記，從銀行加。

## 7. 發薪日為什麼是每月 28 日（使用者 2026-12-23 同意）

開局 ¥3,100（現金 300、微信 150、銀行 2,650），2025-09-01 開始。每天生活費 ¥50；水電 ¥400（15 日）；房租 ¥2,500（月底）；助理一班 ¥180、一週五班，每月約 ¥3,800。每月開銷 ¥4,400，本來就比薪水多。沒有算買東西；逾期的帳單一有錢就付。

| 住處、第幾天上工 | 現在（當場領） | 每月 10 日發上個月 | 同左，第一個月月底先發一次 | **每月 28 日發到前一天為止** |
|---|---|---|---|---|
| 合租房，第 3 天 | 都付得出 | 9/30 房租差 ¥1,250，之後**每個月底都逾期** | 9 月過了，10/31 起每個月底逾期 | **都付得出**（11 月中最緊，快到 0） |
| 合租房，第 8 天 | 都付得出 | 同上 | 同上 | 房租都付得出；11/15、12/15 水電差不到 ¥100 |
| 合租房，第 15 天 | 11/30、12/31 房租差一點 | 同上，10/15 水電也逾期 | 同上 | 房租都付得出；三次水電晚幾天 |
| 宿舍（住宿費 ¥200） | 很寬裕 | 過得去，10/9 最低剩 ¥600 | 過得去 | 過得去，最低剩 ¥1,100–1,400 |

- 問題不是開局錢少，是「月底扣房租、隔月 10 日才發薪」：手上永遠少一個月的薪水。所以只有第一個月提早發救不了，10 月底還是付不出。
- **決定：每月 28 日發到前一天為止**（`payday: 28`；不做「發上個月的」那種選項，待發因此只要一個數字）。月底扣房租之前錢會到。和當場領比，結果差不多，仍然感覺得到「等發薪」。
- 預支當備案：9 月底已累積約 ¥3,600，正文談成就能先領。

## 8. 哪些工作每月發薪（資料在 `M9-stage-data`）

| 職業或職位 | 方式 | 哪一批 |
|---|---|---|
| 工作室助理（星橋「助理」、棉花糖「小助理」） | `month` | M9a |
| 主播（兩間工作室、自己開播） | `shift` | 不變 |
| 雲上會所 前台接待 | `month` | M9c |
| 雲上會所 陪侍、霓虹唱享 KTV 包廂服務員與陪唱 | `shift`（當場結） | M9c |
| 雲帆貿易公司 行政專員（`office_clerk`） | `month` | M10 |

現在的世界資料只有前兩種職業，沒有店員；以後加店員、辦公室類的都寫 `month`。

## 9. 要測的

1. 什麼都沒有時：同一個種子，事件、三種提示詞、面板、存檔和現在一字不差；舊存檔讀得進來，第一次入帳後正常。
2. 自訂收入：每天、每週、每月、月底、31 號遇到小月；開的當天不入帳；兩種寫法；同名再加一次；零人、負數、小數、文字、兩種都沒寫。
3. 一次等三十天和一天一天等，餘額、流水、人數相同（INV-51 的做法）。
4. 同一天入帳又扣房租：扣得到。2 月 28 日剛好也是月底那次也一樣。
5. 經營：一整期沒動少兩成；動過（只送 `income`）不少；`incomeCare` 給 `at` 也算動過，`more` 加在入帳之後，負數、小數、文字略過；剩 1 人再少就結束；整筆的 60 天前後各一天。
6. 每月發薪：班的 `pay` 與擲骰和當場領時完全相同；底薪進待發、小費當場；27 日晚上跨到 28 日的班跟著 28 日發，之後不會再發一次；一次等過兩個發薪日；一次上好幾班；`payday` 寫 31 遇到小月。
7. 結清：離職、換職位、合約到期、被解約各一次；續約（`renewed`）不結；同一筆不會再發。
8. 預支：一部分、全部、超過、沒有待發、兩份工作；撤銷；之後發薪少那麼多，前後總額不變。
9. 保底：有保底的職位改成 `month` 時，比較基準不變。
   既有的 `tests/M3-economy.test.ts`「帳務面板」那一條多一節「固定收入」，跟著改。
10. 重生成、重新判定、切換版本、倒回、存讀檔：待發與固定收入都對；玩家改過的人數在每個版本都在。
11. 貢獻的：`cut`、`skip`、0 人；沒有人貢獻時照跑。
12. 行事曆：提前七天出現、不重複、離職後取消。
13. 按過才記：`readDeal` 的表格測試（數字、逗號、萬、中文數字、沒有金額、沒有週期、主角付出去的）；萃取送 `amount` 被拒絕；變化那一行有表、按了多一筆、同一行不再有表；重生成之後那一行換了、按過記下的還在；改了名稱與金額再按；從銀行加一筆；不相干的重大決定（搬家、分手）沒有表。
