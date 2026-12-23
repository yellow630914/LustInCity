# M9-livestream

> 已決定（使用者 2026-12-23）。提示詞用 `M9-prompt.md` 的定稿（試寫過了，結果在 `dev/reviews/whitebox-2026-12-23-M9-live-prompt.md`）。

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
  filler: string[]                                           // 通用留言，至少 40 句；只在設定關掉「聊天室由 AI 寫」時用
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
  joins?: string[]                                          // 這一段開始訂閱的人（艦長）；錢不在這裡，由帳務每期入帳
  event?: { id: string; text: string }
  line?: string                                              // 快速播的一句話
}
interface Live {
  role: 'host' | 'watch'
  account: string; platform: string; job: string; kind: string
  camera: number; rig?: { label: string; boost: number }     // 用電腦播時才有
  quick?: { left: number }
  place?: string                                             // 用電腦播、或工作室的帳號：只能在這個地點播
  until?: GameTime                                           // 玩家說要播到幾點；只給畫面用，不自動連播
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
- `stream_act { level, effort, minutes? }`（`intent`，`scenes: ['livestream']`）：排在這一段前面。**沒有送時當作日常檔（`level` 1、`effort` 1），不沿用上一段**：沿用的話，上一段擦邊、這一段打電話，會再算一次擦邊。`minutes`：玩家說還要再播多久才有，寫進 `until`；`go_live` 有 `segments` 而不是 `quick` 時也寫。
- **「再播兩個小時」**：這一輪照播一段，不自動連播。`until` 還沒到時，畫面顯示「打算播到 23:30」，並多一顆「快速播完剩下的」（`quick_rest`，段數從 `until` 算，最多 8）。過了時間就不顯示，直播不會自己停。
- `turn`：先看剩下的時數與精力，不夠就下播並寫一句；夠就送下一段。
- **直播中離開**：不擋玩家的 `move`。
  - 沒有 `place`（用手機、自己的帳號）：邊走邊播，移動完在新的地方照播這一段。
  - 有 `place` 而主角已經不在那裡（`core.space.within`）：這一輪不再送下一段，下播並照常結算，事實寫「離開了放電腦的地方，直播結束了」（工作室的帳號寫「離開了工作室」）。
  - 買水、上廁所這種離開鏡頭一下，由正文寫，意圖解析不送 `move`（L2）。
- 訂閱 `shift_worked`（job 對得上）→ 補成一段：
  - 觀眾 `1.5 × √粉絲 × 時段 × 鏡頭 × 尺度觸及 × 投入 × 電腦 × 限流 × (0.8–1.2)`，至少 3；第一段乘 0.7、第二段 0.9。`from` 是上一段的 `to`。
  - 打賞名單：總額大於 0 時 1–4 筆（√總額 ÷ 3 四捨五入，夾在 1–4），六成機會從 `regulars` 挑名字，其他從 `names`；金額隨機切開，每筆配上不超過它的最貴禮物；加總等於總額。
  - 漲粉 `growth × √max(粉絲, 100) × grow × 時段 × 鏡頭 × 尺度觸及 × 投入 × 技能 × 限流 × platform.growth(帳號) × (0.5–1.5)` → `add_fans`（漲粉曲線見 `M9-platform` §3；事實與結算寫乘過的數字）。**電腦不乘在漲粉**（效果才會剛好是多兩成，不會滾雪球）。
  - `out.facts` 一句：「第 2 段：觀眾約 142 人；打賞 ¥46（陸遲 告白氣球 ¥30、青山 啤酒 ¥10、其他 ¥6）；粉絲 +31」。實拿多少只給畫面（`segments`），不寫進這一句：試寫時十二篇正文有十二篇都解釋一次抽成。
  - **訂閱**：用加了這一段漲粉之後的粉絲問 `platform.paid(帳號, 粉絲)`，`count` 比帳號的 `members` 多的，這一段最多報 2 人（其餘下一段再報，所以發文帶來的也會在下次開播時看到），名字和打賞用同一種抽法，存進 `joins`；報過的數跟著 `add_fans` 寫回 `members`；事實多一句「不加糖開通了艦長（每月入帳，不算在打賞裡）」。人數變少時 `members` 跟著降，不寫。沒有 `paid` 的平台沒有這一步。
- **線**：`level >= warn` 而且這一場還沒警告過 → `add_warn`，事實寫「平台跳出警告（第 2 次，再 1 次會限流）」。`level >= ban`：第一次設 `last`，事實寫「最後警告：再有一次就會切斷直播」；第二次 → `stop_account`、離開場景，事實寫「平台切斷了直播，帳號停用七天」。這一段的錢照算。
- **中斷**（`shift_interrupted`）：`event` 記進這一段，場景留著，鉤子交給正文。
- **快速播**：`go_live { quick: true, segments: N }` 是安靜的一輪（App 按鈕 `run: 'quiet'`）：送 `work_shift { minutes: 30 × N }`，用 `steps` 拆成 N 段；尺度 `min(外觀的 level, warn − 1)`，投入 1；`line` 從 `lines` 挑。沒有中斷就離開場景；有中斷就停在場景裡，`quick.left` 記剩幾段。`quick_rest`（`ui`，`scenes: ['livestream']`）播完剩下的，同樣是安靜的一輪。
- 合理性規則：在 `livestream`、`watch_live` 裡，介面與意圖解析的 `work_shift`、`wait` 拒絕「正在直播」。

## 4. 下播

訂閱 `scene_ended`：算出 `LiveSummary { segments, minutes, tips, cut, pay, fans, joins, viewers（最高）, top: string[], warns }`，寫一句合計的事實，存進 `last`，清掉 `live`；`note_regulars`：出現過的名字，兩場以上的留著，最多 8 個，最久沒來的先掉。介面用 `last` 畫結算（`sceneView` 在剛下播的那一輪回傳結算卡片）。

## 5. 聊天室 `livestream.chat`

- `kind: 'chat'`（前言 CL），不思考。
- **禮物、訂閱、平台的訊息由引擎排進去**（`build` 的 `fixed`），AI 只寫留言。讓 AI 寫編號不穩：關掉思考後常常漏掉，或把送禮寫成一則留言（試寫 B1）。
  - 打賞一筆一則（`gift`，填 `amount`；單筆占這一段四成以上而且 ≥ ¥20 的標 `hot`）；`joins` 一人一則（`event`、`hot`，字用平台的 `joined`，沒有金額）；警告、最後警告、斷播、突發事件各一則（`event`）。
  - 位置用 `ctx.stableUnit` 散開，第一則不排在最前面；警告排在後半。
- **正文引用的留言**：逐行找「> 暱稱：留言」，照出現的順序當作 `fixed`（一般留言）排進去，最多 5 則；暱稱是主角的不要。抓不到就沒有，不用猜。
- 則數：`clamp(round(4 + √觀眾 ÷ 2), 6, 16)` 是 AI 寫的加上引用的；給 AI 的 N 扣掉引用的，至少 4。
- 材料照 C5：平台一句描述、帳號、第幾段、觀眾數、播什麼、常來的人、**這次來的觀眾**（這一段送禮與訂閱的人，加上從 `names` 抽到共 10 個）、上面排好的（「第 4 則後面：青山送了啤酒」，不寫金額）、上一段最後 6 則、正文全文。暱稱給它挑，不讓它自己取。
- 輸出一行一則 `{"n":1,"who":"…","text":"…"}`。`parse`：`n` 重複、超過 N 的略過；`who` 是主角或認識的人（常來的除外）略過；和上一段最後 6 則相同的略過；`text` 最多 40 字；名字在 `regulars` 的標 `regular`。
- `pace = clamp(觀眾 ÷ 300, 0.1, 1)`，有事件時加 0.2。
- **素材照送，不看尺度**：正文全文、正在播什麼都給它，不為了避免拒寫拿掉（使用者 2026-12-23）。失敗或拒寫時只有排好的禮物、訂閱、系統訊息與引用的留言，沒有 AI 的留言，也不補通用的；畫面照原樣顯示 `side.reason`，加「再試一次」（`rerunSide`）。
- `fallback`：只在設定關掉「聊天室由 AI 寫」時用：`filler` 抽 `則數 ÷ 2` 句，名字從這次來的觀眾挑；排好的照樣出現。

## 6. 看別人直播

- `livestream.on(platform)`：`feed` 的帳號照開播時段算現在誰在播、觀眾數；貢獻給「直播中」分頁。
- 場景 `watch_live`（`enter: 'player'`、篇幅 300–700、`side: 'livestream.watch'`）：`watch_live { account }`（`ui`、`intent`）；每輪 15 分鐘；打的字就是留言。`tip_host { gift?, amount? }`（`ui` 按鈕是 `app`，立刻生效；`intent` 也可以用，玩家打字說送禮時）→ `spend`，存進 `live.segments` 的那一段，畫面立刻出現一列，正文與聊天室看得到。`gift` 是空字串時當成沒寫。只寫金額時挑不超過它、最貴的禮物；低於最便宜的就用最便宜的。說明寫明送禮一律用它，不用 `spend`，不然錢扣了聊天室沒有禮物。
- 主播是認識的人物時附關係的態度；播完的時段到了就自己下播。

## 7. 提示詞與畫面

- L0–L4、CL、C5、W1、C6：用定稿。
- `platformPages`：`live`（開播頁：播什麼、用什麼播（「手機」；這裡有電腦時多「電腦：〈label〉，觀眾與收入多兩成」，預設選它）、穿什麼、怎麼播、幾段；上方一句「在〈地點〉播・鏡頭：出片」；尺度條；警告次數；按鈕「開始直播」；快速播時 `run: 'quiet'`）。打開時要一次 `photos.look`。
- `view`：照 `SceneView`：觀眾、本場打賞、第幾段、尺度條與一句話、事件卡、最後警告卡、按鈕「下播」；快捷句：「回〈最近打賞的人〉」「謝謝大家送的禮物」「聊聊今天的事」與 `kind` 對應的一句；`quick.left` 大於 0 時按鈕「當沒看見，把剩下的播完」；`until` 還沒到時 `progress` 寫「打算播到 23:30」與按鈕「快速播完剩下的」。
- 沒有在直播時，三種提示詞裡什麼都沒有。

## 8. 要測的

1. 收入：自己與工作室各跑一場三段，`earn` 每段一次、金額等於公式；同樣的條件進場與快速的平均相同；`livestream` 沒有送任何收支（INV-95）。
2. 總覽 §6.1 的流水表逐格；0 粉、100 萬粉的上下限。
   電腦：在家有、帶著出門、放在別的住處、搬家之後、送人之後；工作室的在職、離職、不在工作室；兩台取高的；同一個種子漲粉不變、流水與觀眾多 `boost` 倍。
3. 打賞名單加總等於總額；總額 ¥5 時一筆小禮物；同一個種子相同。
4. 線：到警告線兩段只記一次；封禁線第一次、第二次；停用後不能再開；工作室的帳號停用時「上班」照舊（流水回到職業的）；沒有線的平台。
5. 播到精力不夠、滿六小時自己下播，沒有多一筆被拒絕的行動。
6. 快速播三段沒事：安靜的一輪、不呼叫 AI、場景結束、錢與三段相符；第二段出事：停下、正文、`quick_rest` 播完；尺度不超過警告線的前一檔。
7. 聊天室：每一筆打賞、訂閱、警告剛好出現一次（AI 寫得少、寫得多、失敗時都是）；正文引用零則、三則、七則、主角自己的；重複上一段的；替主角發言；整批是拒絕的說明（沒有 AI 留言、沒有通用留言，再試一次之後才有）；設定關掉時用通用留言。
   訂閱：第一次到門檻、一次多好幾人分段報、人數變少；沒有動到帳戶的錢，本場打賞不含它。
8. 離開：用手機走到別處照播；用電腦離開住處就下播並結算、在同一戶裡走動不算；工作室的帳號離開工作室。說再播兩小時：這一輪只播一段，`until` 對，快速播完剩下的段數對，過了時間按鈕消失。沒送 `stream_act` 時是日常檔。
9. 重生成一段：錢、粉絲、觀眾不變，聊天室換新；重新判定會變；切換版本；倒回到開播之前；直播中存讀檔。
10. 看直播：按鈕與打字送禮各扣一次；只寫金額；錢不夠；重生成不重複扣；時段到了下播。
11. 沒載入 `photos`、`feed`、`housing`、`skills`、`body`、`wardrobe` 時照跑。沒有帳號時提示詞一字不差。
