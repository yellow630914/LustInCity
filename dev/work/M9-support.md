# M9-support

> 草稿，等使用者決定。

- 交給：lic-feature
- 目標：上班多三個小欄位，讓別的模組可以貢獻「直播」這種工作；議價與職場事件讀技能的加成。
- 設計書出處：08 章 §2.7；05 章 §6.4；`dev/work/M9-overview.md` §2.1、§4.2、§6；ADR 0051、0053
- 層：題材（`engine/src/modules/common/{occupation,shop,organization}`）
- 前置：驗收測試
- 可以改的路徑：上面三個資料夾、`engine/tests/`
- 不可以做的事：不 import 其他模組；不出現「直播」這類詞以外的世界觀名詞（文字由貢獻者給）；不改收入公式的形狀與擲骰順序；不 commit。
- 驗收測試：`engine/tests/pending/M9-support.test.ts`

## 要加的

| 哪裡 | 加什麼 | 規則 |
|---|---|---|
| `JobView.verb?` | 動詞，例「直播」 | 有寫時：紀錄寫成「在〈地點〉直播了 3 小時（〈title〉）」（`shift_worked` 的 payload 多 `verb`）；「上班」按鈕的 `jobHere` 不挑它。面板與 `work_shift` 照常認得 |
| `ShiftTerms.revenue?` | 每小時流水 | 有限、≥ 0 才算；幾個模組都給時取第一個；沒有人給就照職位、職業的。`occupation.rates` 與面板也用它 |
| `OccupationDef.bonus?`、類別的 `bonus?` | 加成的代號 | 職業的優先。收入再乘 `1 + skills.bonus(代號)`，`why` 寫「技能」。查不到、不是 0–1 的數字就當 0 |
| `work_shift.sources` | 加 `system` | 萃取照舊不能送（INV-64） |
| `shop.haggle` | 成功率加 `skills.bonus('haggle')` | 夾在 0–1 |
| `organization` 的職場事件 | 壓力乘 `1 − skills.bonus('poise')`，四捨五入 | 只有這一處；查緝在 `M9-heat` |

類別的資料現在是 `{ hours, stamina }`，直接多一個欄位。

## 要測的

- 沒有任何一個新欄位時：同一個種子，收入、擲骰、事件、提示詞、面板和現在一字不差（INV-100、INV-104）。
- `verb`：紀錄的寫法；同一個地點有一份有動詞、一份沒有的工作時，「上班」按鈕挑沒有的那份；只有有動詞的工作時按鈕不出現。
- `revenue`：蓋過職業的範圍；給 0、負數、`NaN`、字串；和分成、冷處理的倍率一起算。
- 加成：0.3 時收入是 1.3 倍；沒載入 `skills`；`bonus` 代號不認得。
- 系統送的 `work_shift` 會執行；萃取送的照舊拒絕。
- 議價：同一個種子，加成讓原本失敗的變成功；機率不超過 1。
