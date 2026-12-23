# M9-platform

> 已決定（使用者 2026-12-23）。提示詞用 `M9-prompt.md` 的定稿（試寫已完成）。

- 交給：lic-feature
- 匯出：`platformModule`（`modules/common/platform/index.ts`）
- 目標：題材模組 `platform`：平台資料、主角的帳號、發文與反應、兩條線、引流、訂閱的人數、工作室的帳號；每個平台一個 App，加上應用商店；也讓「住在訊息 App 裡的平台」（微信）接得上（§6.1）。收費群是同一個模組裡的另一個檔案，在 `M9-groups`（接著這張做），朋友圈在 `M9-feed`，這裡只留好位置。
- 設計書出處：10 章 §2–§4（以 ADR 0052 為準）；`dev/work/M9-overview.md` §2.6、§5、§9、§10
- 層：題材（`engine/src/modules/common/platform/`，新）
- 前置：`M9-core` A、`M9-phone`、`M9-income`（貢獻點 `incomes`）、`M9-photos` 的查詢（介面先定，可以並行）
- 可以改的路徑：`engine/src/modules/common/platform/**`、`engine/tests/`；`engine/src/modules/common/contract/data.ts` 只改 `parseClause` 的 `type` 那一行（§4「工作室帳號」）；`engine/src/modules/common/phone/{present,types}.ts` 只加 §6.1 的收集點
- 可以用的介面：查詢 `photos.*`、`skills.bonus`、`occupation.month`、`housing.homes`、`core.turn.mentions`（這一輪提到任何一個字詞嗎：玩家的話，加上這一輪的正文）；`economy.received`；訂閱 `contract_signed`、`contract_ended`、`shift_worked`；貢獻 `incomes`
- 不可以做的事：不 import 其他模組；程式不寫平台的名稱；不送任何收支指令（INV-95；訂閱的錢由帳務入帳）；過線不擲骰；不改 `modules/common/index.ts`；不 commit。
- 驗收測試：`engine/tests/pending/M9-platform.test.ts`（32 條，已用拋棄式的參考實作跑通過）

## 1. 世界資料

```typescript
// world.modules.platform
interface PlatformData {
  platforms: PlatformDef[]
  levels: { name: string; hint: string }[]             // 五檔的名稱與說明
  starts: number                                       // 觸及的底：500
  perFan: number                                       // 0.35
  rules: { warnKeepDays: number; limitDays: number; stopDays: number; relapseDays: number }  // 30、7、7、30
  curve?: { rise: number; fall: number; gain: number } // 漲粉曲線（下面「漲粉」）；預設 1500、12000、1.25
  studio?: { platform: string; fans: [number, number] }
}
interface PlatformDef {
  id: string; name: string; aliases?: string[]; accent?: string
  icon?: string; glyph?: string                        // 桌面圖示：圖示名或一兩個字
  get?: 'store' | 'invite'                             // 省略＝開局就裝好；store 要下載；invite 要邀請碼
  description: string                                  // 氣氛、觀眾、文化，一兩句
  voice?: string                                       // 貼文的文風，300 字以內（給便宜的 AI）
  layout?: 'masonry' | 'reel' | 'list'                 // 省略＝list
  in?: 'messages'                                      // 沒有自己的 App，住在訊息 App 裡（§6.1）；最多一個
  circle?: { name: string }                            // 認識的人看得到的動態（「朋友圈」）；只有 in 的平台能寫，內容在 M9-feed
  post?: true; live?: true; chat?: true
  group?: true                                         // 可以開群：App 多一頁「群」（內容在 M9-groups）
  video?: number                                       // 貼文放影片時觸及的倍率，省略＝1
  warn?: 2 | 3 | 4 | 5; ban?: 3 | 4 | 5                // 省略＝沒有那條線
  reach?: number; tip?: number; grow?: number; cut?: number   // 省略＝1、1、1、0.5；不能發文、不能直播的用不到
  hot?: [number, number][]                             // 熱門時段 [從幾點, 到幾點)；跨夜寫 [21, 26]；省略＝沒有
  paid?: {                                             // 訂閱。每個平台同一個設定，差別只在資料
    name: string                                       // 銀行裡的名稱：「B站大航海」
    unit: string                                       // 付錢的人叫什麼：「艦長」
    joined: string                                     // 直播間的一句：「開通了艦長」
    every: 'week' | 'month'                            // 每週一、每月 1 日，結上一期的
    price: number                                      // 每人每期；平台照 cut 抽
    perRoot: number                                    // 人數 ＝ ⌊√粉絲 × perRoot⌋
    minFans: number                                    // 粉絲到這個數才開放
    needs: 'post' | 'live'                             // 這一期要發過文，或開過播
  }
}
// world.start.modules.platform：{ accounts?: Partial<Account>[]; installed?: string[] }
// 存檔
interface PlatformState {
  installed: string[]                    // 多裝的
  heard: string[]; invited: string[]     // 正文提過的、拿到邀請碼的
  custom?: { id: string; name: string; description?: string }[]
  accounts: Account[]; posts: Post[]
  preview?: { account: string; photo?: string; text: string; level: number; fit: 0 | 1 | 2; tags: string[]; guess?: true }   // 上一次「看看效果」（§5）；發出去就清掉
}
```

清單外的平台：`custom: { id, name, description? }[]` 存在存檔，其他欄位用預設（`post`、`live`、`chat`、`group` 都有，沒有線，係數 1，抽成 0.5，`list`，`get: 'store'`）。正文寫的平台名稱對得到清單上的（id、名稱、別名）就是那一個，不另外建。

## 2. 帳號

```typescript
interface Account {
  id: string; platform: string; name: string; bio?: string
  link?: string                          // 自己另一個帳號的 id（引流）
  carry?: number                         // 引流還沒湊滿一個人的零頭
  fans: number; likes: number            // 累計獲讚
  warns: { at: GameTime; why: string }[] // 三十天內的
  limitedUntil?: GameTime
  stopped?: { until: GameTime | null; why: string }   // null＝永久
  lastStop?: GameTime
  level?: number                         // 最近內容的尺度檔，給尺度條的白點
  regulars: { name: string; last: GameTime; times: number; npc?: string }[]   // livestream 寫入，最多 8
  lastLive?: GameTime                    // 最近一次開播（livestream 寫入）
  members?: number                       // 直播間已經報過的訂閱人數（livestream 寫入，§4）
  contract?: string; org?: string
  now?: string                           // 目前的情形，一句話（萃取記）
  at: GameTime
}
```

查詢 `platform.standing(id)` → `{ state: '正常' | '限流中' | '停用中' | '已封', warns: number, until?, text }`，畫面與提示詞都用它。

其他查詢（`feed`、`livestream` 用，都回複本）：`platform.list()`、`platform.find(id、名稱或別名)`、`platform.installed()`（id）、`platform.accounts(平台?)`、`platform.account(id)`、`platform.posts(帳號?)`、`platform.growth(id)`、`platform.paid(id, 粉絲?)`、`platform.crossed(帳號 id, level, { when, previewed })`（§3「線」）、`platform.photoField()`（§6：從相簿選一張的那一欄）。模組之間不能直接 import，所以要開成查詢。

## 3. 貼文

```typescript
interface Post {
  id: string; account: string; at: GameTime
  text: string; tags: string[]; photo?: string; level: number; fit: 0 | 1 | 2
  goal: { views: number; likes: number; comments: number; saves: number; fans: number }   // 發布時就定好
  now: { views: number; likes: number; comments: number; fans: number }                   // 長到哪裡
  burst?: true                           // 爆了
  removed?: true                         // 被下架
  comments: { id: string; who: string; text: string; me?: true; at: GameTime }[]          // 寫出來的，最多 30
  wrote: number                          // 寫留言時的讚數（變成三倍以上才再寫一批）
}
```

每個帳號留 30 則。

### 觸及

`views = (starts + 粉絲×perFan) × reach × 時段 × 契合 × 鏡頭 × 影片 × 尺度 × 運氣 × (1 + skills.bonus('post')) × 限流 ÷ 今天第幾則`

- 時段：`hot` 內 1.2；1–6 點 0.7；其他 1。契合 `[0.7, 1, 1.25]`。尺度 `[1, 1.1, 1.2, 1.3, 1.4]`。限流 0.5。鏡頭 `photos.factor(photo)`，沒有照片 0.85。影片：`photo` 是影片（`photos.get(id).clip`）時乘平台的 `video`，其他 1。
- 運氣：`u = stableUnit(種子, 'post:' + id)`；`u < 0.5` → 0.5–0.9；`< 0.88` → 0.9–1.6；`< 0.985` → 2–4；其他 8–20（`burst`）。區間內的位置用 `stableUnit(種子, 'post2:' + id)`。
- 讚 = views × (4% + 5% × `stableUnit(種子, 'post3:' + id)`)；留言 = 讚 × 6%；收藏 = 讚 × 10%；粉絲 = views × 1% × `grow` × `growth`（用發布時的粉絲算）。每一個算完就四捨五入成整數，後面的用整數接著算；「今天第幾則」最後除。
- 長：`now = goal × (1 − e^(−小時 ÷ 12))`，發布當下先給 `goal` 的 8%；72 小時後等於 `goal`。時間推進時（tick，每段時間一次，所有貼文與帳號合成一個事件 `numbers_grew`）更新，粉絲的差額加進帳號。沒有還在長的貼文、訂閱也沒到期時不發事件。
- 有 `link` 時，新粉絲的一成也加到連過去的帳號（主角自己的、沒有停用的），再乘那個帳號自己的 `growth`。**零頭存在 `carry`，湊滿一個人才加**：一小時漲兩三個粉時，每次四捨五入會永遠是零。帶過去的不會再往下帶。

### 漲粉：前期慢、中期快、後期慢

**所有由引擎算的漲粉都乘 `growth`**：發文、直播、引流過來的，都用加粉的那一個帳號算。

`x = 粉絲 ÷ 平台的 grow`；`growth = (0.5 + 0.5·x ÷ (x + rise)) ÷ (1 + (x ÷ fall)^1.5) × gain`

| x | 0 | 1,000 | 2,650（最快） | 1 萬 | 3 萬 | 10 萬 |
|---|---|---|---|---|---|---|
| `growth` | 0.63 | 0.85 | 0.93 | 0.66 | 0.25 | 0.05 |

- `grow` 本來就是「這個平台有多大」（OnlyFans 0.12、夜蝶 0.45），所以曲線直接用它換算，不另外加欄位：OnlyFans 三百粉就到中期。
- 正文寫出來的粉絲（萃取）、玩家直接改的，不乘。打賞、觀眾、觸及、訂閱的公式不動。
- 查詢 `platform.growth(帳號 id)` → 這個倍率。`livestream` 用它算每一段漲多少再送 `add_fans`；`add_fans` 照收到的數字加，**不再乘一次**。

### 線（`crossed(ctx, account, level, { when: 'post' | 'live', previewed })`）

寫成一個純函式回傳 `{ warn?: true; stop?: true; text }`，發文與 `livestream` 共用：

- `level >= warn` → 警告一次；三十天內滿三次 → `limitedUntil = 現在 + 7 天`，警告清空。
- 發文 `level >= ban`：`previewed` 才停用（`removed`，`goal` 與 `now` 全部是 0，`stopped.until = 現在 + 7 天`），否則當作警告。
- 直播的封禁線由 `livestream` 數「這一場第幾次」，第二次才呼叫停用。
- 停用時 `lastStop` 在三十天內 → `until: null`。
- 訊息只寫結果，不寫怎麼避開。

## 4. 指令

| 指令 | 來源與種類 | 規則 |
|---|---|---|
| `open_account { platform, name, bio? }` | `ui`，`app`；`intent` 另有 `open_account_said`（同一個函式） | 同平台同名就當作那一個 |
| `publish_post { account, text, tags?, photo? }` | `ui`，`app` | 停用中拒絕並寫理由。尺度、契合、有沒有看過**由引擎對照 `preview`**：帳號、照片、文案（去掉頭尾空白）都和上一次「看看效果」一樣才用它的數字、才算 `previewed`；改過文案就當沒看過。沒有看效果：`level` 用照片的（沒有照片 1），`fit` 1。`tags` 收陣列或一串字（空白、頓號、`#` 分開）。文字與照片至少一樣。`photo` 是相簿的 id，照片、影片都可以。事件 `post_published { post, minutes: 10 }` |
| `post_said { account?, platform?, text, level }` | `intent`，`judged` | 玩家打字說要發文：同一個函式，時間前進 10 分鐘，寫事實；事件的 `minutes` 是 0（時間這一輪已經過了，不要再算進滑手機的時間）。對到不能發文的平台（微信、Telegram）時什麼都不做，也不算被拒絕：交給正文，萃取再記（朋友圈、收費群） |
| `set_link { account, link }` | `ui`，`app` | 簡介放自己另一個帳號的連結；空的是拿掉；連到自己、沒有的帳號拒絕 |
| `edit_account { account, name?, bio?, now?, fans?, stopped? }`、`delete_account`、`edit_post`、`delete_post` | `ui`、`instant` | 粉絲、狀態都可以改（`stopped: false` 是全部恢復正常）。畫面上是 `run: 'edit'` 的按鈕（「我」那一頁與貼文的詳情），打開「編輯」才看得到 |
| `comment_own { post, text, to? }` | `ui`，`app` | 主角在自己貼文下留言或回覆 |
| `comments_written { post, items }`、`preview_written` | `app`、`unlisted` | 存回 |
| `record_account { id?, platform?, name?, now?, fans?, stopped? }` | `extraction` | `account` 也收，當作 `id`（試寫時模型會寫錯）。`fans` 只在這一輪引擎沒有改過那個帳號時收（App 裡做的不算）；要是 0 以上的整數。`stopped: true` 是停用 `stopDays` 天，`false` 是恢復。沒有那個帳號、有寫 `platform` 與 `name` 時建一個。可撤銷 |
| `add_fans { account, n, live?, members? }`、`note_regulars`、`add_warn`、`stop_account` | `system` | 給 `livestream` 用。`live` 有寫時同時記 `lastLive` 是現在、`members` 是這個數 |
| `know_platform { name, description?, invited? }` | `extraction` | 清單外的平台、要邀請碼的平台出現在應用商店；`invited`：正文裡拿到邀請碼、安裝連結或有人帶她加入。名稱對得到已經有的平台、又沒有新的邀請時略過（不算拒絕、不出現警告；試寫時對 Telegram 送過一次）。可撤銷，只退這一次加的（之前就聽過的還是聽過） |
| `install_app { platform }` | `ui`，`app` | 立刻裝好。`invite` 的沒有邀請碼時拒絕「需要邀請碼」 |

- **訂閱**：不自己入帳。貢獻 `incomes`（`M9-income` §1）：每個有 `paid` 的帳號一筆，`ref: paid:<帳號 id>`、`count` 用現在的粉絲算、`cut` 用平台的。粉絲不到 `minFans` 不貢獻。`skip`：這一期 `[from, to)` 沒有發文（看 `Post.at`）或沒有開播（看 `lastLive`）→「這一期還沒有發文」「這一期還沒有開播」；停用中 →「帳號停用中」。貼文只留 30 則，最近一則在這一期內就算有。
- 查詢 `platform.paid(帳號 id, 粉絲?)`（省略用現在的）→ `{ name, unit, joined, count, price, every } | null`，給「我」那一頁與 `livestream`。
- 正文裡主角自己開的收費群，錢在帳務的自訂固定收入，由萃取記；群的畫面與傳過的東西在 `M9-groups`。
- 工作室帳號：訂閱 `contract_signed`（有 `account_ownership` 條款；現在的 `contract` 讀資料時把不認得的 `type` 丟掉，所以簽下來的合約上看不到：`contract/data.ts` 的 `parseClause` 改成**不認得的類型照留**，引擎認得但缺參數的照舊當敘事條款）→ 同一個組織有舊的就接回，沒有就開一個（粉絲用 `stableUnit` 定）；`contract_ended`（`reason` 不是 `replaced`）→ `stopped { until: null, why: '合約結束，帳號歸〈對方〉' }`。

## 5. 便宜的呼叫

| id | 時機 | 輸出 |
|---|---|---|
| `platform.preview`（`judge`） | 發文頁按「看看效果」 | 一行 `{"level":1,"fit":2,"tags":["…"],"draft":"…"}`；`draft` 只在文案是空的時候才寫進格式裡，有寫文案卻回了 `draft` 就丟掉；標籤去掉開頭的 `#`。`parse` 給的那一則是 `{ level, fit, tags: '日常 滬漂', text? }`（代寫的文案放 `text`），鍵和發文表單的欄位相同，介面照著填回去；同時存進 `preview`。退路：`level` 用照片的、`fit` 1、沒有標籤，標 `guess`——**估的不算看過**，最多記警告 |
| `platform.comments` | 打開自己的貼文，讚數是 `wrote` 的三倍以上或還沒寫過 | 一行一則 `{"who":"…","text":"…"}`，則數 `clamp(round(√now.likes), 1, 12)`；讚不到 5 就不呼叫 |

暱稱避開主角與認識的人；`text` 最多 60 字。提示詞用定稿 C3、C4。素材（文案、照片描述、尺度）一律照送，不看尺度。留言失敗或拒寫：什麼都不存，畫面照原樣顯示 `reason` 加「再試一次」；下次打開也會再要一次。

## 6. 每個平台一個 App，加應用商店

面板 `platform.app`（分頁 `phone`，`online`，`group: '平台'`）：

- `apps`：裝好的平台各一個圖示（`key` 是平台 id），角標是那個平台現在有幾則通知（`ctx.gather('notices')` 裡 `app` 是 `platform.app:<平台 id>` 的；不另外存有沒有看過）。順序照世界資料。
- `app(ctx, at)`：`at.key` 是平台。`nav` 的 `page` 依序：`home` 首頁、`groups` 群（`M9-groups`）、`dm` 私訊、`post` ＋（`main`）、`live` 開播、`me` 我（平台沒有的功能不列；`me` 要有 `post` 或 `live`）；第一項就是打開時的那一頁，不認得的頁也回到它。其他頁：`posted` 發布後、`mine`（`id`）一則貼文、`group`、`groupSend`。沒載入 `phone` 時也要建得起來：和 `phone` 宣告同一個 `tabs`（`id: 'phone'`、`layout: 'device'`）。頁面由這個模組與貢獻點 `platformPages`（參數 `{ platform, page, id }`，值 `{ tabs?, blocks, back?, bar?, title?, badge? }`）組成；`feed` 貢獻首頁與私訊，`livestream` 貢獻開播與直播中。沒有人貢獻的頁不列。
- 自己做的頁：**發文**（兩步：選照片或影片、寫文案；選的那一欄寫成一個函式 `photoField(ctx)`，`M9-groups` 也用，並開成查詢給 `feed` 的朋友圈用；看效果後出現尺度條與一句結果，例「會記 1 次警告」「會被下架，帳號停用 7 天」；頁的 `id` 可以是帳號，也可以是相簿的照片：從相簿來的先選好那一張）、**發布後**（`numbers`，`from: 0`；按鈕「過兩個小時再看」排 `wait`）、**我**（名片、數字、連結、尺度條、狀態、本月收入、常來的人、貼文格子）。
- 本月收入：`occupation.month('live:' + 帳號 id)` 加 `economy.received`（`paid:<帳號 id>`，這個月）。有 `paid` 而且到門檻的多一個數字：「艦長 18」。
- 沒有帳號時「我」「＋」顯示開帳號的表單。

面板 `platform.store`（名稱「應用商店」，`online`，`group: 'dock'`，圖示 `store`）：`app` 一頁 `rows`：所有平台與正文提過的，一列一個：名稱、一句描述、按鈕「下載」「打開」或灰掉的「需要邀請碼」。`invite` 的在 `heard` 之前不列。

通知（貢獻點 `notices`）：警告、限流、停用、貼文爆了（發布滿兩小時才跳）都只在 24 小時內；新的陌生私訊由 `feed` 給。`app` 寫 `platform.app:<平台 id>`。
相簿的 `photoActions`：有帳號、能發文的平台各一顆「發到〈平台〉」（`go` 到那個 App 的 `post`，`id` 是照片）。`photosInUse`：貼文用到的（加上群裡的）。

### 6.1 住在訊息 App 裡的平台（`in: 'messages'`）

使用者：「改成微信全部加」。滬海的「訊息」App 就叫微信，所以微信的群和朋友圈不另開一個 App，長在訊息 App 裡。`phone` 不認得平台，`platform` 不認得對話，中間只有一個貢獻點。

```typescript
// phone 定義的貢獻點 messagePages(ctx, at: AppAt) → MessagePage | null
export interface MessagePage {
  rows?: { row: AppRow; at?: GameTime }[]                    // 首頁：併進對話列表
  nav?: { page: string; label: string; icon: string }[]      // 首頁的底列，接在「訊息」後面
  view?: AppView                                             // at.page 是我的頁：整頁由我畫
}
```

- `phone` 這邊（約 25 行）：
  - `at.page` 是 `chat`（而且打得開）→ 照舊自己畫。
  - 其他有寫 `page` 的 → 問貢獻點，第一個有 `view` 的就用；都沒有 → 首頁。
  - 首頁：貢獻的列和對話一起排：有未讀的 → 有時間的由新到舊 → 其他。時間相同時對話在前。
  - 底列：只要有人給 `nav` 就出現，第一個是「訊息」（首頁），圖示 `message`。首頁與底列上的那幾頁都放同一份底列。
  - 顏色照訊息 App 的。**沒有人貢獻時，畫面、面板、提示詞和現在一字不差。**
- `platform` 這邊：找 `in: 'messages'` 的那一個平台（沒有就回 null）。首頁給 `rows`（群，`M9-groups`）與 `nav`（有 `circle` 而且有人畫 `circle` 這一頁時給一項，名稱用 `circle.name`）；其他頁用**同一個組頁函式**（自己的頁加 `platformPages`），所以群的頁、朋友圈的頁都只寫一次。
- 這種平台：沒有桌面圖示、不在應用商店、不能開帳號、沒有發文與直播；`checkData`（`GameModule.checkData`）檢查：最多一個、不能同時寫 `get`、`post`、`live`、`paid`、`warn`、`ban`，`circle` 只能寫在它身上。
- **「這一輪提到平台」不算它**：平常一直會寫到用微信付錢、傳訊息；算進去的話，每一輪都會多送平台的說明（INV-99）。
- 從別的 App 開到這裡（相簿的「傳到〈群名〉」「發到朋友圈」）：`to: { app: 'phone.messages', page, id }`。`phone.messages` 是訊息面板的固定 id，沒有載入時按鈕會灰掉（`M9-core` 的 `AppTo`）。

## 7. 提示詞

開放給意圖解析與萃取的指令全部標 `unlisted: true`（不然平常也會列在「可用指令」），用法寫在 P2、P3 這兩個提示詞片段裡，做法照 `treatment.extraction`；「這一輪提到」用 `core.turn.mentions`。

- P0 狀態（正文、意圖解析、萃取）：有帳號時一個帳號一行（平台、名字、粉絲、狀態、目前的情形；有訂閱時「艦長 18 人，每月入帳」；有 `link` 時「簡介放了〈平台〉帳號的連結」）。只在這一輪提到平台名稱或別名、提到帳號名、這 24 小時內發過文，或現在有通知時送；其他時候一個字都不送。
- P1 正文：這一輪之前剛發的貼文，一句話：發了什麼、反應大小。
- P2 意圖解析：`open_account_said`、`post_said` 的用法，條件同 P0。
- P3 萃取：`record_account`、`know_platform`，條件同 P0。寫明讚、留言、粉絲變多不算處境變了，判定摘要已經寫的警告不用記。

## 8. 要測的

1. 公式：每一項單獨變化（含影片：平台有倍率、沒有倍率、放照片）；0、1,000、10 萬粉；同一天第二、三則；限流；同一個種子結果相同；重生成不變。
2. 長的過程：0、2、8、24、72 小時；跨好幾天一次跳；事件一段時間只有一個；粉絲總和等於 `goal.fans`。
3. 兩條線：警告一到三次、三十天後消掉、限流到期；沒看效果就發到封禁線只記警告；看過就停用；三十天內再停用是永久；沒有線的平台永遠沒事。
4. 引流：連到停用的帳號、互相連、連到自己；乘的是連過去那個帳號的 `growth`。
   漲粉曲線：上表六格；先升後降，最高點只有一個；0 粉、100 萬粉都是正數；三個參數改了會變；`add_fans`、萃取、玩家直接改都不乘。
5. 訂閱：人數在門檻前後；有發文、沒發文、要開播的平台只發文；停用中；抽成；一次跳三週只有有發文的那一週入帳；粉絲 0、100 萬；沒有送任何收支指令。
6. 工作室帳號：簽約、換約、解約、同一家再簽。
7. 萃取寫粉絲：引擎改過就不收；負數、小數、文字。
8. App 動作之後重生成、切換版本、倒回、存讀檔：貼文都在；倒回到發文之前時，數字照倒回後的時間算。
   萃取建的帳號（`record_account`）被玩家改過或刪掉之後再記一次（`reextractTurn`，ADR 0060）：只有一個、粉絲與名字是玩家改的；刪掉的不再出現。`account_edited`、`account_deleted` 要帶改之前的平台與名稱、改完的整條，先找 id、再找平台加名稱，並有 `summary`；貼文的改與刪同理。
9. 沒有帳號、沒提到平台時三種提示詞一字不差。
10. 應用商店：開局裝好的在桌面；下載後多一個圖示，存讀檔、切換版本、倒回都在；邀請碼：沒聽過不列、聽過灰掉、拿到可以下載；清單外的平台。
11. 沒載入 `photos`、`skills`、`occupation`、`contract`、`economy` 時照跑。
12. 訊息 App 裡的平台：沒有圖示、商店裡沒有、`open_account` 拒絕；`messagePages` 沒有人貢獻時訊息 App 和現在一字不差（列、底列、對話頁）；有貢獻時列照時間排、未讀在前；不認得的頁回首頁；頁名撞到 `chat` 時以對話為準。正文寫「用微信付了 ¥16」的十輪，提示詞沒有平台的說明。沒載入 `phone` 時照跑；兩個 `in` 是資料錯誤。
13. `post_said` 對到微信、Telegram：什麼都沒發生，不在被拒絕的清單裡。
