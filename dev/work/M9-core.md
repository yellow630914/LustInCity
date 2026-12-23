# M9-core

> 已決定（使用者 2026-12-23）。A、B 段的提示詞用 `M9-prompt.md` 的定稿（兩段試寫都過了）。

- 交給：lic-architect
- 目標：核心再多五個掛點，讓題材模組做得出「邊滑邊寫」的 App、直播的聊天室側欄，與這一局的開關。**分三段交付**：A＝§1–§3、§5（社群）；B＝§4、§6（直播）；C＝§7（查緝的開關）。
- 設計書出處：01 章 §4、§6、§7、§9；`dev/work/M9-overview.md` §3.3、§3.4、§6.3、§9、§10；ADR 0051、0052
- 層：core、infra（ai、prompts）、kernel、pipeline；設定的一列在 ui
- 前置：`M9-core-device`（完成）；A、B 段的試寫都完成了
- 可以改的路徑：`engine/src/{core,ai,prompts,kernel,pipeline,testing}/**`、`engine/src/modules/core/**`、`engine/tests/`、`ui/src/stores/settings.ts`、`ui/src/services/ai/`、`dev/architecture.md`、`dev/invariants.md`、`dev/test-harness.md`
- 不可以做的事：核心不出現平台、貼文、直播、粉絲這些詞（用「旁人的聲音」「App」「側欄」）；不改既有掛點的行為；沒有模組用到新掛點時，三種提示詞、事件、存檔格式和現在一字不差；不 commit。
- 驗收測試：`engine/tests/pending/M9-core-a.test.ts`、`-b`、`-c`

## 1. 任務 `crowd`

- `TASK_IDS` 加 `crowd`；`LIGHT_TASK_EFFORT.crowd = 'off'`；`ROUTE_FALLBACK.crowd = 'extraction'`；預設路由 `maxTokens` 4000。
- **`crowd` 一律不思考。** 試寫量到：照 effort `low`，模型先想一千多個 token，第一則中位數 9.5 秒；關掉後 1.3 秒。`ChatRequest.effort` 與 `TaskRoute.effort` 多一個值 `'off'`：

| 在哪裡 | `off` 怎麼送 |
|---|---|
| 引擎 `ai/anthropic.ts` | 照 ui `anthropicThinking` 的 `off` 那一支寫：Haiku 5.5 等送 `thinking: { type: 'disabled' }`、不送 effort；Sonnet 5.5 送 `between_tools`；關不掉的（Opus 5.5、Fable、Mythos）送 effort `low` |
| 引擎的其他服務 | 沒有這個選項：不送任何思考的參數，照來源原本的設定 |
| ui `taskReasoning` | `off` → `reasoning: 'off'`，**蓋過玩家在那個來源設的思考強度**（那是給正文與萃取用的）；只對 Anthropic。其他服務原樣回傳 |

- 預設提示詞組加三個任務前言：`crowd`（C0，旁人的聲音）、`crowdJudge`（CJ，判斷類）、`crowdChat`（CL，場景的側欄）。城市名用世界資料的，不寫死。舊的提示詞組讀進來時補上，做法照 `summarization`。
- **不因為模型可能拒寫就少送素材、多加限制**（使用者 2026-12-23；ADR 0052）：前言只說明用途與格式；被拒寫時不改寫素材、不自動重試、不換模型，照原文顯示（`dev/architecture.md` §35），玩家可以再試一次。遊戲與測試都不放繞過拒寫的提示詞。
- 世界書條目的 `tasks` 可以選 `crowd`；預設不送。世界知識的檢索照現有規則，預算 600 token。
- ui：`AiFeature` 多一項「社群與聊天室」，說明「寫貼文、留言、聊天室（JSON），可以用便宜的模型」；舊設定沒有時沿用萃取。提示詞頁、世界書頁的任務名稱補上。假的 AI 服務與 e2e 服務補上 `crowd`。

## 2. 一輪之外寫一批字：`GameModule.crowd` 與 `runCrowd`

```typescript
export interface CrowdDef {
  /** 全遊戲唯一，慣例「模組 id.名稱」 */
  id: string
  /** 用哪一個前言：voice（預設）旁人寫的東西；judge 看資料給一行判斷；chat 場景側欄裡你一言我一語。判斷類用 voice 時模型會以為自己在評論別人的身材（試寫 A3） */
  kind?: 'voice' | 'judge' | 'chat'
  /** 只要一行：第一個非空白行不是 JSON 物件就整個不要，走 fallback。judge 一律當作 true */
  single?: true
  /** 組材料（唯讀）。null＝不用呼叫（都寫過了） */
  build(ctx: ModuleContext, params: Record<string, unknown>): {
    task: string; context: string; max: number
    /** 引擎自己排進去的，不由 AI 寫：在 AI 的第 after 則後面出現（0＝最前面）；AI 寫得比較少時排在最後，一定全部出現 */
    fixed?: { after: number; item: unknown }[]
  } | null
  /** 一行 JSON → 一則；不合格回 null（略過）。只查結構 */
  parse(ctx: ModuleContext, raw: unknown, params: Record<string, unknown>, index: number): unknown | null
  /** 寫好之後存回：自己模組的指令 type（要是 instant 或 app，而且 unlisted）。參數是 { ...params, items }。省略＝不存 */
  save?: string
  /** 呼叫失敗、一則都沒有時用的（引擎寫的，不呼叫 AI） */
  fallback?(ctx: ModuleContext, params: Record<string, unknown>): unknown[]
}

// pipeline/crowd.ts
export interface CrowdResult { items: unknown[]; source: 'ai' | 'fallback' | 'none'; reason?: string }
export function runCrowd(s: Session, id: string, params: Record<string, unknown>, cb?: { onItem?: (item: unknown, index: number) => void; signal?: AbortSignal }): Promise<CrowdResult>
```

規則：

1. AI 的輸出是一行一個 JSON 物件。`runCrowd` 用 `onText` 累積，遇到換行就試著讀那一行、`parse`、`onItem`。每行前後的 ``` 與逗號容忍；讀不懂的行略過。寫在同一行的好幾個物件要分得開。超過 `max` 則就中止。**只要一行的（`single`）例外**：第一個非空白行（圍欄不算）不是 JSON 就整個不要。理由：模型拒絕時，說明後面會附一行改寫過的假答案，照單全收會把大膽的貼文判成日常。
2. 全部讀完後有 `save` 才用 `runInstant` 送那個指令（所以是 `manual`、每個分支都有）。
3. 中止（玩家離開、換頁）：已經讀到的完整幾則照存；沒有寫到的不存。
4. 失敗（連不上、拒寫、一則都讀不懂）：不丟錯，回傳 `source` 與 `reason`：平常是簡短中文（`errorBrief`），服務回傳的拒答是服務的原文，模型只說了一段話時就是那段話（`dev/architecture.md` §35）。介面照原樣顯示 `reason`。不自動重試。沒有 `fallback` 時 `items` 是空的、`source: 'none'`、**什麼都不存**，所以同樣的參數再呼叫一次就是「再試一次」。`build` 回 null（都寫過了）也是 `none`，但沒有 `reason`。
5. 一輪進行中呼叫丟 `Error`（介面會先中止）。同時最多兩個（目前這一個，加滑到六成時先要的下一頁）；同一個 `id` 與相同參數的不送第二次。
6. `fixed`：AI 寫到第 `after` 則就接著 `onItem`，結果照排好的順序；不經過 `parse`，不算進 `max`。失敗時 `fallback` 的結果同樣插入。
7. 不改輪次、時間、地點、場景、紀要、正文；不寫判定摘要。`runCrowd` 前後狀態的差別只有 `save` 指令的事件（INV-98）。

## 3. App 動作：`CommandHandler.app`

`app: true` 的指令和 `instant` 走同一條路（`runInstant`：立刻執行、不花一輪、事件標 `manual`），差別只有：

| | `instant` | `app` |
|---|---|---|
| 意思 | 玩家改資料 | 主角在 App 裡做的小動作 |
| 按鈕 | 打開「編輯」才顯示 | 平常就顯示（`PanelButtonView.app`） |
| 後續指令 | 不行 | 只有標了 `afterApp` 的（`economy` 的 `spend`、`core.facts` 的 `edit_fact`；核心不寫死指令名稱）；錢不夠就整個退回，回傳理由 |
| 擲骰 | 不行 | 不行；要運氣用 `stableUnit(種子, 物件 id)` |
| 判定摘要 | 不寫 | 不寫；要讓正文知道的由模組自己留著，下一輪再寫 |

App 畫面裡送 `instant` 的按鈕寫 `run: 'edit'`（改、刪；介面打開「編輯」才顯示），送 `app` 的寫 `run: 'app'`，寫反了 `Kernel.appView` 丟錯；對話的一輪可以有自己的按鈕（`ChatRound.buttons`）。`instant` 與 `app` 不能同時標。`app` 的來源要含 `ui`，其他限制照 `instant`。寫的事件要遵守 `instant` 註解裡「套到每個分支」的四條規則；增量事件（花錢）照原樣重播。

## 4. 場景的側欄：`SceneModeDef.side`

```typescript
/** 正文之後、和萃取同時請便宜的 AI 寫的側欄（CrowdDef 的 id，不能有 save）；結果屬於這一版正文 */
side?: string

export interface SideLine {
  who: string
  text: string
  /** gift：送東西；event：系統訊息；host：這個場合的主人；me：主角。gift 與 event 只來自 build 的 fixed */
  kind?: 'gift' | 'event' | 'host' | 'me'
  /** 給人看的數字，例「¥30」；由模組填，不由 AI */
  amount?: string
  regular?: true
  hot?: true
}
// NarrativeEntry 加 side?: { lines: SideLine[]; pace: number; source: 'ai' | 'fallback' | 'none'; reason?: string }
// TurnCallbacks 加 onSide?: (line: SideLine) => void；TurnStage 不加新的
```

1. 判定後還在那個場景模式（或這一輪剛離開它）、不是安靜的一輪、設定沒有關掉時，`finishTurn` 在 `narration_written` 之後同時跑 `extract` 與側欄，兩個都結束才往下；事件順序固定：`side_written`、`extraction_parsed`、萃取的記帳（萃取沒記到時也有 `side_written`）。
2. `build` 的參數多 `{ brief, body }`。`side_written { versionId, lines, pace, source, reason? }` 由 `core.turn` 的 reducer 寫進那一筆 `NarrativeEntry`。
3. 失敗（含拒寫）：`lines` 只有 `build` 給的 `fixed`（禮物、系統訊息照常），`source: 'none'`、`reason`（同 §2 第 4 點，存進事件時最多 500 字），不補通用的句子；不變成這一輪的警告、不還原這一輪。
   **再試一次**：`rerunSide(s, cb?)`（`pipeline/side.ts`）：最近一輪的 `source` 是 `none` 時，用同一批素材再要一次。成功才寫 `side_written`（標 `manual`、帶 `versionId`；那一版不在時略過，所以重生成、切換版本不會錯放），失敗就維持原樣。一輪進行中、或 `source` 不是 `none` 時丟錯。
4. 重生成重跑、重新判定重跑；切換版本、存讀檔不跑。**再記一次**（`reextractTurn`，ADR 0060）也不跑：`reextract` 分出的位置從 `narration_written` 改成這一輪的 `side_written`（`rerunSide` 補的那一筆是 `manual`，不算；沒有就照舊），側欄就是同一份；`marksOf` 多找一個事件即可。
5. 上一輪的側欄怎麼給下一輪的正文看，由模組自己的提示詞片段讀 `state.narrative.at(-1)?.side`；最近正文區塊不變。
6. `releaseOffsets(lines, pace, seed): number[]`（純函式，`pipeline/side.ts`）：每一則相對第一則的毫秒。基本間隔 `lerp(2400, 500, pace)` 乘 0.5–1.5；`gift`、`event`、`hot` 的前後兩則間隔乘 0.4；全部不超過 45 秒。介面用它排，玩家先送出就全部顯示。
7. `SessionOptions.side?: false`：不呼叫 AI，一律用 `fallback`（介面的設定「聊天室由 AI 寫」關掉時）。通用的句子只在這時候出現。

## 5. App 畫面接上 `crowd` 與 `app`

`M9-core-device` §4 已經有型別，這裡接上行為：

- 三個可省略的新欄位（不寫時和現在相同；`M9-ui-feed` 畫）：
  - `AppCard.pic.clip?: string`：這張圖是一段影片，寫長度（「0:15」），介面加播放標記。
  - `ChatLine.name?: string`（一個以上的人說話時寫是誰）、`ChatRound.pic?`（主角這一句附的圖）；`ChatRound.turn` 改成可省略（不是一輪的對話沒有輪次，介面就不放重生成、切版本）。
  - `chat` 區塊加 `more?: { crowd, params }`（和 `post.more` 相同：畫面打開就要，收到一則長出一個氣泡）與 `attach?: AppButton`（輸入框旁的附件鍵）。

- `AppButton.run`：`app` 走 `runInstant`；`quiet` 立刻跑安靜的一輪（`runStaged`，只有這一個指令）。
- `CrowdDef.card?(ctx, item, params): AppCard | AppComment | ChatLine`：`cards.more`、`post.more`、`chat.more` 收到一則就能畫。`form.preview` 收到的那一行照欄位的 `key` 填回表單。
- 收起裝置：`PanelDef.leave?(ctx): StagedCommand | null`；介面收起裝置時呼叫 `leaveDevice(s, 那個分頁的 id)`，放在那個分頁的每個面板各問一次（**不管有沒有打開**：花了多少時間由模組自己記），有就排進下一輪的小標籤（同一個面板只留最新一個，可以拿掉）。只管收起、沒有畫面的面板 `render` 回 null，不會有圖示。
- 還沒存進這一局的卡片：`AppCard.keep?: { command, params? }`。介面對這張卡做任何事（按它的按鈕、打開它）之前先用 `runInstant` 送它，成功了再做；它的按鈕不試算（東西還不存在，試算一定失敗）。指令要標 `app`；同一張送兩次要沒有副作用。

## 6. 場景自己的畫面：`SceneModeDef.view`

```typescript
export interface SceneView {
  title: string
  stats: { icon: string; label: string; value: number | string; from?: number }[]
  gauge?: Extract<AppBlock, { kind: 'gauge' }>
  progress?: { label: string; done: number; total?: number }
  segment?: string                                          // 這一輪正文上面的分隔線
  pic?: AppCard['pic']
  cards?: { id: string; title: string; text: string; tone: 'warn' | 'info' }[]
  chips: { label: string; text: string }[]                  // 按了放進輸入框
  buttons: AppButton[]                                      // 上方（下播）與輸入框旁（送禮）
  placeholder?: string
}
// SceneModeDef.view?(ctx): SceneView | null；入口 sceneView(s)（pipeline/device.ts）
```

唯讀，不能擲骰。沒有 `view` 的場景畫面照舊。

## 7. 這一局的開關：`GameModule.switches`

```typescript
export interface SwitchDef { id: string; label: string; hint?: string; default: boolean }   // id 慣例「模組 id.名稱」
```

- 存在 `state.modules['core.switches']`，只存和預設不同的。`ctx.isOn(id)`；沒有登記的 id 是 `false`。
- 核心指令 `set_switch { id, on }`（`instant`、不列給 AI）。
- 入口 `gameSwitches(s): { id, label, hint?, on }[]`。
- 關掉或打開只影響之後的判定；重播照事件。

## A 段做出來和上面不同的（2026-12-23）

- `afterApp` 旗標取代允許清單 `APP_FOLLOW_UPS`；`economy.spend` 標上。
- 三個前言放在 `crowd` 任務自己的 `preamble` 與 `preambles.judge`、`preambles.chat`，不是三個任務。
- 材料的順序依 `kind`：`voice`、`judge` 說明在前、資料在後；`chat` 資料在前、說明在後（試寫時就是這樣）。
- 超過兩批時排隊，不丟錯；一輪開始時先收掉還在寫的（收到的完整幾則照存）。
- 一批裡重複的不收：一則有字串 `id` 時，同一批第二個相同的 `id` 略過，不算進 `max`。
- **玩家的指令接著做的同一件事**：`ctx.dispatch(type, params, { byPlayer: true })`，那個後續可以進入「要玩家開口」的場景模式（例：回陌生私訊＝建人物、加聯絡人、傳訊息；沒有它時傳訊息會被「進入手機訊息要等玩家開口」擋下）。只能寫在玩家的指令（介面、意圖解析）自己的 `resolve` 裡；訂閱、tick、萃取裡寫了丟錯。主角的重大決定照舊要確認。
- 入口的名稱：`runCrowd`、`crowdCard`、`runInstant`（`app` 也走它）、`runQuiet`、`leaveDevice`。
- 拒答照原文（使用者 2026-12-23，和 A 段一起做）：拿掉 Anthropic 的服務端備援；服務回傳的拒答丟 `AiRefusal`；模型只說了一段話時接在警告後面。整個遊戲同一條路，見 `dev/architecture.md` §35。
- 一行 JSON 的結尾多寫了逗號或引號時，去掉再讀一次。
- 多兩樣：`AppTo { app?, key?, page?, id? }`（按鈕、列、卡片可以開到**另一個** App；桌面上沒有時按鈕灰掉「現在打不開」、列與卡片不能點），相簿「發到〈平台〉」、私訊轉到訊息 App 用；貢獻點 `decisionForms`（沒有記錄的重大決定附一張填好的表，按了才記），`M9-income` §6.1 用。

## B 段做出來和上面不同的（2026-12-23）

以 `dev/architecture.md` §37 為準。

- 型別叫 **`SceneScreen`**，不叫 `SceneView`（那個名字已經是 `sceneOf` 的回傳值）。入口 `sceneView(s): SceneScreenView | null`，多 `mode`、`turn`（從哪一輪開始）、`over?: true`（這一輪剛離開：結算；下一輪就是 null）。
- `SceneScreen` 比 §6 多：`stats[].by: 'lines'`（跟著側欄帶 `value` 的那幾則往上加）、`segments: { turn, text }[]`（取代 `segment`：每一輪正文上面的分隔線）、`rows`（一次跑完好幾段時一段一行）、`lines`（這一輪寫完之後玩家自己加的，例：App 按鈕送的禮）、`tools`（輸入框旁的按鈕；`buttons` 是上方的）。`chips`、`buttons`、`icon` 可以不寫。
- `SideLine.value?: number`：`amount` 的數字，和 `gift`、`event` 一樣只有引擎排的有。`CrowdBrief.pace?: number`（0–1）由 `build` 給。
- `build` 回 null＝這一輪沒有側欄，不寫 `side_written`。`fixed` 的 `who` 可以是空字串（系統訊息）；AI 寫的一定要有 `who`、`text`。`parse` 給字串 `id` 可以擋同一批重複的，不會存起來。
- 寫到一半斷掉：寫完整的幾則照留，`source: 'ai'` 加 `reason`；「再試一次」只在 `none` 時有。
- `SessionOptions.side: false` 時 `source` 一律是 `fallback`，也不能「再試一次」。
- `rerunSide` 的材料是正文剛寫好那一刻的狀態（不是現在的），所以引擎排的、給 AI 的字和第一次相同；`onSide` 從 AI 寫出第一則才開始送，送的是整份的新順序。回傳這一次的結果。舊版本存的那一輪不能再試。
- `releaseOffsets` 的 `seed` 是字串，用版本 id。

## 要測的

1. `off` 送出去的參數：引擎與 ui 各自對 Haiku 5.5、Sonnet 5.5、Opus 5.5、OpenAI 相容、Gemini；玩家在來源設了 `high` 時 `crowd` 仍是關的，其他任務照舊。沒有模組用到新掛點：三種提示詞、事件、存檔和現在一字不差；舊的提示詞組、舊設定讀得進來。
2. `runCrowd`：逐行、一行被切成好幾段送來、``` 圍欄、尾端逗號、壞掉的一行、一行兩個物件、超過 `max`、空的回應、丟錯、中止；`single`：先寫一段說明再附 JSON、先圍欄再 JSON、第一行就是 JSON；`onItem` 的順序；`fixed` 在最前、中間、AI 寫得不夠時、AI 失敗時都全部出現；存回一次；前後狀態只差那個指令。
3. 存回之後：重生成、重新判定、切換版本、倒回、存讀檔，寫好的字都在，重播一致。
4. 一輪進行中呼叫會丟錯；同參數不送第二次。
5. `app`：立刻生效；花錢的錢夠與不夠；每個分支都有那一筆帳；「記下來」的事實每個分支都有；送沒有標 `afterApp` 的後續指令、推進時間都是寫錯程式。
6. 側欄：和萃取同時送出（假服務記錄時間交錯）；事件順序固定；失敗、逾時、拒寫時只有 `fixed`，`reason` 是原文、存讀檔後還在，這一輪照樣完成；關掉設定時用 `fallback`；`rerunSide` 成功、又失敗、切換版本之後、倒回之後；重生成換新的、切換版本換回來、倒回消失；再記一次不重寫（多叫的只有萃取）、內容一字不差；安靜的一輪沒有。
7. `releaseOffsets`：同一個種子結果相同、遞增、有上限；0 則、1 則。
8. `sceneView` 不能擲骰、不改狀態；`disabled` 和送出時的理由相同；`leave` 問那個分頁的每個面板，沒有打開過的也問；`keep` 的卡片按鈕不試算，存過之後照常。
9. `switches`：預設、改、存讀檔、切換版本；沒有登記的 id。
10. 測試模組：`engine/src/testing/fixtures.ts` 加一個「布告欄」（`boardFixture`）用到全部掛點，放進 `ALL_FIXTURE_MODULES`；冒煙多一步。
