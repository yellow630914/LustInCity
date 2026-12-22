# M8-treatment

> 草稿，等 `M8-prompt` 的 T1、T2 後補細節。

- 交給：lic-feature
- 目標：題材模組 `treatment`：一個療程一張卡；玩家說要做、正文寫了就是已接受；慢慢變化的進度交給部位維護任務；保養與回診只提醒。
- 設計書出處：07 章 §4.3（已被 ADR 0048 簡化，以 ADR 為準）；16 章 §2.2、§2.4；`dev/work/M8-overview.md` §4
- 層：題材（`engine/src/modules/common/treatment/`，新）
- 前置：`M8-core`（`bodyChanges`、`core.turn.input`）、`M8-support`（`owe`）
- 可以改的路徑：`engine/src/modules/common/treatment/**`、`engine/tests/`
- 可以用的介面：
  - 查詢 `core.space.within`、`core.space.find`、`core.turn.input`、`economy.format`
  - 後續指令 `charge { amount, what, to }`、`add_calendar_entry`（`start`、`ref`）、`cancel_calendar_entry`
  - 貢獻點 `bodyChanges`；讀 `ctx.state.protagonist.partWork.steps` 知道部位寫到第幾格
  - 沒載入 `economy` 時照跑，只是不扣錢（`ctx.has`）
- 不可以做的事：
  - 不出現世界觀的名詞；不 import 其他模組；不改 `modules/common/index.ts`。
  - 不因為錢不夠、不在某個地點、沒有卡而拒絕。
  - 不加懲罰、扣款、標籤、數值、擲骰；沒有 `ticks`。
  - 不讓系統、導演送任何指令；不直接改部位的文字。
  - 醫療與藥物細節不寫進程式的文字與測試。
  - 不 commit。
- 驗收測試：`engine/tests/pending/M8-treatment.test.ts`

資料與狀態的型別在總覽 §4.1。

## 指令

| 指令 | 來源 | 拒絕的理由 | 執行 |
|---|---|---|---|
| `accept_treatment { treatment }` | `ui`、`intent` | 沒寫名稱；已經接受了 | 有卡：改成 `accepted`，記時間與輪次。沒有卡：建一張只有名稱的。判定結果：主角決定做「名稱」（有總價就寫）。有 `confirm`（只為了話有歧義時的確認卡） |
| `decline_treatment { treatment }` | `ui`、`intent` | 沒有這張等決定的卡 | 拿掉。判定結果：主角不做「名稱」 |
| `record_treatment { id?, name, status, said?, effect?, parts?, price?, paid?, days?, upkeep?, next? }` | `extraction` | 沒有名稱也沒有對得上的 `id` | 見下 |
| `edit_treatment { id, name?, effect?, days?, upkeep? }`、`delete_treatment { id }` | `ui`、`instant` | 沒有要改的 | 照 `CommandHandler.instant` 的規則寫絕對值 |

`record_treatment` 的規則：

1. **找卡**：`id` → 名稱相同（去空白標點）→ 這一輪剛接受、還沒有 `effect` 的那一張 → 都沒有就建新的。省略的欄位不動。
2. **接受**：卡已經是 `accepted` 的照舊。還不是而寫了 `accepted` 時，`said` 去掉空白與標點後要出現在 `core.turn.input` 裡；對得上 → 已接受，對不上或沒寫 → `proposed`。不拒絕、不丟掉。已接受的不會被萃取改回 `proposed`。（T1 顯示原話常對不上時，這個檢查拿掉。）
3. **錢**：`paid` 是正整數 → 後續指令 `charge`。欠款不在這裡做。
4. **回診**：`next` 是幾天後 → 行事曆一筆「回診：名稱」，那天 14:00，`ref` 是卡的 id；原本有一筆就先取消。
5. `parts` 只留認得的部位 id；`price`、`days`、`next` 不是正整數時略過那一欄。
6. 可撤銷（事件帶改之前的整張卡）。`charge` 與行程各自有自己的撤銷，不連動。

## 進度

- `step = 沒有 days ? 4 : min(4, floor(4 × 過了幾天 ÷ days))`。`stopped` 停在當時那一格：停的時候把 `days` 換算進去存下來。
- 貢獻 `bodyChanges`：每張已接受、有 `parts`、有 `effect` 的卡一筆，`key` 是卡的 id，`line` 例「大約四分之一（第 15 天／約 60 天）」「完成」。

## 提示詞與畫面

全部放狀態區，指令標 `unlisted`。

| 片段 | 什麼時候有 | 給誰 |
|---|---|---|
| 清單 | 等決定的（14 天內，或人在可以談的地點）；已接受但部位還沒寫到最後一格的；沒有部位的感受類；過了回診 14 天以內的 | 正文、意圖解析、萃取 |
| 怎麼寫 | 人在可以談的地點，或有等決定的 | 正文 |
| 指令的用法 | 同上，或有任何一張在清單上 | 意圖解析、萃取 |

文字照 `M8-prompt` 的 P0–P3（依試寫結果改過的版本）。都不成立時回傳 `null`，三種提示詞和沒載入時一字不差。

- 分頁 `condition`（角色狀態）一個面板「療程」：等決定的一張一節，按鈕「同意」「不做」；已接受的寫效果、進度、保養、下次回診，編輯時有「改」「刪」。沒有療程時不顯示。
- 查詢 `treatment.items` → 複本。
