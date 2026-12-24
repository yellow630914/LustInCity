# M9-feed

> 已決定（使用者 2026-12-23）。提示詞用 `M9-prompt.md` 的定稿（試寫過了，結果在 `dev/reviews/whitebox-2026-12-23-M9-social-prompt.md`）。

- 交給：lic-feature
- 匯出：`feedModule`（`modules/common/feed/index.ts`）
- 目標：題材模組 `feed`：別人的帳號、動態（種子與路人）、追蹤、按讚、留言、陌生私訊、滑手機的時間；朋友圈（§6，自己一個檔案 `circle.ts`）。
- 設計書出處：10 章 §6（以 ADR 0052 為準）；11 章 §3；`dev/work/M9-overview.md` §3
- 層：題材（`engine/src/modules/common/feed/`，新）
- 前置：`M9-core`、`M9-platform`
- 可以改的路徑：`engine/src/modules/common/feed/**`、`engine/tests/`；`engine/src/modules/common/phone/commands.ts` 只能讓 `send_message` 的 `sources` 多 `system`
- 可以用的介面：查詢 `platform.*`（含 `platform.photoField`）、`photos.{get, pic, scenes}`、`phone.{contacts, isContact}`、`core.people.{find, label, active, facts, isProtagonist}`、`relations.get`、`core.turn.mentions`；貢獻 `platformPages`、`notices`；收集 `feedNews`；後續指令 `create_npc`、`add_contact`、`send_message`、`modify_stress`、`spend`、`edit_fact`
- 不可以做的事：不 import 其他模組；程式不寫平台的名稱；讀到的東西不自動改壓力、錢、事實；沒互動過的路人貼文不進存檔；不提示誰是騙子；不因為 AI 可能拒寫就少給素材、多加限制（使用者 2026-12-23）；不改 `modules/common/index.ts`；不 commit。
- 驗收測試：`engine/tests/pending/M9-feed.test.ts`（32 條，已用拋棄式的參考實作跑通過）

## 1. 資料

```typescript
// world.modules.feed
interface FeedData {
  accounts: { id: string; platform: string; name: string; text: string; fans: number; npc?: string
              perDay: number; topics: string[]; live?: { days: number[]; from: number; hours: number; kind: string }[] }[]
  recipes: { platforms?: string[]; people: string[]; topics: string[]                       // 沒有 platforms 的給其他平台用
             tones: { text: string; ask?: true; short?: true }[]                           // ask：「求助」這種；short：「只丟一句」這種
             lengths?: [chars: number, n: number][] }[]                                    // 一頁裡各種長短幾則，例 [[10,2],[30,3],[70,3]]；省略＝單子不寫長短
  city: { text: string; clue?: true; platforms?: string[]; weight?: number }[]              // 同城話題；clue：可以「記下來」的消息
  starters: { platform: string; tab: 'follow' | 'rec' | 'city'; who: string; text: string; tags: string[]; pic: string; picText: string }[]
  dms: { kind: string; weight: number; minFans: number; hint: string; platforms?: string[] }[]
  circle?: { perDay: number; max: number; topics: string[] }   // 朋友圈：每人每天的機率、一天最多幾則、日常小事的題目（§6）
  perPage: number                        // 8
}
// 存檔
interface Other { id: string; platform: string; name: string; text: string; fans: number; npc?: string; followed?: true }
interface Seed {
  id: string; platform: string; who: string                          // Other 的 id，或 '' 匿名；circle 是人物的 id
  tab: 'follow' | 'rec' | 'city' | 'circle'                          // follow：固定帳號發的（追蹤了在「關注」，沒有就混進「推薦」）；rec：互動過、存下來的路人
  at: GameTime; fact: string
  clue?: true                            // 產生時由資料決定；「記下來」記的就是 fact
  text?: string; tags?: string[]; pic?: string; picText?: string; mood?: -1 | 0 | 1; want?: string   // 打開時寫的
  liked?: true; noted?: true; comments?: { who: string; text: string; me?: true }[]   // 主角留的話也在 comments 裡，標 me
  paid?: number                                                      // 解鎖付了多少；有值就看得到
}
interface Dm { id: string; platform: string; account: string; kind: string; at: GameTime; who?: string; text?: string; answered?: string }
interface FeedState {
  others: Other[]                        // 只存和世界資料不同的（追蹤過、接上人物）與路人；其他的從世界資料讀
  seeds: Seed[]; dms: Dm[]               // Dm.answered：建檔後的人物 id
  pages: Record<string, number>          // 每個平台的「推薦」寫到第幾頁（0 起）
  openings: string[]                     // 最近 15 則路人貼文的開頭 12 字
  used: { minutes: number; mood: number; notes: string[]; turn: number }   // turn：哪一輪之後用的（§4）
}
// 開局 start.modules.feed：{ followed?: 帳號 id[] }
```

## 2. 種子

- 時間推進時（tick，每小時桶一次）：每個帳號以 `perDay ÷ 24` 的機率產生一則，話題從 `topics` 挑、避開最近三則；同城話題每個平台每天約兩則。**不用 `ctx.rng`**，用 `stableUnit(種子, 帳號 + 那個整點)`：一段一段等和一次跳過去長出來的一樣，也不會讓別的模組的運氣跟著變。只看 `platform.installed` 裡有的、而且能發文或直播的平台。一次推進裡每個帳號最多 3 則（留最近的）、同城每個平台最多 6 則。tick 用 `interval: 'hour'`，一次推進最多發一個事件（新的種子、私訊、順便清過期的）。
- 貢獻點 `feedNews`（參數 `{ since }`；值 `{ id, text, clue?, platforms?, who? }[]`）：別的模組給的新聞，每個 id 只收一次。第一版的貢獻者：`organization`（已經有的事件一句話；查緝在 `M9-heat`）、這個模組自己（主角的貼文 `burst` 時一則匿名的議論）。
- 正文裡某人發了動態：萃取 `record_post { who, platform?, text }`，`who` 是人物時沒有帳號就建一個（寫明是朋友圈、或沒寫平台而那個人沒有帳號時，記成朋友圈，§6）。**`who` 是主角（id、名字、「主角」、她的帳號名）時不記**：發文由遊戲或 `record_account` 處理；只有朋友圈例外（§6）。
- 建檔的新人物和某個帳號同名（例：看直播時萃取把主播建成人物）→ 那個帳號的 `npc` 接上他，不多一個帳號。
- 每個平台每個分頁留 20 則、14 天；有互動過的（按讚、留言、付費）多留到 40 則。
- 不是人物的 `who`（「某個攝影師」）：同名的帳號有就記在那裡，沒有就照 `platform` 建一個；看不出平台時拒絕。事件可以撤銷。`text` 存成 `fact`，內文一樣打開才寫。

## 3. 分頁與呼叫

貢獻 `platformPages`（參數 `{ platform, page, id? }`；`M9-platform` §6）：能發文或直播的平台給 `home`（推薦，打開時的那一頁）、`follow`、`city`、`onair`，四個放在上方分頁 `tabs`，順序是關注、推薦、同城、直播中；有 `chat` 的給 `dm`；一則的詳情是 `read`（`id` 是種子 id，`back` 回 `home`）。上方分頁的 `id` 就是頁名，`onair` 只有平台能直播、而且載入了 `livestream` 時才列。

| 分頁 | 卡片 | 要不要寫 |
|---|---|---|
| 推薦 `home` | 寫過的（存起來的路人、還沒追蹤的固定帳號）；這個平台一頁都沒寫過時加上 `starters` | 永遠有下一頁。一頁裡最多兩則是還沒追蹤的固定帳號的種子，其他是路人 |
| 關注 `follow` | 追蹤的 `others`、是聯絡人的人物的種子，新的在前 | 還沒有 `text` 的種子一次寫完（最多 8）；都寫過就沒有 `more` |
| 同城 `city` | `tab: 'city'` 的種子 | 同關注 |
| 直播中 `onair` | 貢獻點 `feedLive`（參數 `{ platform }`，值是卡片的陣列；`livestream` 給），`layout: 'rooms'` | 不用 |

- 三個分頁的 `cards.more` 都是 `{ crowd: 'feed.page', params: { platform, tab: 'rec' | 'follow' | 'city', page } }`。`page`：推薦是 `pages[平台]`，寫完一頁（存回時）加一；關注與同城是已經寫好幾則。**寫完一批，介面重新拿這一頁，用新的 `more` 要下一頁**，不另外傳「從哪一則之後」。推薦的 `page` 不是現在這一頁時 `build` 回 null。
- `build` 出單子，每則一行「編號｜誰發的｜題材或發生的事｜口氣｜長短｜收尾｜圖」，欄位的寫法照 `M9-prompt.md` 的 F1（沒有圖就整欄不寫）。由 `stableUnit(種子, 平台 + 頁的序號)` 從 `recipes` 抽；人物類型與題材各自洗牌之後輪流配，連續五頁不能有重複的組合。`parse` 要用同一個函式算出同一張單子，才知道第 `n` 列是誰。附平台的 `voice`（沒有就用 `description`）、`openings`。人物的種子另附那個人的一行簡介與最近三條筆記（`core.people.facts`）。
  - **長短寫在每一列**：只在說明裡講「一半要短」沒有用（試寫 A2）。`short` 的口氣一律配最短的。沒有 `lengths` 的平台（抖音，本來就短）整欄拿掉，說明裡的「長短」兩處也拿掉。
  - **收尾寫在每一列**：每頁最多一列「問一句」，給 `ask` 的口氣；其他都是「直接停」。`ask` 的口氣同一頁最多一則。
- 輸出一行一則 `{"n":1,"who":"…","text":"…","tags":["…"],"pic":"cafe","picText":"…","mood":0,"want":"…"}`。`parse`：
  - `n` 對得上才收，重複的不要（一則的 `id` 由單子決定，核心會擋掉同一批裡重複的 `id`）；`text` 超過 160 字時切在最後一個句號（沒有就切在 160 字）；標籤去掉開頭的 `#`；`mood` 夾在 −1、0、1；`pic` 不在清單就 `other`。
  - **所有種子的 `who` 由引擎寫**（匿名的寫「匿名」），不看 AI 寫了什麼；路人的 `who` 等於主角、她的帳號名、認識的人的名字時，換成「用戶」加四位數字。
  - `want` 是空字串、`null`、「無」「沒有」時當作沒有。AI 寫的 `clue` 不看：試寫時九句裡有三句是憑空的。
- **一頁不一定有 8 則**（試寫時有一頁只有 7 則）：回來幾則就是幾則，不補呼叫；沒寫到的種子留著下一頁再寫，路人的就算了。
- 存回 `seeds_written`：只存種子的內文；路人的只記開頭 12 字、頁數加一，並且算這一頁的時間（§4）。
- **路人的卡片**（與 `starters`）：id 是 `s:<平台>:<頁>:<n>`（`starters` 是 `s:<平台>:start:<第幾則>`），卡片寫 `keep: { command: 'keep_post', params: { seed, other } }`（`M9-core`：介面對這張卡做任何事之前先送它）。`keep_post`（`app`、`unlisted`）把參數重新清過（平台存在、字數、標籤、粉絲數），存成 `Other` 與 `Seed`，**id 不變**；已經存過就什麼都不做。所以按讚、追蹤、留言、解鎖的指令都只收 `id`。
- 讚數由引擎寫：`(20 + 粉絲 × 0.04) × (0.3–2)`，`stableUnit(種子, 貼文 id)`；主角按了讚加一。路人的粉絲同樣用種子抽（三十到一萬）。
- 失敗或拒寫（`source: 'none'`）：什麼都不存，畫面照原樣顯示 `runCrowd` 給的 `reason`（服務回傳的錯誤、或模型說的那段話；不加工），加「再試一次」。再試就是同一批素材再送一次，不改寫素材。
- 詳情頁的 `more` 一次一種：還沒有留言是 `feed.comments { id, n }`（寫 4–8 則；朋友圈沒有這個）；最後一則留言是主角的，是 `feed.reply { id, n }`（1–2 則，作者或別的網友）。`n` 是現在有幾則，讓下一次的參數不同。作者是人物時附關係的一句態度。存回同一個指令 `comments_saved`。
- 留言、回覆的 `parse` 丟掉 `who` 等於主角、她的帳號名、認識的人的（回覆時作者本人除外）。
- 給這幾個呼叫的主角一律寫**帳號名**，不給本名，作者是認識的人時也一樣：試寫時朋友在公開留言直接叫了她的本名。在那個平台沒有帳號時寫「（還沒有帳號的人）」。

## 4. App 動作

| 指令 | 規則 |
|---|---|
| `keep_post { seed, other }` | 見 §3 |
| `like_post { id }`、`follow_account { id }`（貼文或帳號的 id；再按取消） | 立刻；沒有帳號也可以 |
| `comment_post { id, text }` | 沒有帳號時拒絕「要先開一個帳號」；詳情頁的留言鍵這時換成「開帳號才能留言」（`go` 到 `me`，那一頁就是開帳號的表單）。記進 `used.notes`「在〈平台〉給〈誰〉留言：「…」」 |
| `unlock_post { id }` | 付費貼文的平台（`paid.needs` 是 `post`）三則有一則鎖著（同城的不鎖）：價錢由引擎定（¥18–88，`stableUnit`），卡片寫 `locked`、圖的描述寫「付費內容」；`spend`，錢不夠整個不算 |
| `note_clue { id }` | `clue` 的才有「記下來」：後續指令 `edit_fact { text: fact }`（`M9-core` 讓它可以跟在 App 動作後面），標 `noted`；按過的寫「記下了」、灰掉 |
| `seeds_written`、`comments_saved`、`dm_written`（存回，`unlisted`） | `seeds_written` 順便算時間：寫一頁 5 分鐘，`mood` 是那頁的加總（夾 ±3）；看到人物的種子記一句「看到〈誰〉發了：…」（一頁最多兩句）。寫過的再看不算時間，介面不用另外回報看了哪一頁 |

- 發文（10）、拍照（5，影片 10–30）、傳到群裡（5）、發朋友圈（10）的分鐘：訂閱 `post_published`、`photo_taken`、`group_sent`、`moment_posted`，事件標 `manual` 而且 `minutes` 大於 0 時加進 `used`（正文裡做的 `minutes` 是 0，時間由那一輪過）。
- 收起手機：模組宣告一個沒有畫面的面板（`feed.used`，放在 `phone` 分頁，`render` 回 null，所以沒有圖示），它的 `leave` 在 `used.minutes` 大於 0 時回傳「滑手機 N 分鐘」與指令 `use_phone`；`use_phone`（`ui`）推進時間、`modify_stress { delta: clamp(−mood × 1, −5, 5) }`、把 `notes` 寫進判定摘要（最多三句）、清空 `used`。玩家把小標籤拿掉時不補算：`used.turn` 記著是哪一輪之後用的，和現在的輪次不同就當作 0，下一次用時從頭算（不用另外的事件去清）。
- 「想買」是 `say`，內容「想買〈want〉」。

## 5. 私訊

- 私訊頁（每個平台自己的）：陌生私訊，加上從這個平台認識的人（`Dm.answered`）；後者點了開到「訊息」App 的那個對話（`phone.messages`，`page: 'chat'`）。
- 陌生私訊：和種子同一個 tick，每個帳號（有 `chat` 的平台、沒有被封）每天的期望數 `min(3, 0.15 × log10(粉絲 + 1)²)`，種類照 `dms` 的比重；同時最多 8 封，沒回的三天後消失。頁 `dm` 帶 `id` 是一封的對話（`chat`：打開就要 `feed.dm`，寫好之後才有輸入框）。`feed.dm` 寫名字與第一句，存回。材料附主角在那個平台最近兩三則貼文的第一句與圖（沒有就寫「還沒發過東西」），不然模型會編她發過的東西。種類有 `lines`（分類的現成句子）的不呼叫 AI：打開時挑一句最近 30 次沒用過的，寄件人是「用戶####」。
- 回覆 `answer_dm { id, text }`（`ui`，在對話裡按傳送立刻跑一輪，`run: 'turn'`；`input: 'text'`）：依序送 `create_npc`（名字、年齡 22–45 用 `stableUnit` 抽、描述用種類的 `hint`）→ `add_contact` → `send_message`，後兩個用名字找人。`send_message` 要寫 `{ byPlayer: true }`（`M9-core`），不然會被「進入手機訊息要等玩家開口」擋下。之後就是現有的手機訊息場景。訂閱 `npc_created` 把 `Dm.answered` 換成人物 id（同一個訂閱也接上同名的帳號，§2）。
- 新的陌生私訊給一則通知（不寫內容，只寫平台與種類「有人私訊你」）。

## 6. 朋友圈（`circle.ts`）

使用者：「改成微信全部加」。住在訊息 App 裡的平台有 `circle` 時才有（`M9-platform` §6.1）；名稱用 `circle.name`，程式不寫「朋友圈」「微信」。**只有認識的人，沒有粉絲、收入、尺度線、陌生人。** 不做分組可見、訪客紀錄、三天可見。

- **認識的人** `circleOf(ctx)`：`phone.contacts` 加上在場過的人物（`lastSeenTurn` 有值），去掉移除的與主角。沒載入 `phone` 就只看後者。（「在場」的判斷用記憶掛點的 `present`，見下面「給正文與萃取」。）
- 頁：`circle`、`circlePost`（`id` 可以是相簿的照片，先選好）、`read`（別人的一則或主角的一則）；都透過 `platformPages` 給，`platform` 組成訊息 App 的頁（`M9-platform` §6.1）。沒有 `feed.circle` 資料、或平台沒有寫 `circle` 時全部沒有。
- **他們發**：和其他種子同一個 tick：每人每天 `perDay`（0.2）的機率，同一天最多 `max`（4）則；一次跳很多天時每人最多補 1 則。題目從 `topics` 抽，避開那個人最近三則。只存 `{ tab: 'circle', who: 人物 id, fact: 題目 }`，留 30 則、14 天。
- **打開才寫**（`feed.circle`，`kind: 'voice'`，提示詞 F5）：這一頁沒有 `text` 的一次寫完，最多 8 則，存回 `seeds_written`。每列給：他是什麼樣的人（人物描述一句）、和主角的關係（`relations` 的態度一句）、最近的事（筆記最多三條，全部照送）、題目、**上次發過**（這個人最近兩則已經寫好的內文，各前 40 字；沒有就寫「沒有」）。
  上次發過是 A8 試出來的：筆記隔三天還在，沒有這一欄時室友連續三次都在寫冬瓜。素材不刪，提示詞寫明不要再寫同一件事（這一欄還沒用真 AI 試過，白箱 A 驗）。不編大事、不說出他不會公開講的事，由提示詞要求。沒有資料的欄位寫「不清楚」。
- **畫面**（頁 `circle`，標題 `circle.name`，底部的按鈕 `bar`「發一則」）：`cards`，`layout: 'list'`，主角與認識的人的混在一起，新的在前。別人的：頭像、名字、文字、圖、時間、「讚」；不顯示讚數。點開（`read`）底下只有主角的留言與他的回覆。主角的：有讚數與留言數，點開多一行「周以寧、陸遲按了讚」、一顆 `run: 'edit'` 的「刪除」。
- 按讚、留言沿用 `like_post`、`comment_post`、`feed.reply`、`seeds_written`（一頁 5 分鐘）。差別：不用帳號；主角用本名；只有作者會回（`feed.reply` 只要一則，`who` 由引擎填）。
- **主角發**：頁 `circlePost`：`form`（`photoField`、文字、「發表」），指令 `post_circle { text?, photo? }`（`ui`、`app`；至少一樣）。相簿的 `photoActions` 多一顆「發到〈circle.name〉」。

```typescript
interface Moment {                                  // FeedState 加 circle?: Moment[]，留 30 則；第一次發才出現
  id: string; at: GameTime; text: string; photo?: string
  likes: { who: string; after: number }[]           // 幾小時後出現
  talk: { who: string; after: number; text?: string }[]
  mine: { text: string; at: GameTime }[]            // 主角在底下留的話
}
```

  - **誰按讚、誰留言，發的當下就定好**（`stableUnit(種子, 貼文 id + 人物 id)`，重生成不會變）：讚的機率 `0.35 + 好感 ÷ 250`，夾在 0.1–0.8；按讚的人裡三成五會留言，最多 4 個。`after = 12 × u²` 小時，不到 0.2 當作 0。之後認識的人不補。
  - 時間到了的留言，打開時才寫（`feed.circleTalk`，提示詞 F6），名字由引擎填，存回。失敗時顯示 `reason` 加「再試一次」。
  - 花 10 分鐘，加進 `used`。
- F5、F6 的 `parse`：`n` 對不到、重複的不要；`who` 一律由引擎照 `n` 填。模型把一個人的話拆成兩則時編號會錯位，程式看不出來，靠提示詞的「一個人剛好一則」。
- **正文裡主角發了**：`record_post` 的 `who` 是主角、`platform` 剛好是 `circle.name` 時，記成 `Moment`（同一個函式），這一輪主角新拍進相簿的最後一張就接上。只寫平台名稱（「微信」）的不收：多半是傳到群裡或傳訊息。
- **給正文與萃取**：同一句話「主角在朋友圈發過，認識的人看得到（提不提由他）：9/1 21:10「…」（圖：晚霞）」，最多兩則，三個地方送：
  - 上一段正文之後發的：片段 `feed.just`（只給正文），只有下一輪。
  - 三天內發的、而認識的人在場或正在傳訊息：記憶掛點 `memory`（只給正文；`collect(ctx, q)` 的 `q.present` 有在場與正在傳訊息的人，做法照 `phone.recent`；`entities` 寫那幾個人，`importance` 3）。模組自己判斷不了誰在場，不要自己寫。
  - 萃取：接在 E2 那一段後面，加「（已經記過的，不要再記）」。

## 7. 提示詞

- 平常什麼都不送：`record_post` 標 `unlisted: true`，用法寫在提示詞片段 E2（`tasks: ['extraction']`，做法照 `treatment.extraction`）。`use_phone` 那一輪由判定摘要帶。萃取的 `record_post` 說明（E2，片段 `feed.record`）只在這一輪提到平台的名稱或別名（住在訊息 App 裡的不算）、「發文」「動態」「貼文」或 `circle.name` 時送；世界資料沒有 `circle` 時，說明裡朋友圈那一句整句拿掉。

## 8. 要測的

1. 種子：同一個種子產生的相同；一次跳十天的上限；20 則與 14 天；新聞同 id 只收一次。
2. 沒打開時不呼叫 AI；打開寫過的分頁不呼叫；寫到一半中止，寫好的留著、其他的下次再寫。
3. 寫好的字：重生成、切換版本、倒回、存讀檔不變。路人貼文不在存檔裡；按讚之後在。
4. 單子：連續五頁沒有重複的組合；長短的則數、「問一句」最多一列、求助的口氣最多一則、`short` 配最短的；主角的名字與聯絡人的名字不會被當作路人。
   `parse`：213 字的一則切在句號；AI 改了種子的帳號名、寫了 `clue`、`want: null`、標籤帶 `#`、`n` 重複；八則只回七則、一則都沒回。
5. `use_phone`：時間、壓力上下限、判定摘要；拿掉小標籤。
6. 解鎖：錢夠、不夠；扣款在每個分支都有一次。
7. 回陌生私訊：人物、聯絡人、訊息、場景一輪內完成；重生成不會多一個人。
8. 沒有帳號時的每一個按鈕。沒載入 `phone`、`relations`、`organization` 時照跑。
9. 沒碰手機的十輪：三種提示詞一字不差。
10. 朋友圈：
    - 誰會發：聯絡人、在場過、移除的、沒見過的世界包人物；沒有人時一句「還沒有動態」；一天的上限；跳十天。
    - 打開寫一次、之後不變；送出去的素材有三條筆記；同一個人第二次發時帶著上次寫的；沒有資料的人不會讓呼叫壞掉。
    - 主角發：同一個種子同一批人按讚；好感 −100、0、100 的機率；時間沒到看不到，到了才寫留言；沒有朋友時照樣發得出去；失敗後再試。
    - 萃取：主角加朋友圈會記、接上照片；主角加「微信」不記、主角加抖音不記；室友加朋友圈記成種子；撤銷。
    - 提示詞：發完的下一輪有一句；隔天認識的人在場時有、不在場時沒有；第四天沒有；沒發過的一局一字不差。
    - 世界資料沒有 `circle`：沒有這一頁、沒有種子、萃取說明沒有那一句。
    - 重生成、切換版本、倒回、存讀檔：App 裡發的在每個分支都有，正文寫的跟著那個分支。
