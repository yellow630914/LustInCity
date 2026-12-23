# M9-livestream

> 草稿，等使用者決定。提示詞以試寫後的定稿為準。

- 交給：lic-feature
- 目標：題材模組 `livestream`：開播（手機或直播電腦）、進場播與快速播、聊天室、兩條線、常來的人、突發事件、下播結算、看別人直播。
- 設計書出處：10 章 §5（以 ADR 0051 為準）；`dev/work/M9-overview.md` §6、§9.2
- 層：題材（`engine/src/modules/common/livestream/`，新）
- 前置：`M9-core` B、`M9-platform`、`M9-photos`、`M9-support`
- 可以改的路徑：`engine/src/modules/common/livestream/**`、`engine/tests/`
- 可以用的介面：查詢 `platform.*`、`photos.camera`、`photos.lookKey`、`housing.homes`、`core.space.within`、`occupation.shift`、`occupation.today`、`body.stamina`、`skills.bonus`、`wardrobe.presets`、`feed.others`、`inventory.items`、`inventory.containers`、`inventory.accessible`（都要能沒有）；貢獻 `jobs`、`shiftTerms`、`shiftRisks`、`platformPages`、`feedLive`；訂閱 `shift_worked`、`shift_interrupted`、`scene_ended`；後續指令 `work_shift { job, minutes }`、`equip_outfit`、`add_fans`、`note_regulars`、`add_warn`、`stop_account`、`spend`（看直播送禮）
- 不可以做的事：不送 `earn`、`modify_stamina`、`time_advanced`（INV-95）；過線不擲骰；不 import 其他模組；程式不寫平台的名稱；不改 `modules/common/index.ts`；不 commit。
- 驗收測試：`engine/tests/pending/M9-livestream.test.ts`

## 1. 世界資料

```typescript
// world.modules.livestream
interface LivestreamData {
  occupation: string                                         // 自己開播算哪一種職業
  kinds: { id: string; label: string; fit?: Record<string, 0 | 1 | 2> }[]   // 聊天、唱歌、跳舞、遊戲、助眠；合不合某個平台
  gifts: { name: string; price: number }[]                   // 由小到大
  names: string[]                                            // 觀眾暱稱，至少 60 個
  filler: string[]                                           // 通用留言，至少 40 句
  lines: { good: string[]; normal: string[]; low: string[] } // 快速播一段的一句話，{who} 會換掉
  events: { id: string; chance: number /* 每小時 */; minLevel?: number; platforms?: string[]; text: string; hook?: string }[]
  /** 直播電腦：物品名稱包含 match 任何一個字就算；boost 乘觀眾與流水 */
  rigs?: { match: string[]; label: string; boost: number }[]
  /** 某個地點本來就有的電腦，只有在那個組織工作的人能用 */
  studios?: { location: string; org: string; label: string; boost: number; light?: number }[]
  perRoot?: number; min?: number; max?: number; growth?: number     // 0.5、10、500、0.42
}
```

## 2. 狀態

```typescript
interface LiveSegment {
  at: GameTime; level: number; effort: 0 | 1 | 2
  viewers: [from: number, to: number]
  revenue: number; pay: number; fans: number
  tips: { who: string; gift?: string; amount: number; regular?: true }[]   // 加總等於 revenue
  event?: { id: string; text: string }
  line?: string                                              // 快速播的一句話
}
interface Live {
  role: 'host' | 'watch'
  account: string; platform: string; job: string; kind: string
  camera: number; rig?: { label: string; boost: number }     // 用電腦播時才有
  quick?: { left: number }
  segments: LiveSegment[]
  warned?: true; last?: true                                 // 這一場已經警告過／最後警告
}
interface LivestreamState { live: Live | null; last: LiveSummary | null }
```

## 3. 開播與每一段

- `jobs`：自己的帳號、平台能直播、沒有停用的，各一份：`key: live:<帳號>`、`verb: 直播`、`title: 直播（〈名字〉）`、`workplace`：在家是主角所在的那個住處；直播中是目前地點；其他時候第一個住處，沒有住處就是目前地點。`pay.commission = 1 − cut`。工作室的職位照舊由 `organization` 貢獻。
- `shiftTerms`（自己的，或帳號的 `org` 等於職位的 `org`）：
  `revenue = clamp(perRoot × √粉絲 × tip × 時段 × (0.7 + camera ÷ 100 × 0.6) × 電腦 × 尺度 × 投入 × (1 + skills.bonus('stream')) × 限流, min, max)`；時段熱門 1.2、1–6 點 0.7、其他 1；尺度 `[1, 1.15, 1.35, 1.6, 1.9]`；投入 `[0.85, 1, 1.15]`；限流 0.5。不在直播中時尺度 1、投入 1、電腦用這裡最好的那台（沒有就 1）。
- `camera`：`photos.camera({ skill: 'stream', light: studios 的 light })`；沒有 `photos` 時 50。
- **電腦**（查詢 `livestream.rig()` → `{ label, boost } | null`，純函式算出來，不存狀態）：
  1. 目前地點有 `studios`、而且主角現在是那個組織的人 → 用它。
  2. 物品裡名稱符合 `rigs`、拿得到（`inventory.accessible`）、放在有地點的容器裡的；人在自己的住處時，隨身帶著的也算。取 `boost` 最高的。
  3. 兩邊都有取高的。帶著電腦在外面、放在別的地方、已經離職，都不算。
- 物品與地點就是全部的資料：沒有設備欄、安裝、耐用度。搬家時電腦跟著住處的東西走（現有規則）。
- 指令 `go_live { account?, kind?, with?: 'phone' | 'rig', outfit?, level?, effort?, quick?, segments? }`（`ui`、`intent`）：拒絕的理由：沒有可以直播的帳號、停用到幾日、工作室的帳號要在工作室播、今天播滿了、精力不夠；`with: 'rig'` 而這裡沒有電腦時「這裡沒有直播用的電腦」。`with` 省略時有電腦就用電腦。執行：換套裝 → 建立 `live` → 進場景 → 送第一段 `work_shift { job, minutes: 30 }`。
- 場景 `livestream`（`enter: 'player'`、篇幅 700–1200、`side: 'livestream.chat'`）。
- `stream_act { level, effort }`（`intent`，`scenes: ['livestream']`）：排在這一段前面；沒有送時沿用上一段的 `level`、`effort` 1。
- `turn`：先看剩下的時數與精力，不夠就下播並寫一句；夠就送下一段。
- 訂閱 `shift_worked`（job 對得上）→ 補成一段：
  - 觀眾 `1.5 × √粉絲 × 時段 × 鏡頭 × 尺度觸及 × 投入 × 電腦 × 限流 × (0.8–1.2)`，至少 3；第一段乘 0.7、第二段 0.9。`from` 是上一段的 `to`。
  - 打賞名單：總額大於 0 時 1–4 筆（√總額 ÷ 3 四捨五入，夾在 1–4），六成機會從 `regulars` 挑名字，其他從 `names`；金額隨機切開，每筆配上不超過它的最貴禮物；加總等於總額。
  - 漲粉 `growth × √max(粉絲, 100) × grow × 時段 × 鏡頭 × 尺度觸及 × 投入 × 技能 × 限流 × (0.5–1.5)` → `add_fans`。**電腦不乘在漲粉**（效果才會剛好是多兩成，不會滾雪球）。
  - `out.facts` 一句：「第 2 段：觀眾約 142 人；打賞 ¥46（陸遲 告白氣球 ¥30、青山 啤酒 ¥10、其他 ¥6），主角實拿 ¥23；粉絲 +31」。
- **線**：`level >= warn` 而且這一場還沒警告過 → `add_warn`，事實寫「平台跳出警告（第 2 次，再 1 次會限流）」。`level >= ban`：第一次設 `last`，事實寫「最後警告：再有一次就會切斷直播」；第二次 → `stop_account`、離開場景，事實寫「平台切斷了直播，帳號停用七天」。這一段的錢照算。
- **中斷**（`shift_interrupted`）：`event` 記進這一段，場景留著，鉤子交給正文。
- **快速播**：`go_live { quick: true, segments: N }` 是安靜的一輪（App 按鈕 `run: 'quiet'`）：送 `work_shift { minutes: 30 × N }`，用 `steps` 拆成 N 段；尺度 `min(外觀的 level, warn − 1)`，投入 1；`line` 從 `lines` 挑。沒有中斷就離開場景；有中斷就停在場景裡，`quick.left` 記剩幾段。`quick_rest`（`ui`，`scenes: ['livestream']`）播完剩下的，同樣是安靜的一輪。
- 合理性規則：在 `livestream`、`watch_live` 裡，介面與意圖解析的 `work_shift`、`wait` 拒絕「正在直播」。

## 4. 下播

訂閱 `scene_ended`：算出 `LiveSummary { segments, minutes, tips, cut, pay, fans, viewers（最高）, top: string[], warns }`，寫一句合計的事實，存進 `last`，清掉 `live`；`note_regulars`：出現過的名字，兩場以上的留著，最多 8 個，最久沒來的先掉。介面用 `last` 畫結算（`sceneView` 在剛下播的那一輪回傳結算卡片）。

## 5. 聊天室 `livestream.chat`

- 材料：平台一句描述、帳號、第幾段、觀眾數、播什麼、正文全文、打賞名單（編號、名字、禮物，不寫金額）、事件、線的警告、常來的人、上一段最後 6 則。
- 則數 `clamp(round(4 + √觀眾 ÷ 2), 6, 16)`，不含打賞。
- 輸出一行一則 `{"who":"…","text":"…"}`、打賞 `{"tip":2}`、平台訊息 `{"sys":"…"}`。`parse`：打賞換成名單那一筆，填 `gift` 與 `amount`；沒有寫到的打賞由引擎補在最後；`who` 是主角、或同一則重複，略過；`text` 最多 40 字；名字在 `regulars` 的標 `regular`；單筆占這一段四成以上而且 ≥ ¥20 的標 `hot`。
- `pace = clamp(觀眾 ÷ 300, 0.1, 1)`，有事件時加 0.2。
- `fallback`：打賞全部，加 `filler` 抽 `則數 ÷ 2` 句。

## 6. 看別人直播

- `livestream.on(platform)`：`feed` 的帳號照開播時段算現在誰在播、觀眾數；貢獻給「直播中」分頁。
- 場景 `watch_live`（`enter: 'player'`、篇幅 300–700、`side: 'livestream.watch'`）：`watch_live { account }`（`ui`、`intent`）；每輪 15 分鐘；打的字就是留言。`tip_host { gift }`（`ui`，`app`）立刻 `spend`，存進 `live.segments` 的那一段，畫面立刻出現一列，下一輪正文與聊天室看得到。
- 主播是認識的人物時附關係的態度；播完的時段到了就自己下播。

## 7. 提示詞與畫面

- L1 正文（只在直播中）、L2 意圖解析、L3 萃取、L4 上一段最後的聊天、C5 聊天室、W1、C6 看直播：用定稿。
- `platformPages`：`live`（開播頁：播什麼、用什麼播（「手機」；這裡有電腦時多「電腦：〈label〉，觀眾與收入多兩成」，預設選它）、穿什麼、怎麼播、幾段；上方一句「在〈地點〉播・鏡頭：出片」；尺度條；警告次數；按鈕「開始直播」；快速播時 `run: 'quiet'`）。打開時要一次 `photos.look`。
- `view`：照 `SceneView`：觀眾、本場打賞、第幾段、尺度條與一句話、事件卡、最後警告卡、按鈕「下播」；快捷句：「回〈最近打賞的人〉」「謝謝大家送的禮物」「聊聊今天的事」與 `kind` 對應的一句；`quick.left` 大於 0 時按鈕「當沒看見，把剩下的播完」。
- 沒有在直播時，三種提示詞裡什麼都沒有。

## 8. 要測的

1. 收入：自己與工作室各跑一場三段，`earn` 每段一次、金額等於公式；同樣的條件進場與快速的平均相同；`livestream` 沒有送任何收支（INV-95）。
2. 總覽 §6.1 的流水表逐格；0 粉、100 萬粉的上下限。
   電腦：在家有、帶著出門、放在別的住處、搬家之後、送人之後；工作室的在職、離職、不在工作室；兩台取高的；同一個種子漲粉不變、流水與觀眾多 `boost` 倍。
3. 打賞名單加總等於總額；總額 ¥5 時一筆小禮物；同一個種子相同。
4. 線：到警告線兩段只記一次；封禁線第一次、第二次；停用後不能再開；工作室的帳號停用時「上班」照舊（流水回到職業的）；沒有線的平台。
5. 播到精力不夠、滿六小時自己下播，沒有多一筆被拒絕的行動。
6. 快速播三段沒事：安靜的一輪、不呼叫 AI、場景結束、錢與三段相符；第二段出事：停下、正文、`quick_rest` 播完；尺度不超過警告線的前一檔。
7. 聊天室：名單對不上的編號、AI 自己寫了金額、漏寫打賞、替主角發言、空的。
8. 重生成一段：錢、粉絲、觀眾不變，聊天室換新；重新判定會變；切換版本；倒回到開播之前；直播中存讀檔。
9. 看直播：送禮扣一次；錢不夠；重生成不重複扣；時段到了下播。
10. 沒載入 `photos`、`feed`、`housing`、`skills`、`body`、`wardrobe` 時照跑。沒有帳號時提示詞一字不差。
