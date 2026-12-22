# M8-treatment

> 草稿，等決定與試寫結果後補細節。

- 交給：lic-feature
- 目標：題材模組 `treatment`：正文提出的療程記成卡片，玩家同意才發生；做過的改變進提示詞；回診與停止。
- 設計書出處：07 章 §4.3（已被 ADR 0048 簡化，以 ADR 為準）；16 章 §2.2、§2.4；`dev/work/M8-overview.md` §2
- 層：題材（`engine/src/modules/common/treatment/`，新）
- 前置：`M8-support`、`M8-core`；`M8-prompt` 的結論
- 可以改的路徑：`engine/src/modules/common/treatment/**`、`engine/tests/`
- 可以用的介面：
  - 查詢 `core.space.within`、`core.space.find`、`economy.canPay`、`economy.format`
  - 後續指令 `charge`、`add_status_tag`、`add_calendar_entry`（`start`、`ref`）、`cancel_calendar_entry`
  - 訂閱 `calendar_entry_ended { id, owner, ref }`
  - 沒載入 `economy`、`body` 時照跑：不扣錢、不加標籤（`ctx.has`）
- 不可以做的事：
  - 不出現世界觀的名詞；不 import 其他模組；不改 `modules/common/index.ts`。
  - 不讓萃取、系統、導演送 `accept_treatment`、`attend_upkeep`、`stop_upkeep`。
  - 效果只有文字，不加任何數值欄位；不擲骰。
  - 醫療與藥物細節不寫進程式的文字與測試。
  - 不 commit。
- 驗收測試：`engine/tests/pending/M8-treatment.test.ts`

資料與狀態的型別在總覽 §2.1。

## 指令的規則

| 指令 | 來源 | 拒絕的理由 | 執行 |
|---|---|---|---|
| `propose_treatment { name, effect, visible?, price, recoveryDays?, upkeepDays?, upkeepPrice?, missed? }` | `extraction` | 不在可以談療程的地點；沒有名稱或效果；價錢不是正整數 | `treatment_proposed`。同名的卡取代舊的；超過四張丟最舊的。可撤銷。回診只有天數、價錢、後果都寫了才算有 |
| `accept_treatment { proposal }` | `ui`、`intent` | 沒有這張卡；人不在那裡；「錢不夠：要 ¥18,000」 | `confirm` 必有。`treatment_done`；`charge`；有恢復天數時 `add_status_tag`「術後恢復」帶 `hours`；有回診時排行事曆。鉤子：寫主角進去到離開，過程一筆帶過 |
| `decline_treatment { proposal }` | `ui`、`intent` | 沒有這張卡 | 拿掉，沒有後果 |
| `attend_upkeep { treatment }` | `ui`、`intent` | 不需要回診；還早（到期前七天內才可以）；人不在；錢不夠 | 扣錢、從今天起重算下一次、清掉逾期、舊行程取消、排新的。照常寫正文（不是安靜的一輪） |
| `stop_upkeep { treatment }` | `ui`、`intent` | 不需要回診；已經停了 | 標 `stopped`、取消行程、一條事實。沒有費用 |
| `edit_treatment { id, name?, effect? }`、`delete_treatment { id }` | `ui`、`instant` | 沒有要改的 | 照 `CommandHandler.instant` 的規則寫絕對值；刪掉時行程留給玩家自己取消（立刻生效的指令不能送後續指令） |

- `confirm` 的內容：做什麼、變成什麼樣子、多少錢、恢復幾天、多久回診一次與費用、不去會怎樣、「隨時可以停止維護」。
- 訂閱 `calendar_entry_ended`：是自己排的、那一項還沒回診、沒停止 → `upkeep_missed`，標 `late`，一條事實、一個鉤子（用 `missed` 那句話）。每次到期只發生一次，之後不再提醒。
- 作廢：每天檢查一次，超過 14 天的卡拿掉，不寫事實。

## 介面

分頁 `condition`（角色狀態）：

- 面板「等你決定的方案」：每張卡一節，按鈕「同意」「不做」。人不在那裡、錢不夠時按鈕灰掉並寫理由。沒有卡時不顯示。
- 面板「做過的改變」：每項一列：效果、下次回診、逾期或已停止。按鈕「停止維護」與兩個立刻生效的「改」「刪」。
- 地點動作「回診（¥…）」：人在那裡、七天內到期或逾期時出現。

查詢：`treatment.visible` → 看得出來的改變（`string[]`，給形象圖）；`treatment.done`、`treatment.proposals` → 複本。

提示詞照總覽 §2.3。給 AI 的指令全部標 `unlisted`，用法寫在有條件的片段裡（`placement: 'state'`，`tasks` 寫 `intent` 或 `extraction`）：在可以談的地點才有 `propose_treatment`，有卡才有同意與不做，有要回診的才有回診與停止。沒有卡、沒做過、不在可以談的地點時一律回傳 `null`，三種提示詞都和沒載入時一字不差。
