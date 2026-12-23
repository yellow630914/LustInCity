# M9-photos

> 已決定（使用者 2026-12-23）。提示詞用 `M9-prompt.md` 的定稿（試寫已完成）。

- 交給：lic-feature
- 匯出：`photosModule`（`modules/common/photos/index.ts`）
- 目標：題材模組 `photos`：相簿、拍照片與影片、鏡頭分、上鏡。別的模組用查詢拿照片與鏡頭分。
- 設計書出處：10 章 §4.3（以 ADR 0052 為準）；`dev/work/M9-overview.md` §4
- 層：題材（`engine/src/modules/common/photos/`，新）
- 前置：`M9-core`
- 可以改的路徑：`engine/src/modules/common/photos/**`、`engine/tests/`
- 可以用的查詢（都要能沒有）：`wardrobe.appearance`、`body.statuses`、`inventory.items`、`inventory.accessible`、`skills.bonus`；主角部位文字 `core.people.parts`（M9-core A）；地點名稱 `core.space.find`
- 不可以做的事：不 import 其他模組；不改 `modules/common/index.ts`；程式不寫平台的名稱；不記任何永久的外貌數值；不判定「被認出來」；不 commit。
- 驗收測試：`engine/tests/pending/M9-photos.test.ts`

## 1. 資料

```typescript
// world.modules.photos
interface PhotosData {
  gear: { kind: 'camera' | 'light'; match: string[]; score: number }[]   // 物品名稱包含 match 任何一個字就算；一件物品取第一個符合的
  base: { camera: number; light: [day: number, evening: number, night: number] }  // 預設 50、[60, 50, 40]
  scenes: { id: string; name: string }[]     // 畫面類型：window、night、cafe、mirror、studio、rain、sunset、room、food、dance、street、other
  subjects: { id: string; label: string; self: boolean }[]   // 拍什麼：自拍、全身、風景、食物、其他
  clips: { seconds: number; minutes: number }[]              // 影片可以選的長度與要花的時間；預設 [15 秒, 10 分]、[60, 15]、[180, 30]；照片 5 分
}
// 存檔
interface Photo {
  id: string; at: GameTime; place: string        // 地點 id
  clip?: number                                  // 有值＝影片，長度幾秒；沒有＝照片
  subject: string; self: boolean                 // 主角有沒有入鏡
  text: string                                   // 一句畫面描述
  pic: string                                    // 畫面類型的 id
  who: string[]                                  // 有誰（人物 id；主角不列）
  score: number                                  // 鏡頭分 0–100
  level: 1 | 2 | 3 | 4 | 5                       // 尺度檔
  by?: string                                    // 別人拍的：誰拍的、在誰手上（文字）
  pending?: true                                 // 描述還沒寫好
  guess?: true                                   // 用的是退路的數字（拒寫、連不上）：詳情頁有「再看一次」，寫好就拿掉
}
interface PhotosState { photos: Photo[]; look: { key: string; camera: 1 | 2 | 3 | 4 | 5; why: string; guess?: true } | null }
```

影片和照片是**同一種資料**，只多一個長度：不產生影片檔，畫面是同一張插畫加播放標記與「0:15」。照片能用的地方影片都能用（發文、傳到群裡、出圖出的是一張靜止的畫面）。

照片加影片最多 200，超過時刪最舊、沒有被用到的（問貢獻點 `photosInUse`）。

## 2. 指令

| 指令 | 來源與種類 | 規則 |
|---|---|---|
| `take_photo { subject, note?, clip? }` | `ui`，`app` | 立刻進相簿，`pending`；`text` 先用 `note` 或「在〈地點〉拍的〈主題〉」；分數先用 `look`（`key` 和現在一樣才算數）或 3 算。`clip` 要是 `clips` 裡有的秒數，其他值拒絕。事件 `photo_taken { photo, minutes }` 寫這次花幾分鐘；萃取記的（下面）也用它，`minutes: 0`（時間由正文過） |
| `photo_written { id, items }` | `app`、`unlisted` | `photos.shot` 的存回：`text`、`pic`、`level`、`camera`、`why`；重算分數；主角入鏡而且不是退路時更新 `look`；拿掉 `pending` |
| `record_photo { text, by, who?, level?, self?, video? }` | `extraction` | 正文裡別人拍的，或正文寫她拍了一張、錄了一段。`video: true` 是影片，長度記 `clips` 第一種。分數：自己拍的照公式（上鏡 3），別人拍的固定 50。可撤銷 |
| `edit_photo { id, text? }`、`delete_photo { id }` | `ui`、`instant` | |

意圖解析不收拍照：玩家打字說要拍照時，由正文寫、萃取記。

## 3. 鏡頭分

`score = 器材×0.35 + 光線×0.2 + 上鏡×20×0.3 + (40 + skills.bonus('post')×200)×0.15 + 運氣`，夾在 0–100，四捨五入。

- 器材：`inventory.items` 裡拿得到的（`inventory.accessible`），名稱符合 `gear`（`camera`）的最高分；沒有就 `base.camera`。
- 光線：同上找 `light`；和時段的基本值取高的。6–17 點白天、17–21 點傍晚、其他晚上。
- 上鏡：沒有入鏡時用 3。
- 運氣：`(stableUnit(種子, 'photo:' + id) − 0.5) × 24`。
- 文字：不到 40「糊」、不到 60「普通」、不到 80「出片」、其他「神圖」。倍率 `0.7 + 分 ÷ 100 × 0.6`。

影片用同一個公式，不另外加分；影片的好處在平台那邊（`PlatformDef.video`）。

查詢（給別的模組）：`photos.get(id)`、`photos.list()`、`photos.pic(id)`（畫面用：`{ scene, text, badge, photo, clip? }`，`clip` 是「0:15」；沒有這張回 undefined）、`photos.factor(id)`（倍率，沒有照片時 0.85）、`photos.word(id)`、`photos.camera({ skill: 'stream', light? })`（現在開播的鏡頭分：器材固定用 `base.camera`，直播的設備由 `livestream` 另外乘；沒有運氣；`light` 有給就用它；`{ score, camera, light: string }`）、`photos.lookKey()`、`photos.scenes()`（資料裡的畫面類型 `{ id, name }[]`，`feed` 要它放進單子）。

## 4. 便宜的呼叫

| id | 什麼時候 | 輸出（一行一個 JSON，只有一行） |
|---|---|---|
| `photos.shot` | 拍照、錄影之後 | `{"text":"逆光的窗邊，她側坐著把頭髮撥到耳後","pic":"window","level":1,"camera":4,"why":"眼妝完整，肩線俐落"}` |
| `photos.look` | 打開開播頁、外觀變了 | `{"camera":4,"level":2,"why":"…"}`；存回指令 `look_written`（`app`、`unlisted`） |

- `lookKey`：部位文字、穿著的物品 id 與狀態、妝髮、狀態標籤名稱接起來的雜湊。一樣、而且不是退路（`guess`）時 `photos.look.build` 回 null。`photos.shot.build` 只在 `pending` 或 `guess` 時給材料，其他回 null。
- 兩個都是 `kind: 'judge'`（前言 CJ、只要一行：第一行不是 JSON 就整個走退路）。
- `parse`：`level`、`camera` 夾在 1–5 的整數，不是數字就整行不要；`pic` 不在清單就 `other`；`text` 最多 60 字。
- 素材一律照送，不看尺度；失敗或拒寫不改寫素材再送，照原樣顯示 `reason`（服務回傳的錯誤、或模型說的那段話）。判斷類沒有數字就算不下去，所以有退路（其他便宜的呼叫沒有）；退路的那一筆帶 `guess: true`，照片的詳情頁有「再看一次」（同一個呼叫，存回蓋掉退路）。退路：`text` 不動、`camera` 3、`level` 取 `wardrobe.appearance` 的 exposure：40 以下 1、70 以下 2、**其他 4**。照現在的衣物，超過 70 只會是上下都沒穿外衣（約 80）；給 3 的話，模型拒寫時會漏過小紅書的封禁線。沒有 `wardrobe` 時 1。
- 提示詞用定稿 C1、C2；影片用 C1 的影片版（只換開頭兩句，`M9-prompt.md`）。材料：第一行「主角：〈名字〉，〈年齡〉歲。」（年齡一律附上：少了它，模型看不出是成年人）、部位文字（只送有寫的）、穿著一句話、狀態標籤、地點、時間、主題與玩家寫的備註。

## 5. 畫面與提示詞

- 面板 `photos.album`（分頁 `phone`：和 `phone` 模組宣告同一個 `tabs`〔`id: 'phone'`、`layout: 'device'`〕，不然沒載入 `phone` 時建不起來；`online`，`group: 'dock'`，圖示 `image`，名稱「相簿」）。三頁：第一頁 `cards` 的 `grid`（新的在前；底部按鈕「拍一張」）；`photo`（`id`）；`take`（表單）。`photo` 頁是 `post` 區塊（`comments: []`），`pending` 或 `guess` 時給 `more`（`photos.shot`、這張的 `id`）——打開就會寫，就是上面說的「再看一次」；按鈕放在 `card.buttons`。點開一張看描述、時間地點、有誰、是誰拍的；按鈕「拍一張」（表單：照片或影片幾秒、拍什麼、備註；影片寫出要花幾分鐘）、「發到〈平台〉」「傳到〈群名〉」「發到〈朋友圈〉」（貢獻點 `photoActions`，由 `platform`、`feed` 給，打開發文頁、群的那一頁、朋友圈的發表頁；`AppButton[]`，`go`，`to.app` 可以是別的 App）、「出圖」（介面用照片 id 接現有的生圖）、「改」「刪」（`run: 'edit'`，打開「編輯」才看得到）。
- 影片的格子右下角是「0:15」加播放標記，點開多一句「影片・15 秒」。
- 給發文頁的選項由 `platform` 用 `photos.list` 組。
- 給正文的：平常不送。只有最近 24 小時內別人拍的、或這一輪提到「照片」時（`core.turn.mentions`），送最近三張各一句。萃取的說明 E1 是一個提示詞片段（`tasks: ['extraction']`、`placement: 'state'`，做法照 `treatment.extraction`），只在同樣的條件、或 `core.turn.mentions(['拍', '錄'])` 時送；`record_photo` 標 `unlisted`，不然平常也會列在「可用指令」。

## 6. 要測的

- 四檔的邊界（39、40、59、60、79、80）；沒有任何物品、有二手相機、有補光燈但放在別的地方拿不到。
- 上鏡 1 與 5 的差距是 24 分；沒有入鏡時和外貌無關。
- 部位文字改了、換了衣服、多了狀態標籤，`lookKey` 就變；時間過了不變。
- 呼叫失敗、輸出壞掉、中止：照片還在，用退路。先寫一段拒絕的說明再附一行 JSON：不採用那一行。退路的邊界（40、41、70、71）。
- 重生成、切換版本、倒回、存讀檔後照片都在，分數一樣。
- 萃取記下的照片被玩家改過描述、刪掉之後，再記一次又記到同一張（`reextractTurn`，ADR 0060）：只有一張、是玩家改的；刪掉的不再出現；沒有再記到時，改過的那張還在。`photo_edited`、`photo_deleted` 要帶原本的描述與整條，先找 id、再找描述，並有 `summary`。
- 滿 200 張時刪哪一張；被貼文、群裡傳過的用到的不刪。
- 影片：每一種長度、不在清單的長度、花的分鐘；分數和同一個種子的照片一樣；`photos.pic` 的 `clip`；一小時以上不會出現。
- 退路之後「再看一次」成功：描述、尺度、分數換成新的，`guess` 拿掉；送出去的素材在尺度 1 與 5 時一樣完整。
- 沒有照片、沒提到時，三種提示詞和沒載入時一字不差。
