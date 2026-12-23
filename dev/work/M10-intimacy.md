# M10-intimacy

> 草稿，等使用者同意開工與 `M10-prompt` T3–T5。
> 用語：只寫規則，不寫範例段落；測試的文字也是（例：「我靠過去。」）。

- 交給：lic-feature
- 目標：`intimacy` 模組：每次問玩家怎麼寫；一段一段來時每輪由引擎結算主導、興奮、滿意；結束時一次記帳與小費。
- 設計書出處：17 章（以 ADR 0056 為準）；16 章 §1、§2；01 章 §3.6；`M10-overview.md` §4
- 層：題材模組
- 前置：`M10-prompt`、`M10-choice`
- 可以改的路徑：`engine/src/modules/common/intimacy/`（新）、`modules/common/index.ts`、`worlds/lustincity/index.ts`、`modules/common/economy/index.ts`（只加 §5 的兩處）、`engine/tests/M10-intimacy.test.ts`、`engine/tests/economy*.test.ts`
- 可以用的介面：`CommandHandler.choose`（`M10-choice`）、`GameModule.scenes`（`SceneModeDef` 的 `turn`、`prompt`、`length`；範例 `modules/common/phone`）、`ctx.scene.enter／exit／blocked`、kernel 的 `end_scene`、訂閱 `scene_ended`、`ctx.dispatch`、`ctx.entities.find('npc', …)`、`core.people.active`、`core.people.profile`、`ctx.query('skills.bonus', 'intimacy')`、`StatusGroup` 的 `meter`、`extractionHints`
- 不可以做的事：
  - 不動 kernel、pipeline、`core/validate.ts`。不 import 別的模組；沒有載入 `economy`、`body`、`skills` 時略過那一段。
  - **任何檢查都不讀三條數值**：能不能開始、能不能繼續、對方答不答應，都和數值無關。
  - 不擲骰、不建對方的偏好資料、不做分成、不用數值自動改好感與信任。
  - 提示詞裡不出現數字、「主導度」「興奮度」「滿意度」這類詞。
  - 提示詞只用正面寫法描述年齡（不用寫，N3 已經有），不得出現反面字眼。
  - 不 commit。
- 驗收測試：`engine/tests/pending/M10-intimacy.test.ts`（開工時由 lic-architect 寫好）

## 1. 指令

| 指令 | 來源 | 做什麼 |
|---|---|---|
| `start_intimate { with, price?, style?, initiative?, intensity?, fit?, mine? }` | `ui`、`intent` | 先問怎麼寫（§2），再照挑的進行 |
| `intimate_step { initiative, intensity, fit, mine }` | `intent`；`scenes: ['intimate']`；`unlisted`（用法寫在模式的片段） | 記下這一輪的等級，給 `turn` 用 |
| `intimate_stopped` | `extraction`；`scenes: ['intimate']` | 正文寫了對方停下、離開、不願意繼續 → 記 `stopped`，下一輪離開模式 |
| `intimate_done` | `extraction`；只在同一輪有 `due` 時有效 | 一次寫完、只帶過的那一輪：正文真的寫成了 → 記帳 |

`start_intimate` 的檢查，任何一項不過就整筆拒絕，理由寫給人看：

1. 每個人都是建檔的人物、沒被移除。沒建檔：「還不知道對方是誰」。
2. 每個人的年齡是數字而且 ≥18（直接讀實體，不相信參數）。
3. 每個人在主角身邊：上一筆紀要標 `present`，或他所在的地點就是這裡。
4. `ctx.scene.blocked('intimate')` 是 null。

等級的格式：`initiative` −2..2、`intensity` 0..3、`fit` 與 `mine` −1..1，取整數夾範圍；缺的用中性值 0、1、0、0。`price` 是 1 以上的整數，否則當沒寫。

## 2. 每次問

`choose`：第 1、2 項不過就回 null（留給檢查拒絕，不跳視窗）；否則：

- 標題「和{名字}，這一段怎麼寫？」
- 選項：`steps` 一段一段來（你說一步寫一步，隨時能停）／`once` 一次寫完（一篇寫到結束，結果一次記）／`fade` 只帶過（不寫過程，直接接到之後）
- `preset`：意圖解析從玩家的話看出的 `style`，沒有就不標
- `field`：`price`，「談好的價錢（沒有就留空）」，值是意圖解析從前文看到的
- 「先不要」：`主角沒有往下走，停在這裡`

## 3. 一段一段來：模式 `intimate`

- `enter: 'player'`、`length: { min: 400, max: 900 }`、不設 `commands`。
- 狀態：`now: { with, price?, lead, me: { heat, joy }, them: { heat, joy }, peaks, rounds, stopped?, step? }`。多人時 `them` 合成一份。
- 起始：`lead` 50（有 `price` 時 40）、`heat` 10、`joy` 40。進入的那一輪不結算。
- `turn`：`stopped` → `ctx.scene.exit('對方停下來了')`，不結算。否則照這一輪的 `step`（沒送就用中性值）算：

| 數值 | 算法（夾 0–100，結束才取整） |
|---|---|
| 主導 `lead`（主角那一份，對方是 100 減它） | `+ initiative × 8` |
| 興奮 `heat`（各一份） | `intensity` 是 0 → −5；否則 `+ intensity × 8 + 合意 × 4`（對方用 `fit`，主角用 `mine`） |
| 滿意 `joy`（各一份） | 往目標靠近三分之一。目標：合意 −1 → 20、0 → 55、1 → 85；對方的目標再加 `50 × 性愛加成`（`skills.bonus` 的 `intimacy`，0–0.3） |
| 到頂 | `heat` 到 100：回到 40、`joy` +10、次數加一，判定結果寫「{誰}到了頂點，慢慢緩下來；這一段還沒有結束」。不離開模式 |

  另外花 10 分鐘（`time_advanced`），精力 `− intensity × 2`。
- 片段只在模式中：
  - 正文 P2（「此刻」照 §4 填）。文字都用 `M10-prompt` 試寫後的定稿。
  - 意圖解析 P3，附對方的態度與筆記（`core.people.profile`），讓它判斷 `fit`。
  - 萃取：`這一段還沒有結束：關係、態度、經歷和錢，等結束那一輪一起記。現在只記時間、衣著、物品和身上看得到的狀態。`＋ E1（`M10-prompt`）。
- 有人被玩家移除時 kernel 已經會結束模式，不另外處理。

## 4. 數值換成文字

| | 低 | 中 | 高 |
|---|---|---|---|
| 主導 | ≤35 {名字}帶著節奏 | 你來我往 | ≥65 主角帶著節奏 |
| 對方的興奮 | <30 還很平靜 | 30–64 漸漸投入 | ≥65 很投入 |
| 對方的滿意 | <35 不太合意 | 35–64 還算合意 | ≥65 很滿足 |

給正文的只有主導與對方的兩句。主角自己的兩條只顯示在畫面、只影響結束時的壓力：主角覺得怎樣由玩家說。

## 5. 結束與記帳

共用一個 `settle(ctx, result, out)`：

- 錢（有 `price`、有 `economy`）：小費 = `price` × 檔次，四捨五入到 10 元。對方滿意 <50 → 0、50–64 → 10%、65–79 → 20%、≥80 → 30%（世界資料 `world.modules.intimacy.tips` 可以改）。送一次 `earn`，金額是價錢加小費，`what` 寫「和{名字}（含小費 ¥n）」。24 小時內已經收過同樣金額的一筆（`economy.earnedRecently`）＝先付過了，只送小費。
- 壓力（有 `body`）：主角滿意 ≥70 → −8；50–69 → −4；其餘不動。
- 判定結果寫一句：「{名字}{很滿足}；付了談好的 ¥2,000，另外給 ¥400（已經記帳）」。

| 怎麼結束 | 錢 |
|---|---|
| 玩家結束（`scene_ended` 的來源是 `ui` 或 `intent`），結算過至少一輪 | `settle` |
| 還沒結算過任何一輪就結束 | 引擎不記；正文寫了付錢就照 `earn` |
| 對方停下、別的模組打斷、人被移除 | 同上，沒有小費 |

結束那一輪（狀態 `last: { with, fromTurn, turn, how }`）判定結果加 P4；萃取多一段：
`剛結束的一段（下面是每一輪的紀要）。整段一起記一次：關係與態度有沒有變；第一次的經歷（同一類只記一次）；留下的身體狀態。判定結果寫「已經記帳」的錢、精力和壓力不要再記。` ＋從 `fromTurn` 起的紀要。

**一次寫完、只帶過**：不進模式。`start_intimate` 判定時用同一組公式，拿同一份等級連算四輪，得出結果，存成 `due: { turn, … }`，不記帳。正文多一段 P5／P6（附結果的文字與金額）；萃取多一段 E2。畫面不顯示數值條。萃取送 `intimate_done` → `settle`，再扣精力 `intensity × 2 × 4`；沒送就什麼都不記，下一輪 `due` 作廢。

**economy 加兩處**（約 25 行）：
1. 查詢 `earnedRecently(amount, minutes)`（`economy.received` 已被 `M9-income` 用掉）：這段時間內帳本有沒有一筆同金額的收入（撤銷掉的不算）。
2. 萃取送的 `earn`，金額等於這一輪系統記過的某一筆收入，或那幾筆的合計 → 略過，和 `spend` 現在的做法相同。上班的薪水一起受惠。

## 6. 畫面資料

狀態欄群組，**id 和模式相同（`intimate`）**，`order: 1`，不在模式中回 null。項目：主導（`meter`，`note` 寫 §4 的句子）、興奮・你、興奮・{名字}、滿意・你、滿意・{名字}（`meter`）、「第 n 輪・n 分鐘」、有 `price` 時「談好 ¥…」。結束按鈕是現成的。

## 6.1 技能加成

模組宣告貢獻點 `skillReads: () => ['intimacy']`（M9 的 `skills`）：有程式在讀，「性愛」這一項才列給 AI、才顯示。

## 7. 要測的

- 開始：玩家的話與按鈕可以；萃取、系統、導演送一律拒絕（INV-108）。沒問過玩家不會開始（INV-116）。
- 參與者 17 歲、年齡缺、沒建檔、被移除、不在場、兩個人其中一個不合格：都整筆拒絕，沒有進入模式，也沒有跳視窗（INV-107）。
- 算式：每一格的正負、夾值、到頂、強度 0、缺等級、亂填的等級；同樣的等級算兩次結果相同；拖長到 20 輪滿意不超過目標加到頂。
- 對方停下（`intimate_stopped`）：滿意 100 時下一輪一樣離開；沒有小費（INV-113）。玩家任何一輪都能 `end_scene`，不扣任何東西（INV-109）。
- 三種提示詞裡沒有數值；離開後片段一字不剩。
- 小費：四個檔次的邊界、沒有價錢、價錢亂寫、先付過、沒有結算過、被打斷；沒有 `economy`、`body`、`skills`。
- 同一筆錢只記一次（INV-115）：引擎記過，萃取再送 `earn`（價錢、小費、合計）都略過；萃取先送 `earn` 再送 `intimate_done` 也只有一筆；撤銷 `intimate_done` 連錢一起退回（ADR 0050）。
- `once`、`fade`：沒有進模式；沒送 `intimate_done` 什麼都沒記；下一輪再送無效；結果和一段一段來用同樣等級跑四輪相同。
- 重播、重生成、重新判定、倒回、存讀檔、舊存檔。
