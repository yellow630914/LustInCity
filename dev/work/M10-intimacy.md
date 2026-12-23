# M10-intimacy

> 草稿，等使用者決定（D4、D5）與 `M10-prompt` T3、T4。
> 用語：只寫規則，不寫範例段落；測試的文字也是（例：「我靠過去。」）。

- 交給：lic-feature
- 目標：`intimacy` 模組：場景模式 `intimate`。玩家一輪說一步，不說就不收尾；結束時一次記帳。
- 設計書出處：17 章（以 ADR 0056 為準）；16 章 §1、§2；01 章 §3.6；`M10-overview.md` §4
- 層：題材模組
- 前置：`M10-prompt`
- 可以改的路徑：`engine/src/modules/common/intimacy/`（新）、`modules/common/index.ts`、`worlds/lustincity/index.ts`、`engine/tests/M10-intimacy.test.ts`
- 可以用的介面：`GameModule.scenes`（`SceneModeDef`；範例 `modules/common/phone`）、`ctx.scene.enter／exit／blocked`、kernel 的 `end_scene`、`CommandHandler.confirm`、`ctx.entities.find('npc', …)`、`core.people.active`、`ctx.state.records`、`extractionHints` 與狀態區片段
- 不可以做的事：
  - 不動 kernel、pipeline、核心、`core/validate.ts`。不 import 別的模組。
  - 不加場景數值、檢定、意願公式、對方的偏好資料、小費公式。
  - 提示詞只用正面寫法描述年齡（不用寫，N3 已經有），不得出現反面字眼。
  - 不 commit。
- 驗收測試：`engine/tests/pending/M10-intimacy.test.ts`（開工時由 lic-architect 寫好）

## 1. 指令

| 指令 | 來源 | 做什麼 |
|---|---|---|
| `start_intimate { with, ask? }` | `ui`、`intent` | `with` 是一個人或清單。檢查過了 → `ctx.scene.enter('intimate', { participants })`。`ask` → 確認卡（「和某某繼續？」） |
| `set_intimate_style { style }` | `ui`，`instant` | `steps`（預設）／`once`／`fade` |

檢查，任何一項不過就整筆拒絕，理由寫給人看：

1. 每個人都是建檔的人物、沒被移除。沒建檔：「還不知道對方是誰」。
2. 每個人的年齡是數字而且 ≥18（直接讀實體，不相信參數）。
3. 每個人在主角身邊：上一筆紀要標 `present`，或他所在的地點就是這裡。
4. `ctx.scene.blocked('intimate')` 是 null。

`style` 不是 `steps` 時，`start_intimate` 不列給意圖解析，送來也拒絕。

## 2. 模式

- `enter: 'player'`、`length: { min: 400, max: 900 }`、不設 `commands`、沒有 `turn`。
- 片段只在模式中：正文 P2、意圖解析 P3（`M10-prompt` 定稿）；萃取：
  `這一段還沒有結束：關係、態度、經歷和錢，等結束那一輪一起記。現在只記時間、衣著、物品和身上看得到的狀態。`
- 結束那一輪（聽 `scene_ended`，模式是 `intimate`；狀態記 `last: { participants, fromTurn, turn }`）：判定結果加 P4；給萃取多一段：
  `剛結束的一段（下面是每一輪的紀要）。整段一起記一次：關係與態度有沒有變；第一次的經歷（同一類只記一次）；留下的身體狀態；事先說好的錢，正文寫付了才記，只記一次。` ＋從 `fromTurn` 起的紀要。
- 有人被玩家移除時 kernel 已經會結束模式，不另外處理。

## 3. 另外兩種寫法（不進模式）

`once`、`fade` 時，正文多一句常駐的片段：

- `once`：`親密的場面在一段正文裡寫完整，寫到結束。對方不願意時照實寫成沒有發生。`
- `fade`：`親密的場面不寫過程：寫到開始就轉場，接著寫之後。對方不願意時照實寫成沒有發生。`

`steps` 時沒有片段（預設的人什麼都不多）。

## 4. 要測的

- 開始：玩家的話與按鈕可以；萃取、系統（別的模組的後續指令）送一律拒絕（INV-108）。
- 參與者 17 歲、年齡缺、沒建檔、被移除、不在場、兩個人其中一個不合格：都整筆拒絕，沒有進入模式（INV-107）。
- `ask` 出卡片；確認後才進入；拒絕後什麼都沒發生。
- 進行中：三段片段都在、篇幅換成 400–900；離開後一字不剩。
- 玩家任何一輪都能 `end_scene`（INV-109）；結束那一輪萃取看得到整段紀要，下一輪就沒有。
- 別的模組用 `ctx.scene.exit` 中斷（測試模組即可）：一樣走結束那一輪。
- `once`、`fade`：意圖解析看不到指令；送來被拒絕。
- 重播、重生成、存讀檔、舊存檔（沒有這個模組的狀態＝`steps`）。
