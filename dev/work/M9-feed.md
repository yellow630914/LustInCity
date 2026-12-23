# M9-feed

> 已決定（使用者 2026-12-23）。提示詞用 `M9-prompt.md` 的定稿（試寫過了，結果在 `dev/reviews/whitebox-2026-12-23-M9-social-prompt.md`）。

- 交給：lic-feature
- 目標：題材模組 `feed`：別人的帳號、動態（種子與路人）、追蹤、按讚、留言、陌生私訊、滑手機的時間；朋友圈（§6，自己一個檔案 `circle.ts`）。
- 設計書出處：10 章 §6（以 ADR 0052 為準）；11 章 §3；`dev/work/M9-overview.md` §3
- 層：題材（`engine/src/modules/common/feed/`，新）
- 前置：`M9-core`、`M9-platform`
- 可以改的路徑：`engine/src/modules/common/feed/**`、`engine/tests/`；`engine/src/modules/common/phone/commands.ts` 只能讓 `send_message`、`add_contact` 收 `system`
- 可以用的介面：查詢 `platform.*`、`phone.isContact`、`core.people`、`relations.get`、`core.turn.said`；貢獻 `platformPages`、`notices`；收集 `feedNews`；後續指令 `create_npc`、`add_contact`、`send_message`、`modify_stress`、`spend`
- 不可以做的事：不 import 其他模組；程式不寫平台的名稱；讀到的東西不自動改壓力、錢、事實；沒互動過的路人貼文不進存檔；不提示誰是騙子；不因為 AI 可能拒寫就少給素材、多加限制（使用者 2026-12-23）；不改 `modules/common/index.ts`；不 commit。
- 驗收測試：`engine/tests/pending/M9-feed.test.ts`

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
  id: string; platform: string; tab: 'follow' | 'city' | 'circle'; who: string    // Other 的 id，或 '' 匿名；circle 是人物的 id
  at: GameTime; fact: string
  clue?: true                            // 產生時由資料決定；「記下來」記的就是 fact
  text?: string; tags?: string[]; pic?: string; picText?: string; mood?: -1 | 0 | 1; want?: string   // 打開時寫的
  liked?: true; mine?: { text: string; at: GameTime }[]; comments?: { who: string; text: string; me?: true }[]
  paid?: number; unlocked?: true
}
interface Dm { id: string; platform: string; account: string; kind: string; at: GameTime; who?: string; text?: string; answered?: string }
interface FeedState { others: Other[]; seeds: Seed[]; dms: Dm[]; used: { minutes: number; mood: number; notes: string[] } }
```

## 2. 種子

- 時間推進時（tick，每小時桶一次）：每個帳號以 `perDay ÷ 24` 的機率產生一則，話題從 `topics` 挑、避開最近三則；同城話題每個平台每天約兩則。擲骰用 `ctx.rng`。一次跳很多天時每個帳號最多補 3 則。
- 貢獻點 `feedNews`（參數 `{ since }`；值 `{ id, text, clue?, platforms?, who? }[]`）：別的模組給的新聞，每個 id 只收一次。第一版的貢獻者：`organization`（已經有的事件一句話；查緝在 `M9-heat`）、這個模組自己（主角的貼文 `burst` 時一則匿名的議論）。
- 正文裡某人發了動態：萃取 `record_post { who, platform?, text }`，`who` 是人物時沒有帳號就建一個（寫明是朋友圈、或沒寫平台而那個人沒有帳號時，記成朋友圈，§6）。**`who` 是主角（id、名字、「主角」、她的帳號名）時不記**：發文由遊戲或 `record_account` 處理；只有朋友圈例外（§6）。
- 建檔的新人物和某個帳號同名（例：看直播時萃取把主播建成人物）→ 那個帳號的 `npc` 接上他，不多一個帳號。
- 每個平台每個分頁留 20 則、14 天；有互動過的多留到 40 則。

## 3. 分頁與呼叫

| 分頁 | 卡片 | 要不要寫 |
|---|---|---|
| 關注 | 追蹤的 `others`、是聯絡人的人物的種子，新的在前 | 這一頁裡沒有 `text` 的種子一次寫完（最多 8） |
| 推薦 | 路人；八則裡最多兩則是還沒追蹤的固定帳號的種子 | 每頁一次 |
| 同城動態 | `tab: 'city'` 的種子 | 同關注 |
| 直播中 | 貢獻點 `feedLive`（`livestream` 給） | 不用 |

- `feed.page { platform, tab, after? }`：`build` 出單子，每則一行「編號｜誰發的｜題材或發生的事｜口氣｜長短｜收尾｜圖」，欄位的寫法照 `M9-prompt.md` 的 F1。由 `stableUnit(種子, 平台 + 頁的序號)` 從 `recipes` 抽，避開最近三頁用過的。附平台的 `voice`、最近 15 則的開頭 12 字。人物的種子另附那個人的一行簡介與最多三條最近的筆記。
  - **長短寫在每一列**：只在說明裡講「一半要短」沒有用（試寫 A2）。`short` 的口氣一律配最短的。沒有 `lengths` 的平台（抖音，本來就短）整欄拿掉，說明裡的「長短」兩處也拿掉。
  - **收尾寫在每一列**：每頁最多一列「問一句」，有 `ask` 的口氣就給它；其他都是「直接停」。`ask` 的口氣同一頁最多一則。
  - 路人那一列不寫圖，由 AI 照內容選；種子的圖有資料才寫。
- 輸出一行一則 `{"n":1,"who":"…","text":"…","tags":["…"],"pic":"cafe","picText":"…","mood":0,"want":"…"}`。`parse`：
  - `n` 對得上才收；`text` 超過 160 字時切在最後一個句號（沒有就切在 160 字）；標籤去掉開頭的 `#`；`mood` 夾在 −1、0、1；`pic` 不在清單就 `other`。
  - **所有種子的 `who` 由引擎寫**（匿名的寫「匿名」），不看 AI 寫了什麼；路人的 `who` 等於主角、她的帳號名、認識的人的名字時，換成「用戶」加四位數字。
  - `want` 是空字串、`null`、「無」「沒有」時當作沒有。AI 寫的 `clue` 不看：試寫時九句裡有三句是憑空的。
- **一頁不一定有 8 則**（試寫時有一頁只有 7 則）：回來幾則就是幾則，不補呼叫；沒寫到的種子留著下一頁再寫，路人的就算了。下一頁的 `after` 用最後一則收到的，不用算的。
- 存回 `seeds_written`：只存種子的；路人的只回給介面。第一次打開一個平台：先給 `starters`，同時要第一頁。
- 介面拿著路人卡片時的 id 是 `s:<平台>:<頁>:<n>`。對它按讚、追蹤、留言、解鎖、私訊時，介面把整張卡片放進參數 `card`，指令先把它存成 `Other` 與 `Seed`。
- 失敗或拒寫（`source: 'none'`）：什麼都不存，畫面「沒有載入，再試一次」；留言與回覆是「這次沒有人回，再試一次」。再試就是同一批素材再送一次，不改寫素材。
- `feed.comments { id }`：第一次點開寫 4–8 則留言；`feed.reply { id }`：主角留言之後寫 1–2 則回覆（作者或別的網友）。作者是人物時附關係的一句態度。
- 留言、回覆的 `parse` 丟掉 `who` 等於主角、她的帳號名、認識的人的（回覆時作者本人除外）。
- 給這幾個呼叫的主角一律寫**帳號名**，不給本名，作者是認識的人時也一樣：試寫時朋友在公開留言直接叫了她的本名。在那個平台沒有帳號時寫「（還沒有帳號的人）」。

## 4. App 動作

| 指令 | 規則 |
|---|---|
| `like_post`、`follow_account`（再按取消） | 立刻 |
| `comment_post { id, card?, text }` | 沒有帳號時拒絕「要先開一個帳號」，介面打開開帳號的表單。記進 `used.notes` |
| `unlock_post { id, card? }` | `paid` 的平台：價錢由引擎定（¥18–88，`stableUnit`），`spend`；錢不夠就拒絕 |
| `page_seen { platform, tab, minutes, mood, ids }` | 介面每顯示一頁送一次：分鐘 5，`mood` 是那頁的加總（夾 ±3）；看到人物的種子記一句「看到〈誰〉發了：…」 |
| `write_dm`（存回） | 陌生私訊的內容 |

- 發文（10）、拍照（5，影片 10–30）、傳到群裡（5）的分鐘：訂閱 `platform` 與 `photos` 的事件，照事件寫的 `minutes` 加進 `used`。
- 收起手機（`leave`）：`used.minutes` 大於 0 時回傳「滑手機 N 分鐘」與指令 `use_phone`；`use_phone`（`ui`）推進時間、`modify_stress { delta: clamp(−mood × 1, −5, 5) }`、把 `notes` 寫進判定摘要（最多三句）、清空 `used`。玩家把小標籤拿掉時，下一輪開始就清空，不補算。
- 「記下來」只在 `clue` 的種子上出現，用現有的 `edit_fact`，內容是種子的 `fact`；「想買」是 `say`，內容「想買〈want〉」。

## 5. 私訊

- 私訊頁（每個平台自己的）：陌生私訊，加上從這個平台認識的人（`Dm.answered`）；後者點了開到「訊息」App 的那個對話（`phone.messages`，`page: 'chat'`）。
- 陌生私訊：時間推進時每個帳號每天的期望數 `min(3, 0.15 × log10(粉絲 + 1)²)`，種類照 `dms` 的比重；同時最多 8 封，沒看的三天後消失。打開時呼叫 `feed.dm` 寫名字與第一句，存回。材料附主角在那個平台最近兩三則貼文的第一句與圖（沒有就寫「還沒發過東西」），不然模型會編她發過的東西。
- 回覆 `answer_dm { id, text }`（`ui`，在對話裡按傳送立刻跑一輪，`run: 'turn'`；`input: 'text'`）：建人物（成年，年齡由現有規則）→ 加聯絡人 → `send_message`，之後就是現有的手機訊息場景。人物的一句描述用種類的 `hint`。
- 新的陌生私訊給一則通知（不寫內容，只寫平台與種類「有人私訊你」）。

## 6. 朋友圈（`circle.ts`）

使用者：「改成微信全部加」。住在訊息 App 裡的平台有 `circle` 時才有（`M9-platform` §6.1）；名稱用 `circle.name`，程式不寫「朋友圈」「微信」。**只有認識的人，沒有粉絲、收入、尺度線、陌生人。** 不做分組可見、訪客紀錄、三天可見。

- **認識的人** `circleOf(ctx)`：`phone.contacts` 加上在場過的人物（`lastSeenTurn` 有值），去掉移除的與主角。沒載入 `phone` 就只看後者。
- **他們發**：和其他種子同一個 tick：每人每天 `perDay`（0.2）的機率，同一天最多 `max`（4）則；一次跳很多天時每人最多補 1 則。題目從 `topics` 抽，避開那個人最近三則。只存 `{ tab: 'circle', who: 人物 id, fact: 題目 }`，留 30 則、14 天。
- **打開才寫**（`feed.circle`，`kind: 'voice'`，提示詞 F5）：這一頁沒有 `text` 的一次寫完，最多 8 則，存回 `seeds_written`。每列給：他是什麼樣的人（人物描述一句）、和主角的關係（`relations` 的態度一句）、最近的事（筆記最多三條，全部照送）、題目。不編大事、不說出他不會公開講的事，由提示詞要求。沒有資料的欄位寫「不清楚」。
- **畫面**（頁 `circle`，標題 `circle.name`，右上角「發一則」）：`cards`，`layout: 'list'`，主角與認識的人的混在一起，新的在前。別人的：頭像、名字、文字、圖、時間、「讚」、「留言」；不顯示讚數，底下只有主角的留言與他的回覆。
- 按讚、留言沿用 `like_post`、`comment_post`、`feed.reply`、`page_seen`（一頁 5 分鐘）。差別：不用帳號；主角用本名；只有作者會回（`feed.reply` 只要一則，`who` 由引擎填）。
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
  - 時間到了的留言，打開時才寫（`feed.circleTalk`，提示詞 F6），名字由引擎填，存回。失敗就先不出現，「再試一次」。
  - 花 10 分鐘，加進 `used`。
- **正文裡主角發了**：`record_post` 的 `who` 是主角、`platform` 剛好是 `circle.name` 時，記成 `Moment`（同一個函式），這一輪主角新拍進相簿的最後一張就接上。只寫平台名稱（「微信」）的不收：多半是傳到群裡或傳訊息。
- **給正文與萃取**（片段 `feed.circle`）：上一輪之後發的，或三天內發的而這一輪有認識的人在場、正在傳訊息時，最多兩則各一句：「主角在朋友圈發過，認識的人看得到（提不提由他）：昨天 21:10「…」（圖：晚霞）」。其他時候不送。萃取看到同一句就不會再記一次。

## 7. 提示詞

- 平常什麼都不送。`use_phone` 那一輪由判定摘要帶。萃取的 `record_post` 說明（E2）只在這一輪提到平台名稱、「發文」「動態」或 `circle.name` 時送；世界資料沒有 `circle` 時，說明裡朋友圈那一句整句拿掉。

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
    - 打開寫一次、之後不變；送出去的素材有三條筆記；沒有資料的人不會讓呼叫壞掉。
    - 主角發：同一個種子同一批人按讚；好感 −100、0、100 的機率；時間沒到看不到，到了才寫留言；沒有朋友時照樣發得出去；失敗後再試。
    - 萃取：主角加朋友圈會記、接上照片；主角加「微信」不記、主角加抖音不記；室友加朋友圈記成種子；撤銷。
    - 提示詞：發完的下一輪有一句；隔天認識的人在場時有、不在場時沒有；第四天沒有；沒發過的一局一字不差。
    - 世界資料沒有 `circle`：沒有這一頁、沒有種子、萃取說明沒有那一句。
    - 重生成、切換版本、倒回、存讀檔：App 裡發的在每個分支都有，正文寫的跟著那個分支。
