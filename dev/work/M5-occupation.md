# M5-occupation

- 交給：lic-feature（題材模組）
- 目標：職業與上班：職業資料、`work_shift`（批次上班：逐小時模擬、中斷交棒、收入、精力、時間）、「上班」按鈕（安靜的一輪）。主角有哪些工作、會被什麼打斷、分成多少，由別的模組用貢獻點告訴它（它不認得組織與合約）。
- 設計書出處：08 章 §2.1、§2.3；01 章 §3（批次動作、中斷交棒）；02 章 §2.2.2、§5；`dev/adr/0042-M5組織職業合約住處的模組設計取捨.md` §3–§4；`dev/work/M5-overview.md` §3.1
- 層：題材（`engine/src/modules/common/occupation/`）
- 前置：M5-core。
- 可以改的路徑：
  - `engine/src/modules/common/occupation/**`（新）
  - `engine/tests/`（把 `engine/tests/pending/M5-occupation.test.ts` 移到 `engine/tests/M5-occupation.test.ts`）
  - `dev/invariants.md`（INV-64 移到上表；INV-67 補工資的落點）
- 可以用的介面：`kernel/index.ts` 的一切（`stableUnit`、`periodIndex`、`dayNumberOf`、`spaceAfter`…）；查詢 `core.space.within`、`core.space.find`、`body.stamina`（可選）、`economy.format`（可選）；後續指令 `earn`（`economy`）、`modify_stamina`（`body`）。
- 不可以做的事：
  - 不 import 其他模組；不讀組織、合約的狀態（只用貢獻點 `jobs`、`shiftRisks`、`shiftTerms`）。
  - 不做 AI 新建職業（`create_occupation`，決定 D13）、跨天的批次、行事曆排班、底薪月結、場景模式 `work_shift`（C18）。
  - 不改 `modules/common/index.ts`。
- 驗收測試：`engine/tests/pending/M5-occupation.test.ts` 全部通過；`npm test`、`npm run typecheck` 不變紅。
- 完成時回報：改了哪些檔、測試結果、和這張單不一樣的地方。

## 1. 資料（`world.modules.occupation`）

```typescript
/** 一個數，或一個範圍（每份工作在範圍裡的落點依存檔種子固定，stableUnit） */
type Amount = number | [number, number]

export interface OccupationDef {
  id: string
  name: string
  aliases?: string[]
  /** formal / service / gig / gray / underground（開放；給 AI 與之後的場所風聲） */
  category: string
  pay: {
    /** 時薪（元） */
    hourly?: Amount
    /** 每小時的流水／業績（元）：主角拿多少看分成（合約的 shiftTerms.share 優先，其次 commission） */
    revenue?: Amount
    /** 主角拿流水的比例（0–1） */
    commission?: Amount
    /** 每小時的小費（元） */
    tips?: Amount
  }
  /** 一班幾小時、扣多少精力；省略時用類別的預設 */
  shift?: { hours: number; stamina: number }
  /** 給 AI：工作內容、常見情況、行話（≤ 300 字） */
  description: string
}

export interface OccupationData {
  occupations: OccupationDef[]
  /** 類別 → 一班的預設；沒有的類別用 { hours: 8, stamina: 30 } */
  categories: Record<string, { hours: number; stamina: number }>
}
```

`checkData`：id 唯一、非空；`name` 非空；金額是 ≥ 0 的有限數，範圍是兩個這樣的數；`commission` 在 0–1；`shift.hours` 是 1–16 的整數、`stamina` 在 0–100；`description` ≤ 300 字。沒有資料時是空的（沒有職業，什麼工作都上不了）。

## 2. 主角的工作：收集貢獻點 `jobs`

```typescript
/** 貢獻點 jobs（這個模組收集；沒有參數）的值：JobView[] */
export interface JobView {
  /** 這份工作的鍵（全遊戲唯一；organization 用組織 id） */
  key: string
  /** 職位名稱（給人看） */
  title: string
  /** 職業 id */
  occupation: string
  /** 工作的地點 id：主角在它或它的下層（core.space.within）才能上班 */
  workplace: string
  org?: string
  /** 組織的名稱（意圖解析寫「去星橋上班」時比對用） */
  orgName?: string
  position?: string
  contract?: string
  /** 覆寫職業的薪資（職位的資料） */
  pay?: Partial<OccupationDef['pay']>
}
```

- `jobsOf(ctx)`：收集、檢查形狀（四個必填欄位是非空字串；`occupation` 是認得的職業、`workplace` 是認得的地點），同一個 `key` 取第一個；形狀不對的略過。
- **工資的落點**（`ratesOf(ctx, job)`）：每個欄位取 `job.pay?.[f] ?? def.pay[f]`；數字照用；範圍 `[a, b]` → `a + (b − a) × stableUnit(state.seed, 'occupation:' + job.key + ':' + f)`，兩端都是整數時四捨五入成整數，否則取到小數兩位。同一個存檔固定、同一個職業在不同的工作不同（INV-67）。
- **一班**：`def.shift ?? data.categories[def.category] ?? { hours: 8, stamina: 30 }`。

## 3. 指令 `work_shift`（L1）

| 欄位 | 值 |
|---|---|
| `label` | 上班 |
| `description` | 主角去上班（在工作的地方做一段時間；收入、精力、時間由引擎算） |
| `sources` | `['ui', 'intent']` |
| `judged` | `true`（萃取不能記：INV-64） |
| `params` | `job`：哪一份工作（職位或組織的名稱；省略：這裡的工作）；`hours`：上幾小時（省略：今天剩下的） |

`validate`（結構）：`hours` 有寫時要是正整數，否則「時數要是正整數」。

`plausibility`（世界規則；依序）：

1. 沒有任何工作 →「主角現在沒有工作」
2. 有寫 `job`：照 `key`、`title`、`orgName`、職業的 `name`／`aliases` 找（`nameKey` 比對）；找不到 →「沒有這份工作」；找到了但主角不在那裡 →「〈title〉的工作在〈地點名稱〉」
3. 沒寫 `job`：第一個 `workplace` 包含目前地點的工作；沒有 →「這裡沒有主角的工作」
4. 今天剩下的分鐘（一班 × 60 − `today`）< 60 →「今天的班已經上完了」
5. 有 `body` 時：這一班的精力（見下，用要上的時數算）大於 `body.stamina` 的 `value` →「精力不夠（要 N，現在 M）」

`hours` 大於今天剩下的時數時改成剩下的（不拒絕）。

`resolve`（判定；`ctx.rng`）：

```
job, H（時數）, rates, risks = 收集 shiftRisks(job), terms = 收集 shiftTerms(job)
for h = 1..H:
  流水 += rates.revenue ? rates.revenue × (0.5 + rng.next()) : 0
  小費 += rates.tips ? rates.tips × (0.5 + rng.next()) : 0
  依 risks 的順序：rng.chance(c.chance) 中了 → hit = c，停（這一小時算做完）
worked = 做了幾小時
share  = terms 裡最小的 share（有的話）?? rates.commission ?? 0
factor = terms 所有 factor 相乘（沒有：1）
pay    = round((rates.hourly × worked + 流水 × share + 小費) × factor)
stamina = round(一班的精力 × worked / 一班的時數)
```

- `shiftRisks(job)` 的值：`{ id: string; chance: number; text: string; hook?: string }[]`（每小時的機率，夾到 0–1；形狀不對的略過）。記下是哪個模組貢獻的（`Contribution.module`）。
- `shiftTerms(job)` 的值：`{ share?: number; factor?: number; why?: string }`（`share` 在 0–1、`factor` ≥ 0；不對的略過）。

依序：

1. `ctx.emit('time_advanced', { minutes: worked × 60 })`
2. `ctx.emit('shift_worked', payload)`（見 §4）；事實「在〈地點名稱〉上了 N 小時的班（〈title〉）」
3. `pay > 0` 而且有 `economy`：`ctx.dispatch('earn', { amount: pay, what: '〈title〉，N 小時', category: '工作' })`
4. `stamina > 0` 而且有 `body`：`ctx.dispatch('modify_stamina', { delta: -stamina, reason: '上班（〈title〉）' })`
5. 有 `hit`：`ctx.emit('shift_interrupted', …)`；事實加 `hit.text`；**鉤子**加 `hit.hook ?? hit.text`（有鉤子的安靜一輪會改寫正文＝中斷交棒）

一班最多一個中斷；中斷後這一班就結束（決定 D4），今天剩下的時數還能再按「上班」。

## 4. 事件

| 事件 | payload | 狀態 | 摘要 | 撤銷 |
|---|---|---|---|---|
| `shift_worked` | `{ job, org?, position?, contract?, occupation, title, workplace, minutes, pay, revenue, share, factor, stamina, day, interrupted?: { module, entry } }`（`day` 是開始上班那一天的 `dayNumberOf`；`revenue` 是流水的整數） | `today[job]`：同一天累加，不同天重設；`month[job]`：同一個月（`periodIndex(…, 'month')`）累加分鐘與收入 | 「在〈地點〉上了 N 小時的班（〈title〉）」 | 不能 |
| `shift_interrupted` | `{ job, org?, position?, contract?, title, workplace, module, entry, text, hour }` | 沒有 | `text` | 不能 |

**這兩個 payload 是約定**：`contract` 訂閱 `shift_worked`（`contract`、`minutes`、`pay`、`day`），`organization` 訂閱兩者（`org`、`position`、`module`、`entry`）。改欄位要先改總覽與那兩張工單。

## 5. 狀態、查詢

```typescript
export interface OccupationState {
  today: Record<string, { day: number; minutes: number }>
  month: Record<string, { period: number; minutes: number; pay: number }>
}
```

| 查詢 | 回傳 |
|---|---|
| `occupation.jobs()` | `JobView[]`（收集並檢查過的） |
| `occupation.get(id)` | `OccupationDef`（複本）或 `null` |
| `occupation.rates(jobKey)` | `{ hourly, revenue, commission, tips }`（落點；沒有的欄位是 0）或 `null` |
| `occupation.shift(jobKey)` | `{ hours, stamina }` 或 `null` |
| `occupation.today(jobKey)` | 今天上了幾分鐘（不是今天的記錄算 0） |
| `occupation.month(jobKey)` | `{ minutes, pay }`（不是這個月的算 0） |

## 6. 按鈕、面板、prompt

- 按鈕 `occupation.work`：`label` 上班、`command` `work_shift`、**`quiet: true`**、`order` 20、`when`：目前地點有工作；`params`：`{ job: key }`；`hint`：「〈title〉：還能上 N 小時，精力約 −M」。灰掉的理由用引擎的試算（今天的班已經上完了、精力不夠）。
- 分頁：宣告 `{ id: 'work', title: '工作', icon: 'briefcase', order: 25 }`（`organization` 也宣告同一個；先宣告的為準）。
- 面板 `occupation.work`（分頁 work，`order` 20，沒有工作時不顯示）：每份工作一節：時薪、分成（`commission` 或合約的分成：用 `shiftTerms` 收集）、一班幾小時、今天、本月的時數與收入。
- prompt：
  - 狀態（正文、意圖解析）：「工作：〈title〉（〈地點〉）：一班 N 小時，今天上了 X 小時，本月 Y 小時」。
  - 意圖解析：「玩家說去上班、開始上班 → `work_shift`（要在工作的地方；時數照玩家說的，沒說就省略）」。
  - 萃取：「上班的收入、精力、花的時間由引擎算：正文寫到上班時不要再用 `earn`、`modify_stamina`、`wait` 記一次」。

## 驗收（`engine/tests/pending/M5-occupation.test.ts`）

- `jobs`：收集替身模組的工作；形狀不對、職業不認得的略過。
- 按鈕：只在工作地點出現、`quiet`；按下去不呼叫正文與萃取，時間前進一班、收入照時薪、`shift_worked`；今天上完之後灰掉「今天的班已經上完了」、隔天又可以。
- 不在工作地點：「這裡沒有主角的工作」；沒有工作：「主角現在沒有工作」；萃取送的 `work_shift` 不執行。
- 中斷：機率 1 的候選 → 做完第一小時就停、`shift_interrupted`、寫正文（鉤子）。
- 分成與倍率：`shiftTerms` 的 `share` 優先於 `commission`、`factor` 相乘；收入在理論範圍內。
- 工資的落點：同一個職業在兩份工作不同、讀檔後不變；精力扣的量照比例。
- 重播一致。
