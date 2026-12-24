# rules-jobs

> 已決定（使用者 2026-12-24：AI-22 選甲、AI-60 照著排班）。設計取捨在 ADR 0063。

- 交給：A 段（核心）lic-architect；B 段（職業與組織）lic-feature。A 先做、合併後再開 B
- 目標：故事裡談成的普通工作，按了確認卡就真的能上班、領薪；談好的上班日記在工作上，「照常過幾天」照著排。
- 設計書出處：08 章 §2.3、§2.7、§2.8；01 章 §3.6；ADR 0063（和設計書不同的地方以 ADR 為準）；`dev/architecture.md` §39
- 層：A 核心（`kernel`、`pipeline`）；B 題材（`modules/common/{occupation,organization}`）
- 前置：
  - 第一批錯誤修正（AI-01、06、07、51、52、66、77、84）與直播規則那一批（禮物固定價、收入進銀行卡）都合併之後再開工。後者也改 `occupation/index.ts`（`ShiftTerms.bank`）。以合併後的程式為準，本單寫的函式名是 91f819a 的。
  - 和 `rules-housing` 不共用檔案，可以同時做。
- 可以改的路徑：
  - A：`engine/src/kernel/{types,kernel}.ts`、`engine/src/pipeline/{bookkeep,routine}.ts`、`engine/tests/rules-jobs-core.test.ts`、`dev/adr/0008-*.md`（補一段）、`dev/architecture.md`、`dev/invariants.md`
  - B：`engine/src/modules/common/{occupation,organization}/**`、`engine/tests/rules-jobs.test.ts`、`engine/tests/M5-organization.test.ts`（只改「沒有這個組織」那一條，如果有）
- 可以用的介面：
  - 查詢 `core.space.find(id 或名稱)`、`core.space.within(地點, 區域)`、`core.turn.mentions(字詞[])`、`economy.wage(工作的 key)`、`economy.payday()`、`economy.format(數字)`、`organization.get(名稱)`、`organization.at(地點)`、`organization.members()`（後三個在 occupation 裡查，查不到就當沒有）
  - 指令 `create_location { name, parentId?, description? }`、`settle_wage { ref }`、`accrue_wage`（現成，不用改）
  - kernel 匯出 `weekdayNames`、`calendarDate`、`parseClock`、`clipText`、`nameKey`、`stableUnit`、`dayStart`、`dayNumberOf`、`MINUTES_PER_DAY`
  - 照抄的寫法：星期的解析 `courses/data.ts` 的 `weekdaysOf`（複製過來，不能 import）；提到才送的萃取說明 `economy/income.ts` 的 `economy.income`（`tasks: ['extraction']`、`placement: 'state'`、指令 `unlisted: true`）；id 用「輪次＋名稱」也照它的 `add_income`
- 不可以做的事：
  - 不 import 其他模組；不改 `economy`、`body`、`hours`、`contract`；不改世界資料；B 不改核心。
  - 不替玩家入職：萃取、系統、導演都不行。
  - 不加薪水、時數的上下限，不判斷合不合行情（寫在提示詞）；程式只檢查結構。
  - 沒有故事工作、沒有上班日時：事件、擲骰、存檔、面板、提示詞和現在一字不差。
  - 不 commit。
- 完成時回報：改了哪些檔案；測試與 typecheck 結果；提示詞改了哪一句、為什麼；沒做的事。

---

## A 段：核心三處小改

### A1. 確認卡可以由萃取引起的後續提出

`ConfirmationDraft` 加一欄：

```typescript
/** 對方已經答應、只差主角點頭的事：由萃取引起的後續指令提出時也出確認卡（ADR 0063）。萃取直接送的照舊只記一行 */
card?: true
```

`kernel.ts` 後續指令那一段的條件，從「連鎖起點是 ui 或 intent」改成「ui、intent，或（extraction 而且 `major.card`）」。其他一律不動：tick、導演引起的照舊拒絕；萃取直接送的照舊 `holdDecision`。

### A2. 出了卡的事，`majorDecisions` 不再標一行

`bookkeep.ts` 的 `held` 現在是這一輪 `decision_unrecorded` 的文字；加上這一輪 `confirmation_requested` 的標題與摘要，和 AI 寫的 `majorDecisions` 有共同詞的就不標。

### A3. 夜班

`RoutineStep` 加一欄：

```typescript
/** 可以在就寢之後才開始（夜班）：做完才睡，睡滿同樣的時數 */
late?: true
```

`planDay` 的過濾從 `!x.last && x.start < bed` 改成 `!x.last && (x.start < bed || x.late)`。睡覺跟著往後，現成的寫法已經會。

### A 的測試（`rules-jobs-core.test.ts`，用 `testing/fixtures.ts` 的測試模組）

1. 萃取指令的後續送一個 `confirm` 回傳 `card: true` 的指令 → 有一筆確認請求，狀態沒有變；玩家回答確認 → 執行；拒絕 → 呼叫 `declined`；下一輪沒回答 → 作廢。
2. 同樣的指令沒有 `card` → 照舊被拒絕，理由不變。
3. 有 `card` 的指令由萃取直接送 → 只有 `decision_unrecorded`，沒有卡。
4. tick 與導演引起的後續，有 `card` 也拒絕。
5. 請求存讀檔後仍在；重生成這一輪之後請求跟著那一版走。
6. 出了卡、`majorDecisions` 又寫同一件事 → 變化面板只有卡，沒有「未記錄」那一行；寫的是另一件事 → 照標。
7. `late` 的事排在就寢之後：做完才睡、睡滿同樣時數、隔天從醒來的時間接著排。沒有 `late` 的照舊不排。
8. 沒有人用這兩個新欄位時，現有的 `confirm`、`subscribe`、`M10-routine` 測試全部不用改就通過。

---

## B 段：職業與組織

### B1. 資料

新檔 `occupation/story.ts` 放故事工作的型別、解析、指令、事件；`index.ts` 只接上。

```typescript
/** 故事裡談成的工作 */
export interface StoryJob {
  id: string            // `job${輪次}-${名稱加職稱的雜湊}`；也是 JobView.key
  name: string          // 店名（≤ 30 字）
  title: string         // 職稱（≤ 20 字）
  place: string         // 工作的地點 id
  pay: { amount: number; per: 'hour' | 'shift' | 'month' }   // 照談好的寫法存
  when: 'shift' | 'month'   // 做完當場給，或每月發薪日一起；per 是 month 時一定是 month
  hours: number         // 一班幾小時（1–24 的整數）
  since: GameTime
  offered?: GameTime    // 主角還沒答應：留到什麼時候。答應後拿掉
}

/** 上班日與時間：一份工作一筆，組織的工作也記在這裡 */
export interface JobSchedule {
  days?: number[]       // weekdayNames(calendar) 的索引，由小到大；省略＝每天
  from?: number         // 幾點開始（當天第幾分鐘）
  hours?: number        // 一班幾小時；只給組織的工作用（故事工作的寫在 StoryJob.hours）
}

interface OccupationState {   // 加兩欄，都可省略；第一次寫入才出現
  own?: StoryJob[]
  schedule?: Record<string, JobSchedule>
}
```

`JobView` 加三欄，都可省略：`shift?: ShiftSpec`（蓋掉職業的一班）、`days?: number[]`、`from?: number`。`parseJob`：`occupation` 可以是空字串，條件是同時有自己的 `pay` 與 `shift`；其餘檢查不變。`shiftOf` 先看 `job.shift`。`jobsOf` 收集完把 `schedule[key]` 併進去。

故事工作由 occupation 自己貢獻 `jobs`（只給已經答應的）：

| JobView | 值 |
|---|---|
| `key`、`title`、`workplace`、`orgName` | `id`、`title`、`place`、`name` |
| `occupation` | 空字串 |
| `shift` | `{ hours, stamina: round(30 × hours ÷ 8) }` |
| `pay` | `{ hourly: 換算, when }` |

換算成時薪（可以有小數，`payAt` 最後才取整）：`hour` 就是它；`shift` ＝ 金額 ÷ 時數；`month` ＝ 金額 × 12 ÷（52 × 一週幾天 × 時數），沒有上班日的當 7 天。所以談月薪的工作改了上班日，每班的錢會跟著變，整個月差不多；其他寫法不受上班日影響。

還沒答應、已經過了 `offered` 的，讀的時候當不存在；下一次寫 `own` 時順手清掉。不加 tick。

### B2. `note_job`（L2；來源 `extraction`、`system`；`unlisted: true`；`early: true`：先結清，正文又記的同一筆 `earn` 才擋得掉）

參數：`job?`、`place?`、`inside?`、`name?`、`title?`、`pay?`、`per?`、`when?`、`hours?`、`days?`、`from?`、`ended?`。

先整理參數：`per` 收 `hour`、`shift`、`day`（＝shift）、`month`、`week`（＝month，金額 ×52÷12 取整）；`when` 收 `shift`、`day`（＝shift）、`month`；`days` 收陣列或一句話（「週三、週五」「每天」），認不得的丟掉，七天都有當成沒寫，世界沒有星期時一律當沒寫；`from` 用 `parseClock`；`hours` 四捨五入成整數。

**哪一份工作**（`occupation/match.ts`，AI-95）：`take_job`、`work_shift`、`quit_job`、`note_job` 改條件、`leave_job` 轉接共用。依序看 id → 店名（組織名） → 職稱 → 店名＋職稱（有沒有「的」都算） → 店名或「店名＋職稱」的一部分（「咖啡店」→ 轉角咖啡），前一層有就不看後面的；對到兩份以上拒絕並寫是哪幾家（`work_shift` 另外照舊：只有一份在主角所在的地方就是它）。`take_job`、`quit_job` 指到這一輪已經答應、已經辭掉的那一份時當作做完了，不報錯也不換成別家；認出來的 `job` 換成 id，確認卡才收得掉。

依序判斷是哪一種：

1. **已經有的工作或邀約**：`job` 照下面「哪一份工作」的比對；對到兩份以上時（故事工作和組織的職位一起算），再用寫了的店名、地點分，分不出來就拒絕並寫是哪幾家（`take_job`、`quit_job` 一樣）。沒寫 `job` 時，店名相同、同一個地點（職稱不同也是它：同一家店換職稱改原本那份，不多出一份），或店名、地點是主角已經加入的組織（`organization.get(name)`、`organization.at(place)`）。
   - 有 `ended`：只收故事工作。發 `job_ended { id, name, why }`，有待發薪水就送 `settle_wage { ref: id }`。組織的工作拒絕「那裡的工作要照離職或解約」。
   - 故事工作：寫了的欄位和現在不同才發 `job_changed { id, before, after }`（職稱、薪水、時數、上班日；升職、換職位就是改職稱）。已經入職的直接生效。還沒答應的，條件變了 → 期限重算，再送一次 `take_job`（重新出卡）。
   - 組織的工作：只收 `days`、`from`、`hours`，寫進 `schedule`，發 `job_schedule_set { job, before, after }`；其他欄位不理。
   - 什麼都沒變：通過、不發事件、沒有事實、不再出卡。
2. **資料裡的組織**：`organization.get(name)` 找得到，或 `organization.at(place)` 不是空的，而且主角還不是成員。不建故事工作。有 `days`、`from` 或 `hours` → 先記進 `schedule[組織 id]`（簽約加入後就有）；都沒有 → 拒絕「那裡的工作要先應徵」。
3. **新的**：`name`、`title`、`pay`（大於 0 的數）、`per`、`hours` 都要有，缺的拒絕並寫缺什麼。地點省略＝目前地點；寫了而找不到 → 先 `dispatch('create_location', { name: place, parentId: inside? })`，再 `dispatch('note_job', 同樣的參數)`；第二次（來源是 `system`）還找不到就拒絕，不再試。
   - 發 `job_offered { job: StoryJob, schedule? }`（`offered` ＝ 現在＋7 天），事實「轉角咖啡答應用主角了（店員，時薪 ¥18，週三、週五、週六 17:00 起，一班 6 小時）」，接著 `dispatch('take_job', { job: id })`。

撤銷（`undo`）：`job_changed`、`job_schedule_set` 可以，只把那一次改到的欄位退回 `before`；同一欄後面又改過就不能撤銷，`canUndo` 寫理由（後一次先撤銷就可以）。`job_ended` 的 payload 帶整筆工作、上班日與有沒有待發：沒有待發的可以撤銷；結清過薪水的不行（`canUndo` 回「薪水已經結清了」，`wage_paid` 本來就不能退）。`job_offered` 不給撤銷，按「不去」就好。

### B3. `take_job { job }`（L1；來源 `ui`、`intent`、`system`）

- `validate`：找不到還沒答應的邀約 → 「沒有這份工作的邀約」。
- `confirm`：一律回傳草稿，帶 `card: true`。介面與玩家自己的話照一般規則直接執行，不會再問一次。

| 欄位 | 例 |
|---|---|
| `title` | 到轉角咖啡當店員 |
| `summary` | 轉角咖啡答應用主角了 |
| `consequences` | 時薪 ¥18，每月 28 日發薪 |
| | 一班 6 小時，精力約 −23 |
| | 週三、週五、週六，17:00 開始 |
| `confirmLabel`、`declineLabel` | 答應、不去 |
| `unanswered` | 不回答也可以：10 月 3 日前都能在「工作」分頁按「答應」 |

  薪水照談好的寫法（「時薪 ¥18」「一班 ¥150」「月薪 ¥4,000，照上班日算，沒去的不算」）；`when` 是 `shift` 寫「做完當天領」。沒有上班日、沒有時間的省略那一行。
- `resolve`：發 `job_taken { id }`，拿掉 `offered`；事實「主角成了轉角咖啡的店員」。`job_taken` 摘要同一句、`importance: 3`。
- `declined`：發 `job_dropped { id }`，事實「主角沒有接轉角咖啡的工作」。確認請求作廢（沒回答）不動邀約。

### B4. `quit_job { job }`（L1；來源 `ui`、`intent`、`system`）

- 還沒答應的 → 不去：發 `job_dropped`，不是重大決定。
- 已經入職的 → 辭職：`confirm`（沒有 `card`）標題「辭掉轉角咖啡的工作」，後果寫「待發的薪水 ¥X 今天結清」（有才寫）。發 `job_ended`，送 `settle_wage`。
- 組織的工作 → 拒絕「那裡的工作要用離職」。組織的離職仍是 `leave_job`。
- 意圖把辭掉故事工作寫成 `leave_job`（20/20 如此）：`organization` 的 `leave_job` 找不到組織時查 `occupation.quitting(org)`（id、店名、職稱、店名的一部分；都對不上而主角沒在任何組織時認手上唯一的一份），對到一份就送後續指令 `quit_job`（系統來源，所以照後續指令的規則：已經入職的出辭職卡，還沒答應的直接不去）。這一輪已經辭掉的不再做也不報錯；萃取送的照重大決定記「未記錄」；對到好幾份拒絕並寫是哪幾家。
- 訂閱 `org_left`：刪掉 `schedule[組織 id]`（發 `job_schedule_set`，`after` 是 null）。故事工作結束時在 reducer 裡一起刪。

### B5. 照常過幾天（貢獻點 `routine`）

現在的寫法只改這幾處；沒有 `days`、`from`、`hours` 的工作結果一字不差：

- `days` 有寫，當天的星期（`calendarDate(...).weekday`）不在裡面 → 這份工作今天不排。跨夜的班看開始那一天。
- `from` 有寫 → 從那時開始排滿一班，不看營業時段；不再從 9:00 找開門。04:00 以前的算那天夜裡（加一天），所以「大夜班 00:00」排在那天最後。
- 一班的長度：`schedule.hours ?? shiftOf(job).hours`，不超過一班。
- 「今天剩下的」用**開始那一刻**的日子判斷：開始那天就是今天才扣掉今天已經上的。
- `from` 有寫的那一步加 `late: true`。

### B6. 上班、面板、其他

- `work_shift` 不看上班日：沒排班的日子照樣能上，錢、精力照算。「上班」按鈕在沒排班的日子提示前面加「今天沒有排班；」。
- `planOf` 的拒絕理由：主角沒有工作、或這裡沒有主角的工作，而這裡有還沒答應的邀約時，寫「還沒答應轉角咖啡的工作」。
- 貢獻 `hoursPass`：主角已經入職的故事工作的地點與它裡面（`core.space.within`，照 organization 的寫法），`why`「主角在轉角咖啡工作」。
- 「上班」面板（`occupation.work`）：`when` 改成有工作或有邀約。邀約排最前面，標題「邀約：轉角咖啡」，備註「到 10 月 3 日」，一列條件，按鈕「答應」（`take_job`）、「不去」（`quit_job`）。故事工作的標題「店員」、備註店名，薪水那一列寫談好的寫法，不寫換算後的時薪；第一列附「離職」按鈕（`quit_job`）。每份工作（含組織的）有上班日或時間時多一列「上班日：週三、週五、週六，17:00 起」。
- 分頁角標：有等回覆的邀約時顯示數量，照 `contract` 的寫法。
- 狀態區（正文、意圖解析）：`jobLine` 後面加上班日；邀約另列一行「談好、等主角答應的工作：轉角咖啡店員（id：job12-…），時薪 ¥18，週三、週五、週六 17:00 起，到 10 月 3 日。主角還沒答應，不要寫成已經在那裡上班」。id 只給意圖解析與萃取。
- `organization` 的 `apply_job`：`org` 有寫但資料裡沒有 → 通過，不是重大決定，事實「去〈寫的名稱〉應徵」；要正文寫清楚的（對方怎麼回答、職稱、薪水、上班的日子）寫在鉤子（ADR 0071）。`org` 沒寫、這裡也沒有組織時照舊拒絕「這裡沒有可以應徵的地方」。

### B7. 提示詞

**萃取**：片段 `occupation.jobs`（`tasks: ['extraction']`、`placement: 'state'`）。有故事工作或邀約、或有上班日、或 `core.turn.mentions` 到這些字才送：打工、兼職、時薪、日薪、月薪、底薪、薪水、上班、排班、班表、輪班、早班、晚班、夜班、試用、錄取、錄用、入職、面試、應徵、招人、辭退、開除、缺人、缺不缺人、缺工、人手、請人、招工、招聘、招募、徵人、工讀、工資、工錢、薪資、僱、雇、當班、值班、顧店、明天來、明天過來、試一天、試幾天、試做（真 AI 複測：只說「缺人」「明天來」時說明沒送出去，0/10）。

片段先列「現在的工作」：id、店名或組織名、職稱、上班日；再列等答應的邀約；接著這一段（草稿，B 段照真 AI 的結果調字）：

> 談好的工作用 note_job 記，兩種情形：
> 1. 店家、老闆真的答應用主角了（講好要來上班，試用也算），而且上面沒有這份工作：place 工作的地方（主角正在那裡就省略；不在那裡寫地點的 id 或名稱）、name 店名、title 職稱、pay 多少錢、per（hour 一小時、shift 一班或一天、month 一個月）、when（day 做完當天給、month 每月發薪；一週一結也寫 month）、hours 一班幾小時、days 一週哪幾天（例 ["週三","週五","週六"]）、from 幾點開始（例 "17:00"）。正文沒說的照這種工作常見的估（兼職三、四天，全職五天），每一欄都要寫。
> 2. 上面已經有的工作，正文講定了上班日、上班時間、一班多久，或談好了新的薪水：job 寫 id，只寫講定的那幾項。店家不用主角了、店收了（id 是 job 開頭的）：job 寫 id，ended 寫原因；沒領的薪水遊戲會結清，不要再用 earn。
> 還在面試、等通知、只是問問、別人建議、只做一次的零工（拿到錢用 earn）都不記。主角答應了沒有不用管，遊戲會問玩家；用了 note_job，就不要再寫進 majorDecisions 與 facts，也不要用 add_income。

`EXTRACTION_TEXT`（上班的收入由引擎算）不變。

**放哪一組**：另有人在量測把萃取依系統拆開。這一段屬於「工作」：要和 `occupation`、`organization` 的萃取說明，以及 `economy.income` 裡薪水的那幾句放在同一個請求，不然同一份薪水會被兩邊各記一次（`note_job` 與 `earn`、`add_income`）。結果出來之前先照現在的方式，放事件與狀態那一段的狀態片段。

**意圖解析**：`occupation.intent` 在有故事工作或邀約時接一句：

> 「談好、等主角答應的工作」：玩家說答應、要去那裡上班 → 先 take_job（job 寫 id），接著照玩家說的做（例：再 move、work_shift）。說要去上那份工作的班（開店班、晚班、第一天）就是答應：邀約是咖啡店店員，「我去上開店班」→ take_job（job 寫那份邀約的 id），再 work_shift（不在店裡時中間加 move）。玩家說不去 → quit_job；玩家還在猶豫就都不用。
> 故事裡的店（上面的邀約、「工作」裡 id 是 job 開頭的）不是組織：辭職、不做了一律用 quit_job（job 寫 id），不要用 leave_job。例：「我不做咖啡店了」「我跟店長說我要辭職」→ quit_job。

`occupation.intent` 的 `when` 也要包含只有邀約的情形。有故事工作或邀約時，`organization` 的「說辭職、離開 → leave_job」後面接「（故事裡的店不是組織，辭那份用 quit_job）」。`organization` 的 `INTENT_TEXT` 在 apply_job 那句後面接：「狀態區沒有的店也可以應徵，org 寫店名。」

### B8. B 的測試（`rules-jobs.test.ts`；世界用 `lustincity` 的資料與一個沒有組織的小世界各一組）

談成與答應：

1. 萃取 `note_job`（全部欄位）→ 有邀約、有確認卡、`occupation.jobs` 是空的、上班被擋「還沒答應…」、照常過一天不排。
2. 確認 → `occupation.jobs` 有它；上滿一班：時間、精力、當天領或待發的金額正確。
3. 拒絕 → 邀約不見；沒回答 → 卡作廢、邀約還在、「工作」分頁按「答應」可以入職；過 7 天 → 邀約不見。
4. 意圖解析同一輪送 `take_job`＋`work_shift` → 兩個都成立。
5. 三種寫法的薪水：時薪 18.5×6 小時、一班 100÷8 小時、月薪 4,000 一週五天八小時；一班的錢加起來等於談好的；月薪上滿四週約等於 4,000 × 12 ÷ 52 × 4。
6. 地點還不存在 → 先建地點、再記，只有一份邀約、一張卡；`inside` 寫錯也不會一直重試。
7. 結構：缺欄位、金額 0 或文字、時數 0 → 拒絕並寫缺什麼；`per: 'week'`、`days: '週三、五'`、`days` 有認不得的字 → 照規則整理。

不重複、不越界：

8. 同一家店再送一次同樣的 → 沒有事件、沒有新卡；條件變了 → 邀約換成新的、再出一次卡；已經入職的調薪 → 直接改，本輪變化看得到、可以撤銷。
9. 店名或地點是資料裡的組織 → 不會有故事工作；帶上班日的先記下，之後簽約加入就照著排；已經加入的組織，職稱寫得不一樣也不會多出一份。
10. `ended`、辭職 → 待發的薪水當天結清一次；沒有待發的 `ended` 可以撤銷，撤銷後工作與上班日回來；`leave_job` 之後那份工作的上班日不見；組織的工作不能用 `quit_job`。
11. 萃取、系統、導演直接送 `take_job` → 都不會入職。

上班日：

12. 週三、五、六，照常過 7 天 → 只排三班；薪水是三班的；沒寫上班日的另一份工作照舊每天排。
13. 沒排班的日子自己按上班 → 可以上，錢照算，按鈕提示寫了「今天沒有排班」。
14. 夜班 22:00 八小時、大夜班 00:00 八小時：照常過三天排三班，每班都是整班；隔天醒來時間往後。
15. 組織的工作寫 19:00、五小時 → 照常過從 19:00 上五小時；自己按上班仍可做滿一班。

一致與相容：

16. 重播、重生成、再記一次、倒回、存讀檔：工作、上班日、待發薪水一致，不重複。
17. 舊存檔（沒有 `own`、`schedule`）讀進來：一整週照常過、上班、面板、提示詞和改之前一字不差。
18. 不載入 `organization`、不載入 `economy` 時都能跑。
19. `apply_job` 寫資料裡沒有的店 → 通過、有事實、沒有確認卡；什麼都沒寫、這裡沒有組織 → 照舊拒絕。
20. 分層檢查（`layers.test.ts`）與提示詞字眼檢查（`age-words.test.ts`）通過。

---

## 真 AI 要測的（B 合併前；lic-tester-whitebox，走 Claude Code 額度）

萃取用固定的正文各重送 10 次；門檻寫在後面。

| 情境 | 要看到 | 門檻 |
|---|---|---|
| 咖啡店長說「週三五六晚班，五點到十一點，時薪十八，月底結」 | `note_job` 每一欄都對 | 9/10 |
| 快遞站說「明天來」，薪水、時數沒說 | 有記，每一欄都有合理的數字 | 9/10 |
| 便利店大夜班，日領 | `from`、`when: day` 對 | 9/10 |
| 還在面試、只是問問、朋友建議（各 10 次） | 不記 | 最多記錯 1/20 |
| 幫人搬一次家拿 200 | 用 `earn`，不用 `note_job` | 9/10 |
| 工作室簽約時講「週三、五、六，晚上七點，大概到十二點」 | 記到那份工作的上班日，不建新工作 | 10/10 |
| 已經入職，下一輪又提到薪水與班表 | 不再出卡 | 10/10 |
| 店長說「你明天不用來了」 | `ended` | 9/10 |
| 發薪、日領那一輪的正文寫到拿錢 | 沒有另外記 `earn` | 9/10 |

意圖解析各 10 次：「好，我明天來上班」→ 確認或 `take_job`；「我去上開店班」→ `take_job`＋`work_shift`；「我再想想」→ 都沒有；「我不做咖啡店了」→ `quit_job`；「我去巷口那家咖啡店應徵」→ `apply_job` 或直接照正文走，不被擋。

短局：窮學生開局 → 正文裡找咖啡店打工 → 確認卡 → 上一班 → 照常過 7 天 → 過發薪日。看確認卡的字、「工作」分頁、上了幾班、28 日入帳的數字是不是等於各班相加、有沒有重複入帳。另一局：工作室簽約時講班表 → 照常過 7 天只上那幾天。

## 完成後要改的文件

- 設計書（交 general-purpose，和 B 同一次提交）：08 章 §2.2 換成故事工作；§2.3 `JobView` 新欄位、「敘事中的加薪之後再做」改掉；§2.7 拒絕理由、上班日與夜班（「不做行事曆自動排班」仍成立）；§2.8 故事工作的發薪；§3.1 註明故事裡的店不是組織；01 章 §3.6 的表加一列「萃取，對方已經答應（`card`）→ 出確認卡」。
- A 段自己改：ADR 0008 補一段；`dev/architecture.md` 檢查表第 4 點、§39、貢獻點 `jobs` 與 `routine`；`dev/invariants.md` 的 INV-7、INV-123 與預留的 INV-126、127（B 完成時移到上表）。
- `dev/bugs/2026-12-23-AI-22.md`、`AI-60.md` 的狀態。
