# M10-director

> **已完成（2026-12-23）**。文字照 `M10-prompt.md` §2 的 D0、D1、D2 抄，不要改字。

- 交給：lic-feature
- 目標：`director` 模組：每隔幾輪請便宜的 AI 給一句方向，正文自己決定用不用；玩家的「想看到／不想看到」。
- 設計書出處：14 章 §2（以 ADR 0055 為準）；16 章 §3（以 ADR 0058 §1 為準）；`M10-overview.md` §3、§5
- 層：題材模組
- 前置：無（`M10-prompt` 已經做完）
- 可以改的路徑：`engine/src/modules/common/director/`（新）、`modules/common/index.ts`（登錄）、`worlds/lustincity/index.ts`（載入）、`engine/tests/M10-director.test.ts`
- 可以用的介面：
  - `contributes.upkeepJobs`（`architecture.md` §32；範例 `modules/common/courses/offer.ts`）
  - `CommandHandler.instant`（ADR 0046；範例 `relations` 的 `set_relation`）
  - `subscribe` 或 tick（把到日子的鉤子變成方向）
  - 查詢：`core.people.profile`、`core.people.active`、`core.memory.chapters`、`core.calendar.upcoming`、`economy.nextBill`、`economy.debts`、`economy.format`。沒有載入的模組用 `ctx.has` 略過
  - `ctx.state.records`、`ctx.state.facts`、`ctx.state.scene`
- 不可以做的事：
  - 不動 kernel、pipeline、核心。不 import 別的模組。
  - 方向不放進判定摘要的 `hooks`（它會讓安靜的一輪改寫正文），只用提示詞片段。
  - 不送訊息、不送邀約、不改別的模組的狀態。
  - 不讓意圖解析與萃取看到方向（INV-106）。
  - 不 commit。
- 驗收測試：`engine/tests/M10-director.test.ts`

## 1. 指令

| 指令 | 來源 | 做什麼 |
|---|---|---|
| `set_story_pref { level?, wish?, avoid? }` | `ui`，`instant` | 只寫有給的欄位；文字上限 300 字 |
| `drop_direction` | `ui`，`instant` | 拿掉手上的方向 |
| `note_direction { result }` | `system`，不列出 | 收 AI 的結果：空字串＝這次不用，也記 `asked`；文字上限 200 字，超過截短。同時已經有方向時拒絕 |

事件：`story_pref_set`、`direction_noted`、`direction_dropped`、`direction_seeded`。都不進本輪變化（玩家看不到方向，會劇透）。

## 2. 規則

- 狀態照 `M10-overview.md` §3.2。`initState` 給 `level: 'off'`、空的 `wish` 與 `avoid`、`seeds` 從 `world.start.modules.director.seeds` 讀；**開新局時由 `onNewGame` 改成 `'normal'`**。這樣舊存檔與它的時間線根狀態補出來都是 `off`，重播才會一致（INV-114）。
- 什麼時候貢獻工作：`level` 不是 off、沒有方向、不在場景模式、沒有還沒給的鉤子、間隔到了、最近 3 筆紀要沒有重要度 4 以上的、身上沒有擋住移動的狀態標籤（`body.statuses` 的 `blocks` 含 `move`；例：M9 的「拘留中」）。間隔與次數寫成常數放一處（一般 6 輪／1 天，少 15 輪／3 天）。
- 鉤子：`day` 到了、手上沒有方向、不在場景中、沒有被擋住移動 → 直接變成方向，一次一個，照日子順序；`level` 是 off 時不給。鉤子不用等喘息那一條，但兩個方向之間至少隔 2 輪。
- 什麼時候給正文：有方向、不在場景中、從 `current.turn` 起有正文的紀要不到 3 筆（`narrativeLine` 不是空的）。滿了就不再出現；下一次貢獻工作前把它收掉。
- `avoid` 有字時，正文一律多一段「玩家不想看到的」：`劇情不往這裡帶；走到了就換個方向或一句帶過，不要解釋為什麼。`；`level` 是 off 也送。
- `avoid` 有字時，AI 照常想方向，間隔也不變。**不要用程式比對方向有沒有碰到 `avoid`、不要丟掉或重問**：D1 已經請它最後對照一次，偶爾擦邊使用者可以接受（2026-12-23），正文還有上面那一段再擋一次，玩家也能拿掉手上的方向。

## 3. 給 AI 的輸入

照順序：現在（時間、地點、主角一段）／最近的紀要（15 筆，前面加「重要度 n」）／最近兩章／已知事實（20 條）／認識的人（最近 30 天出現過或在聯絡人裡的，最多 12 個）／接下來的日子（七天內的行程、下一筆帳單、欠款、下一次發薪與固定收入）／帳號與粉絲、場所風聲、放著沒回的訊息（M9；沒有載入就略過）／這個世界常見的事（`world.modules.director.themes`，字串清單，沒有就略過）／玩家想看到的／玩家不想看到的／前幾次的方向。空的整段略過。

角色說明（`role`）用 `M10-prompt.md` §2 的 D0，「要寫的」（`spec`）用 D1，正文片段用 D2。D1 的【玩家想看到的】【玩家不想看到的】【前幾次的方向】要和這裡各段的標題一字不差。

## 4. 要測的

- 間隔、喘息、場景中、關掉、手上有方向、被擋住移動：各自不貢獻工作。
- 回空字串：沒有方向，但間隔重新算。壞掉的 JSON、沒有 `direction`：照 `upkeepJobs` 的退避。
- 方向只出現在正文的提示詞；意圖解析、萃取、整理記憶都沒有。三筆有正文的紀要後不再出現；安靜的一輪不算。
- 鉤子照日子給、一次一個；跳過好幾天時照順序補。
- 切換版本、存讀檔、從根重播：方向一樣，不多叫 AI。重生成正文、重新判定、再記一次「問的那一輪」：方向是看過那一輪的正文才想的，跟著重問一次。
- 移除的人不出現在輸入裡。
- 舊存檔：提示詞一字不差。
- 分層測試過。
