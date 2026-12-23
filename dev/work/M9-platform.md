# M9-platform

> 草稿，等使用者決定。提示詞以試寫後的定稿為準。

- 交給：lic-feature
- 目標：題材模組 `platform`：帳號卡、發文、滑一下、開播（快速與直播中）。
- 設計書出處：10 章（以 ADR 0051、0052 為準）；`dev/work/M9-overview.md` §2、§3
- 層：題材（`engine/src/modules/common/platform/`，新）
- 前置：`M9-support`
- 可以改的路徑：`engine/src/modules/common/platform/**`、`engine/tests/`
- 可以用的介面：
  - 貢獻 `jobs`、`shiftRisks`、`shiftTerms`；訂閱 `shift_worked`、`scene_ended`、`contract_signed`、`contract_ended`
  - 後續指令 `work_shift { job, hours }`；查詢 `housing.homes`、`core.space.within`、`core.turn.said`、`occupation.shift`、`occupation.today`、`body.stamina`、`skills.bonus`（都要能沒有）
  - 場景模式照 `encounters`、`phone` 的寫法
- 不可以做的事：
  - 不送 `earn`、`spend`、`modify_stamina`、`time_advanced`（INV-95）。
  - 不 import 其他模組；程式裡不出現平台的名稱；不改 `modules/common/index.ts`。
  - 不做違規分數、限流、封號的擲骰；沒有 `ticks`。
  - 不 commit。
- 驗收測試：`engine/tests/pending/M9-platform.test.ts`

## 1. 資料

存檔的型別在總覽 §3.1，另外 `live?: { account?: string; job: string; minutes: number; revenue: number; pay: number; gain: number; mood: 1 | 2 | 3 }`。

```typescript
// world.modules.platform
interface PlatformData {
  platforms: PlatformDef[]
  occupation: string                 // 自己開播算哪一種職業
  cut?: number                       // 清單上沒有的平台的抽成，預設 0.5
  live?: { perRootFan: number; min: number; max: number; growth: number; hours: number }   // 預設 0.5、10、500、0.9、3
  mood?: [number, number, number]    // 預設 1、1.5、2.5
  post?: { minutes: number; weights: number[][]; gain: [number, number][] }                // 預設見 §3
  studio?: { platform: string; fans: [number, number] }                                    // 工作室給的帳號
  events: { id: string; on: 'live' | 'post'; chance: number; minMood?: 2 | 3; platforms?: string[]; text: string; hook?: string }[]
}
// world.start.modules.platform：{ accounts?: Partial<Account>[] }
```

## 2. 工作與直播

- **`jobs`**：自己的帳號、平台能直播、`streamed`、沒有 `gone` 的，各一份：`key: live:<帳號 id>`、`title: 直播（〈名字〉）`、`verb: 直播`、`workplace`：直播中是目前地點；否則是主角所在的那個住處，不在家就是第一個住處，沒有住處就是目前地點。`pay.commission = 1 − cut`。
- **`shiftTerms`**：這份工作對得到帳號時（自己的，或 `account.org === job.org`）給 `revenue = clamp(perRootFan × √粉絲, min, max) × mood`。不在直播中時 mood 是 1。
- **`shiftRisks`**：`events` 裡 `on: live`、平台與 mood 符合的。
- **訂閱 `shift_worked`**：對得到帳號時，漲粉 = 每小時 `growth × √max(粉絲, 100) × (0.5 + rng) × mood × (1 + skills.bonus('stream'))` 加總，四捨五入。發 `followers_changed`，並在 `out.facts` 寫一句：「觀眾約 N 人，打賞約 ¥X（最大一筆約 ¥Y），主角實拿 ¥Z，粉絲 +G（新的總數）」。觀眾 `1.5 × √粉絲 × (0.7–1.3) × mood`，至少 3；最大一筆是總額的 30–60%；總額不到 ¥5 時寫「幾乎沒有打賞」。
- **按鈕「直播」**：安靜的一輪，送 `work_shift { job, hours: live.hours }`；在家、有 `streamed` 的自己的帳號時出現（好幾個時取最近播過的）。不在直播中才有。

### 直播中（場景 `livestream`，`enter: 'player'`，篇幅 900–1500）

- `go_live { account? }`（`ui`、`intent`）：找帳號（省略時：在工作室取那裡的，否則最近播過的、唯一的）。拒絕的理由：沒有可以直播的帳號、帳號已經沒了、工作室的帳號要在工作室播、今天已經播滿、精力不夠一小時。執行：設 `streamed`、進場景、寫事實「開播了」。這一輪不送 `work_shift`。
- `stream_mood { level }`（`intent`，`scenes: ['livestream']`）：記進 `live.mood`；沒有送時是 1。
- `turn`：先看當天剩下的時數與精力，不夠就 `ctx.scene.exit` 並寫一句「播不下去了，下播」；夠就送 `work_shift { job, hours: 1 }`。用完把 mood 改回 1。
- 訂閱 `scene_ended`（模式是 `livestream`）：寫一句合計，清掉 `live`。
- 合理性規則：直播中，介面與意圖解析的 `work_shift`、`wait` 拒絕，理由「正在直播」。
- 狀態欄一組「直播」：平台與帳號、已播幾小時、本場打賞、粉絲。只在直播中。

## 3. 發文與滑一下

- `post_content { account?, platform?, text, level? }`（`ui`、`intent`，`judged`）：沒有帳號而寫了平台時先開一個，名字先用主角的名字。時間前進 `minutes`。反應照 `weights[level]` 抽，漲粉 `(a + b × 粉絲) × (0.5 + rng) × (1 + skills.bonus('post')) ÷ 今天第幾則`。寫事實（格式見 `M9-prompt.md` 的 P）、存進 `posts`（留五則）。`on: post` 的事件各擲一次，中了寫鉤子，最多一件。
- 預設 `weights`：`[[55,35,9,1],[35,43,18,4],[20,42,28,10]]`；`gain`：`[[2,0.0005],[8,0.004],[60,0.02],[1500,0.12]]`。
- `browse_feed { platform }`（`ui`、`intent`）：十五分鐘，事實「滑了一下〈平台〉」，其他交給正文。
- `open_account { platform, name? }`（`ui`、`intent`）。

## 4. 記錄與改

- `record_account { id?, platform?, name?, theme?, now?, followers?, status?, why? }`（`extraction`）：`id` → 平台與名字相同 → 新的。`followers` 是不小於 0 的整數，而且這一輪引擎沒有改過這個帳號時才收。`gone` 之後不能再播、不再貢獻工作。可撤銷。
- `edit_account`、`delete_account`（`ui`、`instant`）：名字、經營方向、目前、粉絲、`gone`（清空就恢復）。
- **工作室的帳號**：訂閱 `contract_signed`，合約有 `account_ownership` 條款時：同一個組織有舊的帳號就接回來，沒有就開一個（`studio.platform`，粉絲從 `fans` 用 `stableUnit` 定）。訂閱 `contract_ended`：`reason` 不是 `replaced` 就設 `gone`「合約結束，帳號歸〈對方〉」。舊存檔已經有合約的，第一次上播時補開。

## 5. 提示詞

- L0：帳號清單，三種任務都送；有帳號、或這一輪的話提到平台名稱或別名（`core.turn.said`）時才有。`gone` 的十四天後不列。
- L1、L2、L3、P1 用定稿。L1 只在直播中；P1 只在這一輪有發文時；L2、L3 的條件同 L0。
- 沒有帳號、沒提到平台時全部是 `null`（INV-99）。

## 6. 畫面

手機分頁的 App「自媒體」：每個帳號一節（粉絲、經營方向、目前、最近三則的文字與反應、按鈕「發文」（問內容）「開播」「滑一下」）；最後一節「平台」列出還沒有帳號的，按鈕「開帳號」。編輯時「改」「刪」。

## 7. 要測的

1. 帳號 0、1,000、1 萬、100 萬粉的每小時流水；自己與工作室各跑一班，`earn` 只有一次、金額等於公式（INV-95）。
2. 工作室的班照樣累計合約的時數與當月收入。
3. 直播中三輪：每輪一次 `shift_worked`、時間各一小時；第一輪沒有；下播後有合計；`mood` 2 的那輪流水是 1.5 倍，下一輪回到 1。
4. 直播中送 `work_shift`、`wait` 被拒絕；當天滿六小時、精力不夠時自己下播，沒有多一筆被拒絕的行動。
5. 中斷：鉤子進正文，場景還在。
6. 重生成、重新判定、存讀檔、切換版本後，粉絲、錢、場景一致。
7. 發文：四種反應、第二則減半、沒有帳號時先開；同一個種子兩次結果相同。
8. 萃取寫粉絲：引擎這一輪改過就不收；負數、小數、文字略過。
9. 簽約給帳號、換約接回、解約收走；自己的帳號不變。
10. 沒有帳號時三種提示詞一字不差；說到平台名稱的那一輪才出現。
11. 沒載入 `housing`、`contract`、`skills`、`body`、`economy` 時照跑。
