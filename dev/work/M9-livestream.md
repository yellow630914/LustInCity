# M9-livestream

> 已決定（使用者 2026-12-23）。提示詞用 `M9-prompt.md` 的定稿（試寫過了，結果在 `dev/reviews/whitebox-2026-12-23-M9-live-prompt.md`）。

- 交給：lic-feature
- 目標：題材模組 `livestream`：開播（手機或直播電腦）、進場播與快速播、聊天室、兩條線、常來的人、突發事件、下播結算、看別人直播。
- 設計書出處：10 章 §5（以 ADR 0051 為準）；`dev/work/M9-overview.md` §6、§9.2
- 層：題材（`engine/src/modules/common/livestream/`，新）
- 前置：`M9-core` B、`M9-platform`、`M9-photos`、`M9-support`
- 可以改的路徑：`engine/src/modules/common/livestream/**`、`engine/tests/`；`modules/common/photos/{index,logic}.ts` 只能讓查詢 `camera` 多回傳 `level`（現在的尺度：看過而且外觀沒變用那一次的，沒有就 `fallbackLevel(暴露度)`）；`modules/common/feed/index.ts` 只能讓查詢 `others` 帶上世界資料的 `live`（追蹤過、存進存檔的那一筆也要帶）
- 可以用的介面：查詢 `platform.{find, accounts, account, standing, paid, growth, crossed}`、`photos.camera`、`core.turn.mentions`、`core.people.{find, isProtagonist}`、`occupation.jobs`、`housing.homes`、`core.space.within`、`occupation.shift`、`occupation.today`、`body.stamina`、`skills.bonus`、`wardrobe.presets`、`feed.others`、`inventory.items`、`inventory.containers`、`inventory.accessible`（都要能沒有）；貢獻 `jobs`、`shiftTerms`、`shiftRisks`、`platformPages`、`feedLive`；訂閱 `shift_worked`、`shift_interrupted`、`scene_ended`；後續指令 `work_shift { job, minutes }`、`equip_outfit`、`add_fans`、`note_regulars`、`add_warn`、`stop_account`、`spend`（看直播送禮）、`wait`（看直播的十五分鐘）；`stableUnit`
- 不可以做的事：不送 `earn`、`modify_stamina`、`time_advanced`（INV-95）；過線不擲骰；不 import 其他模組；程式不寫平台的名稱；不改 `modules/common/index.ts`；不 commit。
- 驗收測試：`engine/tests/pending/M9-livestream.test.ts`（46 條，已用拋棄式的參考實作跑通過）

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
  turn: number                                              // 在哪一輪播的（畫面的分隔線、聊天室看這一輪有沒有播）
  at: GameTime; level: number; effort: 0 | 1 | 2
  viewers: [from: number, to: number]
  revenue: number; pay: number; fans: number
  tips: { who: string; gift?: string; amount: number; regular?: true }[]   // 加總等於 revenue
  joins?: string[]                                          // 這一段開始訂閱的人（艦長）；錢不在這裡，由帳務每期入帳
  event?: { id: string; text: string }
  notes?: string[]                                           // 這一段平台跳出來的訊息（警告、最後警告、斷播）；聊天室照它排
  line?: string                                              // 快速播的一句話
}
/** 看直播時送的。turn：當時的 state.turn；typed：打字送的（在這一輪判定）——按鈕送的 turn 會和它一樣，要分得開 */
interface WatchGift { turn: number; gift: string; amount: number; typed?: true }
interface Live {
  role: 'host' | 'watch'
  account: string; platform: string; job: string; kind: string
  camera: number; rig?: { label: string; boost: number }     // 用電腦播時才有
  quick?: { left: number }
  place?: string                                             // 用電腦播、或工作室的帳號：只能在這個地點播
  until?: GameTime                                           // 玩家說要播到幾點；只給畫面用，不自動連播
  /** 這一輪做到哪裡（go_live、stream_act 寫的）；turn 不是這一輪時當作日常檔（level 1、effort 1） */
  act?: { turn: number; level: number; effort: 0 | 1 | 2; quick?: true }
  segments: LiveSegment[]
  /** 看直播：主播的名字、觀眾、是哪個人物、播到什麼時候 */
  name?: string; viewers?: number; npc?: string; end?: GameTime
  sent?: WatchGift[]                                         // 看直播：我送的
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
  2. 物品裡名稱符合 `rigs`、拿得到（`inventory.accessible`）、放在有地點的容器裡的（容器的 `location`；沒有就是隨身）；人在自己的住處時，隨身帶著的也算。取 `boost` 最高的。
  3. 兩邊都有取高的。帶著電腦在外面、放在別的地方、已經離職，都不算。
- 物品與地點就是全部的資料：沒有設備欄、安裝、耐用度。搬家時電腦跟著住處的東西走（現有規則）。
- 指令 `go_live { account?, kind?, with?: 'phone' | 'rig', outfit?, level?, effort?, quick?, segments? }`（`ui`、`intent`）：拒絕的理由：沒有可以直播的帳號、停用到幾日、工作室的帳號要在工作室播、今天播滿了、精力不夠；`with: 'rig'` 而這裡沒有電腦時「這裡沒有直播用的電腦」。`with` 省略時有電腦就用電腦。`level`（1–5）意圖解析也可以送：提示詞寫明「玩家自己說了要播到什麼程度才寫，沒說就省略」，不另外加確認（到封禁線照「最後警告」走）；同一輪又送了 `stream_act` 時第一段照 `stream_act`。狀態擋開播只看標籤的 `blocks` 有沒有寫 `go_live`（拘留這類寫明擋開播的）；只擋上班（`work_shift`）的狀態不擋開播。執行：進場景 → 換套裝 → 建立 `live`（鏡頭、電腦在這時候定下來，整場不變）→ 送第一段 `work_shift { job, minutes: 30 }`。`quick` 收 `true`、`'true'`、`'quick'`（表單送的是字串）；`outfit` 是空字串當作沒寫。理由的字：「沒有可以直播的帳號」「這個帳號要在工作室播」「今天播滿了」「精力不夠了」，停用用 `platform.standing` 的 `text`。
- 場景 `livestream`（`enter: 'player'`、篇幅 700–1200、`side: 'livestream.chat'`）。
- `stream_act { level, effort, minutes? }`（`intent`，`scenes: ['livestream']`）：排在這一段前面。**沒有送時當作日常檔（`level` 1、`effort` 1），不沿用上一段**：沿用的話，上一段擦邊、這一段打電話，會再算一次擦邊。`minutes`：玩家說還要再播多久才有，寫進 `until`；`go_live` 有 `segments` 而不是 `quick` 時也寫。
- **「再播兩個小時」**：這一輪照播一段，不自動連播。`until` 還沒到時，畫面顯示「打算播到 23:30」，並多一顆「快速播完剩下的」（`quick_rest`，段數從 `until` 算，最多 8）。過了時間就不顯示，直播不會自己停。
- `turn`：先看剩下的時數與精力，不夠就下播並寫一句；夠就送下一段。
- **直播中離開**：不擋玩家的 `move`。
  - 沒有 `place`（用手機、自己的帳號）：邊走邊播，移動完在新的地方照播這一段。
  - 有 `place` 而主角已經不在那裡（`core.space.within`）：這一輪不再送下一段，下播並照常結算，事實寫「離開了放電腦的地方，直播結束了」（工作室的帳號寫「離開了工作室」）。
  - 買水、上廁所這種離開鏡頭一下，由正文寫，意圖解析不送 `move`（L2）。
- 訂閱 `shift_worked`（job 對得上）→ 補成一段（這時時間已經往前走了：第 i 段的開始＝`state.time − minutes + 30 × i`）。**擲骰的順序：觀眾、漲粉、打賞的名單**——名單有幾筆看金額，放在最後，同一個種子換設備時漲粉才不會跟著變：
  - 觀眾 `1.5 × √粉絲 × 時段 × 鏡頭 × 尺度觸及 × 投入 × 電腦 × 限流 × (0.8–1.2)`，至少 3；第一段乘 0.7、第二段 0.9。`from` 是上一段的 `to`。
  - 打賞名單：總額大於 0 時 1–4 筆（√總額 ÷ 3 四捨五入，夾在 1–4，不多於總額的元數），六成機會從 `regulars` 挑名字（**只算 `times` 兩場以上的**：`note_regulars` 會把第一次來的也記下來，聊天室的「常來的人」同樣），其他從 `names`；同一段裡名字不重複；流水隨機切開，每份配上不超過它的最貴禮物、金額就是那個禮物的定價；湊不成禮物的零頭另外一筆不帶禮物的打賞；加總等於總額。
  - 漲粉 `growth × √max(粉絲, 100) × grow × 時段 × 鏡頭 × 尺度觸及 × 投入 × 技能 × 限流 × platform.growth(帳號) × (0.5–1.5)` → `add_fans`（漲粉曲線見 `M9-platform` §3；事實與結算寫乘過的數字）。**電腦不乘在漲粉**（效果才會剛好是多兩成，不會滾雪球）。
  - `out.facts` 一句：「第 2 段：觀眾約 142 人；打賞 ¥46（陸遲 告白氣球 ¥30、青山 啤酒 ¥10、其他 ¥6）；粉絲 +31」。實拿多少只給畫面（`segments`），不寫進這一句：試寫時十二篇正文有十二篇都解釋一次抽成。
  - **訂閱**：用加了這一段漲粉之後的粉絲問 `platform.paid(帳號, 粉絲)`，`count` 比帳號的 `members` 多的，這一段最多報 2 人（其餘下一段再報，所以發文帶來的也會在下次開播時看到），名字和打賞用同一種抽法，存進 `joins`；報過的數跟著 `add_fans` 寫回 `members`；事實多一句「不加糖開通了艦長（每月入帳，不算在打賞裡）」。人數變少時 `members` 跟著降，不寫。沒有 `paid` 的平台沒有這一步。
- **線**：`level >= warn` 而且這一場還沒警告過 → `add_warn`，事實寫「平台跳出警告（第 2 次，再 1 次會限流）」，滿三次寫「（第 3 次，限流）」；同一句存進這一段的 `notes`。`level >= ban`：第一次設 `last`，事實寫「最後警告：再有一次就會切斷直播」；第二次 → `stop_account`、離開場景，事實寫「平台切斷了直播，」加 `platform.crossed(帳號, level, { when: 'live' }).text`（「帳號停用 7 天」；三十天內再犯是永久）。這一段的錢照算。
- **中斷**（`shift_interrupted`）：`event` 記進這一段，場景留著，鉤子交給正文。
- **快速播**：`go_live { quick: true, segments: N }` 是安靜的一輪（App 按鈕 `run: 'quiet'`）：送 `work_shift { minutes: 30 × N }`，用 `steps` 拆成 N 段；尺度是玩家在開播頁選的（`level`，沒有寫就是 1，打字沒說也是 1），超過警告線的前一檔照舊壓下來（沒有線的平台選幾就是幾），投入 1；外觀檔次只影響鏡頭分數與提示；`line` 從 `lines` 挑：這一段的流水是每小時流水的六成以上用 `good`、三成五以上 `normal`、其他 `low`（一段本來就在兩成五到七成五之間）。沒有中斷就離開場景；有中斷就停在場景裡，`quick.left` 記剩幾段。`quick_rest`（`ui`，`scenes: ['livestream']`）播完剩下的，沿用上一段的尺度（一樣不超過警告線的前一檔），同樣是安靜的一輪。
- 合理性規則：在 `livestream`、`watch_live` 裡，介面與意圖解析的 `work_shift`、`wait` 拒絕「正在直播」。不在直播中時，對自己帳號的工作（`live:…`）送 `work_shift` 拒絕「直播要用「開播」」：那樣只有錢，沒有聊天室也不會漲粉。工作室的職位照舊可以「上班」（流水看帳號，不記成一段、不漲粉）。

## 4. 下播

訂閱 `scene_ended`：算出 `LiveSummary { segments, minutes, tips, cut, pay, fans, joins, viewers（最高）, top: string[], warns }`，寫一句合計的事實（「直播結束：播了 90 分鐘，打賞 ¥46，粉絲 +31」），存進 `last`，清掉 `live`；`note_regulars`：這一場送過禮、訂閱過的名字各送一次（留幾個由 `platform` 管）。介面用 `last` 畫結算（`sceneView` 在剛下播的那一輪回傳結算卡片）：`stats` 依序是時長、本場打賞（平台上的金額）、平台抽成、實拿、新增粉絲、新訂閱（有才列，寫「每月入帳」）、最高觀眾；`cards` 是送最多的前三名（附金額）與這一場的警告（有才列）；`rows` 右邊寫「打賞 ¥46」。

## 5. 聊天室 `livestream.chat`

- `kind: 'chat'`（前言 CL），不思考。照 `dev/architecture.md` §37；範例是 `testing/fixtures.ts` 的 `test_tale`。
- `build(ctx, { brief, body })`：這一輪沒有播新的一段（最後一段的 `turn` 不是 `state.turn`）、也沒有突發事件時回 null。這時這一輪的正文已經寫好，所以**上一段的聊天室是 `state.narrative.at(-2)?.side`**；寫正文的提示詞片段（L3）裡上一段是 `state.narrative.at(-1)?.side`。兩邊都要對一下那一筆的 `turn` 是上一段的 `turn`，不然會拿到開播前的。
- **禮物、訂閱、平台的訊息由引擎排進去**（`build` 的 `fixed`），AI 只寫留言。讓 AI 寫編號不穩：關掉思考後常常漏掉，或把送禮寫成一則留言（試寫 B1）。
  - 打賞一筆一則（`gift`，字是「送了〈禮物〉」，填 `amount`（「¥30」）與 `value`（30）；單筆占這一段四成以上而且 ≥ ¥20 的標 `hot`）；`joins` 一人一則（`event`、`hot`，字用平台的 `joined`，沒有金額）；警告、最後警告、斷播、突發事件各一則（`event`）。
  - 位置用 `ctx.stableUnit` 散開，第一則不排在最前面；警告排在後半。
- **正文引用的留言**：逐行找「> 暱稱：留言」，照出現的順序當作 `fixed`（一般留言）排進去，最多 5 則；暱稱是主角的不要。抓不到就沒有，不用猜。
- 則數：`clamp(round(4 + √觀眾 ÷ 2), 6, 16)` 是 AI 寫的加上引用的；給 AI 的 N 扣掉引用的，至少 4。
- 材料照 C5：平台一句描述、帳號、第幾段、觀眾數、播什麼、常來的人、**這次來的觀眾**（這一段送禮與訂閱的人，加上從 `names` 抽到共 10 個）、上面排好的（「第 4 則後面：青山送了啤酒」，不寫金額）、上一段最後 6 則、正文全文。暱稱給它挑，不讓它自己取。
- 輸出一行一則 `{"n":1,"who":"…","text":"…"}`。`parse`：`n` 重複、超過 N 的略過；`who` 是主角或認識的人（常來的除外）略過；和上一段最後 6 則相同的略過；`text` 最多 40 字；名字在 `regulars` 的標 `regular`。`n` 用 `id: String(n)` 交回去，核心會擋重複的（不存）。
- `pace = clamp(觀眾 ÷ 300, 0.1, 1)`，有事件時加 0.2，由 `build` 回傳。
- **素材照送，不看尺度**：正文全文、正在播什麼都給它，不為了避免拒寫拿掉（使用者 2026-12-23）。失敗或拒寫時只有排好的禮物、訂閱、系統訊息與引用的留言，沒有 AI 的留言，也不補通用的；畫面照原樣顯示 `side.reason`，加「再試一次」（`rerunSide`）。
- `fallback`：只在設定關掉「聊天室由 AI 寫」時用：`filler` 抽 `則數 ÷ 2` 句，名字從這次來的觀眾挑；排好的照樣出現。

## 6. 看別人直播

- `livestream.on(platform)`：`feed` 的帳號照開播時段算現在誰在播、觀眾數；貢獻給「直播中」分頁。
- 場景 `watch_live`（`enter: 'player'`、篇幅 300–700、`side: 'livestream.watch'`）：`watch_live { account }`（`ui`、`intent`）；每輪 15 分鐘；十五分鐘用後續指令 `wait` 走（INV-95：這個模組不發 `time_advanced`）；打的字就是留言。`tip_host { gift?, amount? }`（`ui` 按鈕是 `app`，立刻生效；`intent` 也可以用，玩家打字說送禮時）→ `spend`，存進 `live.sent`（帶當時的 `state.turn`），畫面立刻出現一列，正文與聊天室看得到。
  - 按鈕送的（一輪之外）：`view.lines` 給 `turn` 等於 `state.turn` 的；下一輪的 `build` 只把**上一輪**之後送的（`turn` 是上一輪）放進 `fixed` 最前面。這樣重生成不會變成兩份。打字送的在這一輪判定（`typed`），只放進這一輪的 `fixed`，`view.lines` 與下一輪都不再列。
  - `app` 指令不能寫 `scenes`：「沒有在看直播」由 `validate` 自己檢查。`gift` 是空字串時當成沒寫。只寫金額時挑不超過它、最貴的禮物；低於最便宜的就用最便宜的。說明寫明送禮一律用它，不用 `spend`，不然錢扣了聊天室沒有禮物。
- 主播是認識的人物時附關係的態度；播完的時段到了就自己下播。

## 7. 提示詞與畫面

- L0–L4、CL、C5、W1、C6：用定稿。
- **指令的說明不寫在指令上**：`go_live`、`watch_live`、`tip_host` 都標 `unlisted`，L2 的字放提示詞片段（`tasks: ['intent']`），不然沒有帳號的一局也會多這幾行（INV-99）。`go_live` 那一段在有可以直播的帳號、而且不在直播中時送（附帳號的 id 與名字）；`watch_live` 在這一輪提到「直播」或現在正在播的人的名字時送（`core.turn.mentions`，附 id）；`tip_host` 只在 `watch_live` 裡送。`stream_act`、`quick_rest` 有 `scenes`，核心本來就只在直播中列（`quick_rest` 只有 `ui`）。
- `platformPages`：`live`（開播頁：播什麼、用什麼播（「手機」；這裡有電腦時多「電腦：〈label〉，觀眾與收入多兩成」，預設選它）、穿什麼、尺度（日常、養眼、擦邊、大膽、露骨，預設日常）、怎麼播、幾段；上方一句「在〈地點〉播・鏡頭：出片」；尺度條；警告次數；按鈕「開始直播」；這裡沒有電腦時表單下面一句提示）。表單的 `key` 就是 `go_live` 的參數：`kind`、`with`、`outfit`（第一個選項是空字串「現在這身」）、`level`、`quick`（空字串「進場播」／`quick`「快速播」）、`segments`（1–8）。送出一律 `run: 'quiet'`：進場播時場景還在，引擎會照一般的一輪寫正文；只有快速播、又沒出事時才是安靜的一輪。`preview: { crowd: 'photos.look', label: '照一下鏡子' }`：按了才花 AI；沒按時鏡頭與尺度用 `photos.camera` 的預設。
- `view`：回傳 `SceneScreen`：`stats` 是觀眾（`from` 是上一段的）、本場打賞（`by: 'lines'`，`from` 是上一段為止的合計）；`segments` 一段一條（`turn`、「第 2 段 · 21:30 · 擦邊」，看得到這一段被判成哪一檔）、尺度條與一句話、事件卡、最後警告卡、按鈕「下播」（`buttons`）；看直播的送禮放 `tools`；快捷句：「回〈最近打賞的人〉」「謝謝大家送的禮物」「聊聊今天的事」與 `kind` 對應的一句；`quick.left` 大於 0 時按鈕「當沒看見，把剩下的播完」；`until` 還沒到時 `progress` 寫「打算播到 23:30」與按鈕「快速播完剩下的」。剛下播的那一輪 `ctx.scene.current` 已經不是直播：照 `last` 回結算（`rows` 一段一行；快速播也用它），再下一輪核心不會再問。
- 沒有在直播時，正文與萃取的提示詞裡什麼都沒有；意圖解析只有上面兩段（都不成立時一個字都沒有）。

## 8. 要測的

1. 收入：自己與工作室各跑一場三段，`earn` 每段一次、金額等於公式；同樣的條件進場與快速的平均相同；`livestream` 沒有送任何收支（INV-95）。
2. 總覽 §6.1 的流水表逐格；0 粉、100 萬粉的上下限。
   電腦：在家有、帶著出門、放在別的住處、搬家之後、送人之後；工作室的在職、離職、不在工作室；兩台取高的；同一個種子漲粉不變、流水與觀眾多 `boost` 倍。
3. 打賞名單加總等於總額；總額 ¥5 時一筆小禮物；同一個種子相同。
4. 線：到警告線兩段只記一次；封禁線第一次、第二次；停用後不能再開；工作室的帳號停用時「上班」照舊（流水回到職業的）；沒有線的平台。
5. 播到精力不夠、滿六小時自己下播，沒有多一筆被拒絕的行動。
6. 快速播三段沒事：安靜的一輪、不呼叫 AI、場景結束、錢與三段相符；第二段出事：停下、正文、`quick_rest` 播完；尺度照玩家選的、不超過警告線的前一檔，`quick_rest` 沿用上一段。
7. 聊天室：每一筆打賞、訂閱、警告剛好出現一次（AI 寫得少、寫得多、失敗時都是）；正文引用零則、三則、七則、主角自己的；重複上一段的；替主角發言；整批是拒絕的說明（沒有 AI 留言、沒有通用留言，再試一次之後才有）；設定關掉時用通用留言。
   訂閱：第一次到門檻、一次多好幾人分段報、人數變少；沒有動到帳戶的錢，本場打賞不含它。
8. 離開：用手機走到別處照播；用電腦離開住處就下播並結算、在同一戶裡走動不算；工作室的帳號離開工作室。說再播兩小時：這一輪只播一段，`until` 對，快速播完剩下的段數對，過了時間按鈕消失。沒送 `stream_act` 時是日常檔。
9. 重生成一段：錢、粉絲、觀眾不變，聊天室換新；重新判定會變；切換版本；倒回到開播之前；直播中存讀檔。
10. 看直播：按鈕與打字送禮各扣一次；只寫金額；錢不夠；重生成不重複扣；時段到了下播。
11. 沒載入 `photos`、`feed`、`housing`、`skills`、`body`、`wardrobe` 時照跑。沒有帳號時提示詞一字不差。
