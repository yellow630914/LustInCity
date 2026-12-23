# M9-platform

> 草稿，等使用者決定。提示詞以試寫後的定稿為準。

- 交給：lic-feature
- 目標：題材模組 `platform`：平台資料、主角的帳號、發文與反應、兩條線、引流、訂閱、工作室的帳號；每個平台一個 App，加上應用商店。
- 設計書出處：10 章 §2–§4（以 ADR 0052 為準）；`dev/work/M9-overview.md` §2.6、§5、§9、§10
- 層：題材（`engine/src/modules/common/platform/`，新）
- 前置：`M9-core`、`M9-photos` 的查詢（介面先定，可以並行）
- 可以改的路徑：`engine/src/modules/common/platform/**`、`engine/tests/`
- 可以用的介面：查詢 `photos.*`、`skills.bonus`、`occupation.month`、`housing.homes`、`core.turn.said`；訂閱 `contract_signed`、`contract_ended`、`shift_worked`；後續指令 `earn`（只給訂閱用）
- 不可以做的事：不 import 其他模組；程式不寫平台的名稱；不為直播送任何收支（INV-95）；過線不擲骰；不改 `modules/common/index.ts`；不 commit。
- 驗收測試：`engine/tests/pending/M9-platform.test.ts`

## 1. 世界資料

```typescript
// world.modules.platform
interface PlatformData {
  platforms: PlatformDef[]
  levels: { name: string; hint: string }[]             // 五檔的名稱與說明
  starts: number                                       // 觸及的底：500
  perFan: number                                       // 0.35
  rules: { warnKeepDays: number; limitDays: number; stopDays: number; relapseDays: number }  // 30、7、7、30
  studio?: { platform: string; fans: [number, number] }
}
interface PlatformDef {
  id: string; name: string; aliases?: string[]; accent?: string
  icon?: string; glyph?: string                        // 桌面圖示：圖示名或一兩個字
  get?: 'store' | 'invite'                             // 省略＝開局就裝好；store 要下載；invite 要邀請碼
  description: string                                  // 氣氛、觀眾、文化，一兩句
  voice?: string                                       // 貼文的文風，300 字以內（給便宜的 AI）
  layout: 'masonry' | 'reel' | 'list'
  post?: true; live?: true; chat?: true
  warn?: 2 | 3 | 4 | 5; ban?: 3 | 4 | 5                // 省略＝沒有那條線
  reach: number; tip: number; grow: number; cut: number
  hot: [number, number][]                              // 熱門時段 [從幾點, 到幾點)；跨夜寫 [21, 26]
  paid?: { perFan: number; every: 7 }                  // 訂閱：每週每個粉絲多少
}
// world.start.modules.platform：{ accounts?: Partial<Account>[]; installed?: string[] }
// 存檔：installed: string[]（多裝的）、heard: string[]（正文提過的）、invited: string[]
```

清單外的平台：`custom: { id, name, description? }[]` 存在存檔，其他欄位用預設（`post`、`live`、`chat` 都有，沒有線，係數 1，抽成 0.5，`list`，`get: 'store'`）。

## 2. 帳號

```typescript
interface Account {
  id: string; platform: string; name: string; bio?: string
  link?: string                          // 自己另一個帳號的 id（引流）
  fans: number; likes: number            // 累計獲讚
  warns: { at: GameTime; why: string }[] // 三十天內的
  limitedUntil?: GameTime
  stopped?: { until: GameTime | null; why: string }   // null＝永久
  lastStop?: GameTime
  level?: number                         // 最近內容的尺度檔，給尺度條的白點
  regulars: { name: string; last: GameTime; times: number; npc?: string }[]   // livestream 寫入，最多 8
  contract?: string; org?: string
  now?: string                           // 目前的情形，一句話（萃取記）
  at: GameTime
}
```

查詢 `platform.standing(id)` → `{ state: '正常' | '限流中' | '停用中' | '已封', warns: number, until?, text }`，畫面與提示詞都用它。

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

`views = (starts + 粉絲×perFan) × reach × 時段 × 契合 × 鏡頭 × 尺度 × 運氣 × (1 + skills.bonus('post')) × 限流 ÷ 今天第幾則`

- 時段：`hot` 內 1.2；1–6 點 0.7；其他 1。契合 `[0.7, 1, 1.25]`。尺度 `[1, 1.1, 1.2, 1.3, 1.4]`。限流 0.5。鏡頭 `photos.factor(photo)`，沒有照片 0.85。
- 運氣：`u = stableUnit(種子, 'post:' + id)`；`u < 0.5` → 0.5–0.9；`< 0.88` → 0.9–1.6；`< 0.985` → 2–4；其他 8–20（`burst`）。區間內的位置用 `stableUnit(種子, 'post2:' + id)`。
- 讚 = views × (4–9%)；留言 = 讚 × 6%；收藏 = 讚 × 10%；粉絲 = views × 1% × `grow`。全部整數。
- 長：`now = goal × (1 − e^(−小時 ÷ 12))`，發布當下先給 `goal` 的 8%；72 小時後等於 `goal`。時間推進時（tick，每段時間一次，所有貼文與帳號合成一個事件 `numbers_grew`）更新，粉絲的差額加進帳號。沒有還在長的貼文、訂閱也沒到期時不發事件。
- 有 `link` 時，新粉絲的一成（四捨五入）也加到連過去的帳號（主角自己的、沒有停用的）。

### 線（`crossed(ctx, account, level, { when: 'post' | 'live', previewed })`）

寫成一個純函式回傳 `{ warn?: true; stop?: true; text }`，發文與 `livestream` 共用：

- `level >= warn` → 警告一次；三十天內滿三次 → `limitedUntil = 現在 + 7 天`，警告清空。
- 發文 `level >= ban`：`previewed` 才停用（`removed`，`stopped.until = 現在 + 7 天`），否則當作警告。
- 直播的封禁線由 `livestream` 數「這一場第幾次」，第二次才呼叫停用。
- 停用時 `lastStop` 在三十天內 → `until: null`。
- 訊息只寫結果，不寫怎麼避開。

## 4. 指令

| 指令 | 來源與種類 | 規則 |
|---|---|---|
| `open_account { platform, name, bio? }` | `ui`，`app`；`intent` 另有 `open_account_said`（同一個函式） | 同平台同名就當作那一個 |
| `publish_post { account, text, tags?, photo?, level?, fit?, previewed? }` | `ui`，`app` | 停用中拒絕並寫理由。沒有看效果：`level` 用照片的（沒有照片 1），`fit` 1。文字與照片至少一樣 |
| `post_said { account?, platform?, text, level }` | `intent`，`judged` | 玩家打字說要發文：同一個函式，時間前進 10 分鐘，寫事實 |
| `set_link`、`edit_account`、`delete_account`、`edit_post`、`delete_post` | `ui`、`instant` | 粉絲、狀態都可以改 |
| `comment_own { post, text, to? }` | `ui`，`app` | 主角在自己貼文下留言或回覆 |
| `comments_written { post, items }`、`preview_written` | `app`、`unlisted` | 存回 |
| `record_account { id?, platform?, name?, now?, fans?, stopped? }` | `extraction` | `fans` 只在這一輪引擎沒有改過那個帳號時收。可撤銷 |
| `add_fans`、`note_regulars`、`add_warn`、`stop_account` | `system` | 給 `livestream` 用 |
| `know_platform { name, description?, invited? }` | `extraction` | 清單外的平台、要邀請碼的平台出現在應用商店；`invited`：正文裡拿到邀請碼、安裝連結或有人帶她加入 |
| `install_app { platform }` | `ui`，`app` | 立刻裝好。`invite` 的沒有邀請碼時拒絕「需要邀請碼」 |

- 訂閱：`paid` 的平台，帳號建立後每七天一次，那七天內有發文 → `earn { amount: 粉絲 × perFan × (1 − cut) }`，用後續指令；金額不到 1 不送。
- 工作室帳號：訂閱 `contract_signed`（有 `account_ownership` 條款）→ 同一個組織有舊的就接回，沒有就開一個（粉絲用 `stableUnit` 定）；`contract_ended`（`reason` 不是 `replaced`）→ `stopped { until: null, why: '合約結束，帳號歸〈對方〉' }`。

## 5. 便宜的呼叫

| id | 時機 | 輸出 |
|---|---|---|
| `platform.preview` | 發文頁按「看看效果」 | 一行 `{"level":1,"fit":2,"tags":["…"],"draft":"…"}`；`draft` 只在文案是空的時候要 |
| `platform.comments` | 打開自己的貼文，讚數是 `wrote` 的三倍以上或還沒寫過 | 一行一則 `{"who":"…","text":"…"}`，則數 `clamp(round(√now.likes), 1, 12)`；讚不到 5 就不呼叫 |

暱稱避開主角與認識的人；`text` 最多 60 字。提示詞用定稿 C3、C4。

## 6. 每個平台一個 App，加應用商店

面板 `platform.app`（分頁 `phone`，`online`，`group: '平台'`）：

- `apps`：裝好的平台各一個圖示（`key` 是平台 id），角標是那個平台沒看過的事：陌生私訊、貼文第一次破百讚、警告或停用。順序照世界資料。
- `app(ctx, at)`：`at.key` 是平台。`nav`：首頁、私訊、＋、開播、我（平台沒有的功能不列）。頁面由這個模組與貢獻點 `platformPages`（參數 `{ platform, page, id }`，值 `{ tabs?, blocks, back?, bar?, title?, badge? }`）組成；`feed` 貢獻首頁與私訊，`livestream` 貢獻開播與直播中。沒有人貢獻的頁不列。
- 自己做的頁：**發文**（兩步：選照片、寫文案；看效果後出現尺度條與一句結果，例「會記 1 次警告」「會被下架，帳號停用 7 天」）、**發布後**（`numbers`，`from: 0`；按鈕「過兩個小時再看」排 `wait`）、**我**（名片、數字、連結、尺度條、狀態、本月收入、常來的人、貼文格子）。
- 本月收入：`occupation.month('live:' + 帳號 id)` 加這個月的訂閱。
- 沒有帳號時「我」「＋」顯示開帳號的表單。

面板 `platform.store`（名稱「應用商店」，`online`，`group: 'dock'`，圖示 `store`）：`app` 一頁 `rows`：所有平台與正文提過的，一列一個：名稱、一句描述、按鈕「下載」「打開」或灰掉的「需要邀請碼」。`invite` 的在 `heard` 之前不列。

通知（貢獻點 `notices`）：警告、限流、停用、貼文爆了（24 小時內）、新的陌生私訊（由 `feed` 給）。

## 7. 提示詞

- P0 狀態（正文、意圖解析、萃取）：有帳號時一個帳號一行（平台、名字、粉絲、狀態、目前的情形；有 `link` 時「簡介放了〈平台〉帳號的連結」）。只在這一輪提到平台名稱或別名、提到帳號名、這 24 小時內發過文，或有還沒看過的狀態變化時送；其他時候一個字都不送。
- P1 正文：這一輪之前剛發的貼文，一句話：發了什麼、反應大小。
- P2 意圖解析：`open_account_said`、`post_said` 的用法，條件同 P0。
- P3 萃取：`record_account`、`know_platform`，條件同 P0。

## 8. 要測的

1. 公式：每一項單獨變化；0、1,000、10 萬粉；同一天第二、三則；限流；同一個種子結果相同；重生成不變。
2. 長的過程：0、2、8、24、72 小時；跨好幾天一次跳；事件一段時間只有一個；粉絲總和等於 `goal.fans`。
3. 兩條線：警告一到三次、三十天後消掉、限流到期；沒看效果就發到封禁線只記警告；看過就停用；三十天內再停用是永久；沒有線的平台永遠沒事。
4. 引流：連到停用的帳號、互相連、連到自己。
5. 訂閱：有發文、沒發文、剛滿七天、一次跳三週。
6. 工作室帳號：簽約、換約、解約、同一家再簽。
7. 萃取寫粉絲：引擎改過就不收；負數、小數、文字。
8. App 動作之後重生成、切換版本、倒回、存讀檔：貼文都在；倒回到發文之前時，數字照倒回後的時間算。
9. 沒有帳號、沒提到平台時三種提示詞一字不差。
10. 應用商店：開局裝好的在桌面；下載後多一個圖示，存讀檔、切換版本、倒回都在；邀請碼：沒聽過不列、聽過灰掉、拿到可以下載；清單外的平台。
11. 沒載入 `photos`、`skills`、`occupation`、`contract`、`economy` 時照跑。
