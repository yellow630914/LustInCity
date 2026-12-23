# M5-contract

- 交給：lic-feature（題材模組）
- 目標：合約系統：範本、有期限的邀約、細讀、簽約（重大決定）、換約、解約、條款的連動（分成、時數、保底、墊付扣款、違約金、一次付清、預付租金、押金）、隱藏條款（摺疊、細讀、你見過這條、幾十天後發作）。
- 設計書出處：06 章 §6（全部）、待確認 8；08 章 §5.4–5.5；01 章 §3.6；`dev/adr/0042-M5組織職業合約住處的模組設計取捨.md` §2、§5、§6；`dev/work/M5-overview.md` §3.2、決定 D6–D9
- 層：題材（`engine/src/modules/common/contract/`）
- 前置：M5-support（`charge`、`end_expense`、`add_expense` 的系統參數）。
- 可以改的路徑：
  - `engine/src/modules/common/contract/**`（新）
  - `engine/tests/`（把 `engine/tests/pending/M5-contract.test.ts` 移到 `engine/tests/M5-contract.test.ts`）
  - `dev/invariants.md`（INV-62、INV-63 移到上表；INV-61 的合約部分）
- 可以用的介面：`kernel/index.ts`（`stableUnit`、`periodIndex`、`MINUTES_PER_DAY`、`calendarDate`、`nameKey`、`clipText`…）；查詢 `economy.balance`、`economy.format`、`body.stamina`、`core.space.find`（都可選）；後續指令 `charge`、`earn`、`add_expense`、`end_expense`（`economy`）、`modify_stamina`、`modify_stress`（`body`）。
- 不可以做的事：
  - 不 import 其他模組；不認得組織、住處、職業（只認得 `party`、`subject`、`position` 這些字串，與 `shift_worked` 的 payload）。
  - 不做議約、合約期限、附件、行事曆排班、自動罰款或自動解約（決定 D7、D8）。
  - 簽約與解約不能由萃取、系統、導演執行（重大決定，INV-61）。
  - 不改 `modules/common/index.ts`。
- 驗收測試：`engine/tests/pending/M5-contract.test.ts` 全部通過；`npm test`、`npm run typecheck` 不變紅。
- 完成時回報：改了哪些檔、測試結果、和這張單不一樣的地方。

## 1. 資料

```typescript
/** 一個數，或一個範圍：範圍照邀約的 terms.tilt 內插（0 → 第一個、1 → 第二個；預設 0.5） */
type Amount = number | [number, number]

export interface ClauseDef {
  /** 條款編號，例："6.3" */
  number: string
  /** 引擎執行的類型（§3）；其他字串或省略＝敘事條款（只顯示原文） */
  type?: string
  /** 條文原文。{名稱} 換成參數（整數加千分位），{名稱%} 換成百分比（0.2 → 20%） */
  text: string
  params?: Record<string, Amount>
  /** true：隱藏（摺疊在附件）；數字：對方的透明度（terms.transparency）低於它時隱藏 */
  hidden?: boolean | number
  /** 幾天後發作（簽約時定下日子：範圍用 stableUnit）；任何條款都可以有 */
  trigger?: { afterDays: Amount; text: string; stress?: number }
}

export interface ContractTemplate {
  id: string
  /** 合約的種類（employment、lease……開放）：同一方、同一 kind、同一標的的新合約取代舊的 */
  kind: string
  title: string
  /** 細讀要幾分鐘（預設 20） */
  readMinutes?: number
  /** 邀約幾天內有效（預設 3） */
  days?: number
  clauses: ClauseDef[]
}

/** world.modules.contract */
export interface ContractData { templates: ContractTemplate[] }

/** world.start.modules.contract：開局就有的合約（例：老小區的租約）。不扣錢、不加支出（開局資料自己寫好） */
export interface ContractStart {
  contracts: { id: string; template: string; party: string; partyName?: string; subject?: string; position?: string; positionTitle?: string; termDays?: number }[]
}
// termDays（可省略，≥ 1）：開局起幾天後到期；到期那天的日結照既有的結束流程（押金退回、停扣、撤門卡、搬出）
// 續約：有到期日的租約，到期前 10 天起玩家可以對現住處 ask_lease，房東給一份續約的邀約（offer.renews）；
// 簽了只把到期日往後延一期（同 termDays），條款、房租照舊，不另收押金與預付。到期日之後的那期房租不扣
```

`checkData`：範本 id 唯一；`kind`、`title` 非空；條款編號在同一個範本裡唯一；`text` 裡的每個 `{名稱}`／`{名稱%}` 都有參數；§3 的類型有它要的參數；`hidden` 是布林或 0–100；`trigger.afterDays` 是 ≥ 1 的整數或範圍；開局合約的 id 唯一、範本存在。沒有資料時沒有範本（什麼邀約都送不出去）。

## 2. 狀態

```typescript
export interface Clause {
  number: string
  type?: string
  /** 換好參數的條文 */
  text: string
  params: Record<string, number>
  hidden: boolean
  /** 主角細讀過（或發作、解約時攤開） */
  read: boolean
  /** 簽約時定下（合約才有）：哪一天發作 */
  trigger?: { at: GameTime; text: string; stress?: number }
  triggered?: GameTime
}

export interface Offer {
  id: string                 // 'of' + 序號
  template: string
  kind: string
  title: string
  party: string
  partyName?: string
  subject?: string
  position?: string
  positionTitle?: string
  from?: string
  at: GameTime
  expires: GameTime
  /** 簽約時要用的觸發天數範圍（照抄範本） */
  clauses: (Clause & { afterDays?: Amount })[]
}

export interface Contract {
  id: string                 // 'ct' + 序號；開局的用資料給的 id
  template: string
  kind: string
  title: string
  party: string
  partyName?: string
  subject?: string
  position?: string
  positionTitle?: string
  signedAt: GameTime
  status: 'active' | 'ended'
  endedAt?: GameTime
  endReason?: 'replaced' | 'player' | 'party'
  clauses: Clause[]
  /** 墊付款還沒扣完的（debt_offset 的 total 合計；換約時併進新合約） */
  owed: number
  breaches: { period: number; number: string; note: string }[]
}

export interface ContractState {
  contracts: Contract[]
  offers: Offer[]
  /** 合約 id → 月份（periodIndex 'month'）→ 上班的分鐘與收入（shift_worked）；只留最近 3 個月 */
  progress: Record<string, Record<number, { minutes: number; pay: number }>>
}
```

**參數與觸發日子在邀約與簽約時定下**（INV-62）：

- 邀約時：`Amount` → `a + (b − a) × tilt`（兩端都是整數時四捨五入，否則取到小數兩位）；`hidden` → `true` 或 `transparency < n`（沒有 `terms.transparency` 時當 100）；條文換好參數。
- 簽約時：`trigger.at = signedAt + days × MINUTES_PER_DAY`，`days` 是整數或 `a + floor(stableUnit(seed, 'contract:' + 合約 id + ':' + 編號) × (b − a + 1))`。
- 開局的合約：`tilt` 0.5、`transparency` 100、`signedAt` 是開局時間，同樣定下觸發日子。

**看得到的條款**（`visible(ctx, c, party)`）：`!hidden || read || triggered || 收集到 contractInsight(party)`。看不到的只算數量（「還有 N 條附件沒細讀」）。**介面、prompt、確認卡都只用看得到的**（INV-63）。

## 3. 引擎執行的條款

| type | 參數 | 什麼時候 | 做什麼 |
|---|---|---|---|
| `revenue_share` | `share`（0–1，主角拿的） | 上班 | 貢獻 `shiftTerms`：`job.contract` 是這份合約時 `{ share, why: '〈title〉第 N 條' }` |
| `min_hours` | `hours`（每月） | 每月 | 上個月的分鐘 < `hours × 60`：`hours_checked { met: false }`、事實與鉤子都是「〈title〉第 N 條：時數不足（上個月 X 小時，要 Y 小時）」；簽約的那個月不算 |
| `guarantee` | `amount` | 每月 | 簽約的那個月不算（不按比例補）；有 `min_hours` 且沒達到、或那個月有違約記錄（`note_breach` 的 `period`）→ 不發；否則補 `amount − 上個月的收入`（> 0 時 `earn`，`what` 含「第 N 條」） |
| `debt_offset` | `total`、`monthly` | 每月 | `owed > 0`：扣 `min(monthly, owed)`（`offset_charged` ＋ `charge`） |
| `penalty` | `amount` | 主角解約 | `charge` |
| `fee` | `amount` | 簽約 | `charge` |
| `rent` | `amount`、`prepay?`（預付幾個月，預設 0） | 簽約、結束 | 簽約：`prepay > 0` 時 `charge amount × prepay`；`add_expense`（每月、`locked`、`ref` 合約 id、`start` 簽約後 `prepay × 30` 天）。結束：`end_expense { ref }` |
| `deposit` | `amount` | 簽約、結束 | 簽約：`charge`；結束：理由不是 `player` 時 `earn` 退回 |

錢的後續指令都在有 `economy` 時才送；`what` 寫「〈title〉第 N 條……」。

## 4. 指令

### 4.1 `offer_contract`（L2；`sources: ['system', 'director']`）

參數：`template`、`party`、`partyName?`、`subject?`、`position?`、`positionTitle?`、`from?`、`days?`、`terms?: { tilt?: number; transparency?: number }`。

- `validate`：範本存在「沒有這個合約範本」；`party` 是 1–60 字的字串；`days` 有寫時是 1–30 的整數；同一個範本、`party`、`subject` 已經有邀約「已經有這份邀約」、已經有生效中的合約「已經簽了這份合約」。`terms` 的數字超出範圍時夾到範圍（不拒絕）。
- `resolve`：`offer_made { offer }`；事實「〈partyName ?? party〉提出〈title〉（N 天內回覆）」。

### 4.2 `read_contract`（L1；`sources: ['ui', 'intent']`；`label` 細讀合約）

參數：`target`（合約或邀約的 id 或名稱）。

- `validate`：找得到生效中的合約或邀約「沒有這份合約」；條款都讀過了「已經細讀過了」。
- `resolve`：`time_advanced { minutes: readMinutes ?? 20 }`；`contract_read { target, kind: 'offer' | 'contract' }`（每一條 `read = true`）；有 `body` 時 `modify_stamina { delta: -5, reason: '細讀合約' }`；事實「細讀了〈title〉」，原本看不到的條款再加一句「〈title〉的附件裡還有：第 6.3 條（條文）……」。

### 4.3 `sign_contract`（L1；`sources: ['ui', 'intent', 'extraction']`；`label` 簽約；**重大決定**）

參數：`offer`（邀約的 id 或名稱）。

- `validate`：邀約存在「沒有這份邀約」。
- `plausibility`（世界規則）：有 `economy` 時，簽約要先付的（`fee` ＋ `rent × prepay` ＋ `deposit`）大於 `economy.balance()` →「錢不夠：簽約時要先付 ¥X」。
- `confirm`：一律回傳（萃取送的由 kernel 記成待決定；意圖解析標了 `ask` 的變成確認請求；介面與意圖解析直接執行）：
  - `title`「簽下〈title〉」；`summary`「和〈partyName〉簽〈title〉」
  - `consequences`：看得到的條款各一句（分成「分成：主角拿 20%」、時數「每月至少 120 小時」、保底「保底 ¥4,000（時數達標時）」、墊付「前期投入 ¥X，每月從錢裡扣 ¥Y」、違約金「自己解約要賠 ¥X」、一次付清「簽約時付 ¥X」、租金「月租 ¥X（先付 N 個月）」、押金「押金 ¥X」）；要取代的合約「取代〈舊合約的 title〉」；有職位「職位：〈positionTitle〉」；有看不到的「還有 N 條附件沒細讀」。**看不到的條款的內容不寫**。
- `resolve`：
  1. 新合約 id `ct` + 序號；條款照抄邀約、定下觸發日子；`owed` ＝ `debt_offset.total` 的合計。
  2. **換約**：生效中、`party` 相同、`kind` 相同、`subject` 相同（都沒有也算相同）的合約，各發 `contract_ended { id, reason: 'replaced', contract }`，做結束的連動（`rent` 停、`deposit` 退），`owed` 併進新合約。
  3. `contract_signed { contract, offer: 邀約 id, replaces: 合約 id[] }`（邀約拿掉）。
  4. 簽約的連動（§3）；事實「簽下〈title〉」。

### 4.4 `decline_offer`（L1；`sources: ['ui', 'intent']`；`label` 拒絕邀約）

參數：`offer`。邀約存在「沒有這份邀約」。`offer_declined { offer }`；事實「拒絕了〈partyName〉的〈title〉」。不是重大決定；沒有引擎的後果（決定 D6）。

### 4.5 `terminate_contract`（L1；`sources: ['ui', 'intent', 'extraction']`；`label` 解約；**重大決定**）

參數：`contract`（id 或名稱）。

- `validate`：生效中的合約「沒有這份合約」。
- `confirm`：`title`「解除〈title〉」；`consequences`：違約金「要賠 ¥X（第 N 條）」、`owed > 0`「還沒扣完的墊付 ¥Y 一次付清」、押金「押金 ¥Z 不退」、租金「房租停止」。**解約時一切攤開**：違約金即使是隱藏條款也寫（發作就在這一刻）。
- `resolve`：`contract_ended { id, reason: 'player', contract }`（每一條 `read = true`）；`charge` 違約金、`charge` 剩下的 `owed`；`rent` 停；押金不退；事實「解除了〈title〉」。

### 4.6 `end_contract`（L2；`sources: ['extraction', 'system', 'director']`；`label` 合約終止）

對方終止（開除、趕走、到期）。參數：`contract`、`note?`。不是主角的決定，不是重大決定。`contract_ended { id, reason: 'party', note, contract }`；`rent` 停、押金退、`owed` 不追；事實「〈title〉被對方終止（note）」。不能撤銷。

### 4.7 `note_breach`（L2；`sources: ['intent', 'extraction', 'system', 'director']`）

參數：`contract`、`clause`（編號）、`note`。合約與條款存在。`clause_breached { contract, number, note, period }`；事實「違反了〈title〉第 N 條：note」。可以撤銷（拿掉那一筆）。

## 5. 事件

| 事件 | payload | 摘要 | 撤銷 |
|---|---|---|---|
| `offer_made` | `{ offer }` | 「〈party〉提出〈title〉」 | 不能 |
| `offer_declined` | `{ offer }` | 「拒絕了〈title〉」 | 不能 |
| `offer_expired` | `{ offer }` | 「〈title〉的邀約過期了」 | 不能 |
| `contract_read` | `{ target, kind }` | 「細讀了〈title〉」 | 不能 |
| `contract_signed` | `{ contract, offer, replaces }` | 「簽下〈title〉」（`importance` 4） | 不能 |
| `contract_ended` | `{ id, reason, note?, contract }` | 「〈title〉終止」 | 不能 |
| `clause_triggered` | `{ contract, number, text }` | 「〈title〉第 N 條生效」（`importance` 4） | 不能 |
| `clause_breached` | `{ contract, number, note, period }` | 「違反〈title〉第 N 條」 | 能 |
| `hours_checked` | `{ contract, number, period, minutes, needed, met }` | 沒達到時「〈title〉第 N 條：時數不足」；達到時沒有摘要 | 不能 |
| `offset_charged` | `{ contract, amount }` | 沒有（扣款的事實由 `charge` 寫） | 不能 |
| `work_counted` | `{ contract, period, minutes, pay }` | 沒有（`hidden`） | 不能 |

**約定**：`contract_signed.contract` 與 `contract_ended.contract` 是完整的 `Contract` 複本；`organization` 讀 `party`、`kind`、`position`、`positionTitle`、`id`，`housing` 讀 `kind`、`subject`、`id`。

## 6. tick、訂閱、貢獻、收集

- tick `contract.daily`（每天）：過期的邀約 → `offer_expired`、事實；生效中的合約裡 `trigger.at ≤ 現在` 而且還沒發作的條款 → `clause_triggered`（`triggered` = 現在、`read = true`）、事實「〈title〉第 N 條生效：〈trigger.text〉」、**鉤子**「〈title〉第 N 條生效了：〈trigger.text〉（條文：〈text〉）」、有 `body` 且有 `stress` 時 `modify_stress`。
- tick `contract.monthly`（每月；月初結算上個月；一次跨過好幾個月時每個月各算一次，照 `economy.monthly` 的寫法）：對每份生效中的合約做 §3 的 `min_hours`、`guarantee`、`debt_offset`（`debt_offset` 簽約的那個月也扣）。`hours_checked` 達標時也發（`met: true`），簽約的那個月不發。
- 訂閱 `shift_worked`：`payload.contract` 是生效中的合約 → `work_counted`（累加到那個月）。
- 貢獻 `shiftTerms(job)`：見 §3。
- 收集 `contractInsight(party) → { why: string } | null`：有任何一個就把 `party` 的隱藏條款當成看得到，介面標「你見過這條」（`seen: true`）。

## 7. 查詢、面板、prompt

| 查詢 | 回傳 |
|---|---|
| `contract.contracts()` | 生效中的合約（複本） |
| `contract.get(id)` | 任一份合約（含已結束；id 或名稱，名稱只找生效中的）或 `null` |
| `contract.offers()` | 邀約（複本） |
| `contract.offer(id)` | 邀約或 `null`（id 或名稱） |
| `contract.view(id)` | `{ id, title, party, partyName?, kind, status: 'offer' \| 'active' \| 'ended', expires?, clauses: { number, type?, text, seen?, triggered? }[], folded: number }`：只有看得到的條款 |
| `contract.active(party, kind?)` | 這一方生效中的合約（複本） |
| `contract.preview(template, terms?)` | 照範本試算（不建立邀約）：`{ title, kind, clauses: Clause[], upfront, monthly } \| null`；`upfront` 是簽約要先付的（`fee` ＋ `rent × prepay` ＋ `deposit`），`monthly` 是 `rent` 的合計。給看房的提示與地圖註記 |

- 分頁：宣告 `{ id: 'contracts', title: '合約', icon: 'file', order: 28 }`（`housing` 也宣告同一個）。
- 面板 `contract.list`（分頁 contracts）：「邀約」一節一份（期限、看得到的條款、「附件：還有 N 條沒細讀」；按鈕：細讀 `read_contract { target }`、簽字 `sign_contract { offer }`、拒絕 `decline_offer { offer }`）；「生效中」一節一份（條款、發作過的標「已生效」、見過的標「你見過這條」；按鈕：細讀（還有摺疊的時）、解約 `terminate_contract { contract }`）。
- prompt（狀態；正文、意圖解析、萃取）：
  - 「合約：〈title〉（和〈partyName〉，id）：〈看得到的條款各一句〉；還有 N 條附件沒細讀」
  - 「邀約（等主角回覆）：〈title〉（〈partyName〉，id，到〈日期〉）：……」
  - 意圖解析加：「簽約 `sign_contract { offer }`、細讀 `read_contract { target }`、拒絕 `decline_offer { offer }`、解約 `terminate_contract { contract }`；玩家話裡有猶豫時標 `ask`」。
  - 萃取加：「簽約、解約是主角的重大決定：萃取不要記。對方終止合約（開除、趕走）用 `end_contract`；主角做了違反條文的事用 `note_breach`」。

## 驗收（`engine/tests/pending/M5-contract.test.ts`）

- 邀約：系統送的參數照 `tilt` 內插、條文換好、隱藏依透明度；意圖解析送的被拒絕；過期。
- 看得到的：`view` 只給沒隱藏的、`folded` 數量；細讀花時間、攤開；`contractInsight` 讓隱藏條款標「你見過這條」。
- 簽約：介面送的直接執行、觸發日子在範圍內；萃取送的不執行；意圖解析 `ask` 的確認卡寫看得到的條款、不寫看不到的。
- 換約：同一方同一種的舊合約 `replaced`、`owed` 併進來。
- 租約：先付的錢、鎖住的月租（`start` 在預付之後）、錢不夠時被拒絕；主角解約停房租、押金不退；對方終止退押金。
- 解約：違約金付不起變逾期帳單。
- 每天：條款在日子到了發作（事實、鉤子、攤開）。每月：時數不足（簽約當月不算）、保底補差額、墊付扣到完。
- `shiftTerms`、prompt 不含看不到的條文、開局合約、重播一致。
