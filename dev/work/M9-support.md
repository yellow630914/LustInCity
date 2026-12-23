# M9-support

> 已決定（使用者 2026-12-23）。

- 交給：lic-feature
- 目標：上班多幾個小欄位，讓別的模組可以貢獻「直播」這種半小時一段的工作；議價與職場事件讀技能的加成。
- 設計書出處：08 章 §2.7；05 章 §6.4；`dev/work/M9-overview.md` §6.1、§7；ADR 0051、0053
- 層：題材（`engine/src/modules/common/{occupation,shop,organization}`）
- 前置：驗收測試
- 可以改的路徑：上面三個資料夾、`engine/tests/`
- 不可以做的事：不 import 其他模組；程式的文字不寫「直播」（由貢獻者給）；不改收入公式的形狀；`M9-income` 加的每月發薪照舊（底薪那一份進待發，分鐘數用實際的）；沒有用到新欄位時擲骰順序不變；不 commit。
- 驗收測試：`engine/tests/pending/M9-support.test.ts`

## 要加的

| 哪裡 | 加什麼 | 規則 |
|---|---|---|
| `JobView.verb?` | 動詞，例「直播」 | 有寫時：紀錄寫成「在〈地點〉直播了 30 分鐘（〈title〉）」（`shift_worked` 的 payload 多 `verb`）；「上班」按鈕的 `jobHere` 不挑它。面板與 `work_shift` 照常認得 |
| `ShiftTerms.revenue?` | 每小時流水 | 有限、≥ 0 才算；幾個模組都給時取第一個；沒有人給就照職位、職業的。`occupation.rates` 與面板也用它 |
| `work_shift` 的參數 `minutes?` | 30 的倍數，只收 `system` 送的 | 有寫時**半小時一步**：流水與小費每步擲一次、乘一半；每個中斷候選每步擲一次，機率是每小時的一半；收入、精力照實際分鐘的比例；第一個中斷就停。剩餘時數不到 30 分鐘才拒絕。payload 多 `steps: { revenue: number; pay: number }[]` |
| `work_shift.sources` | 加 `system` | 萃取照舊不能送（INV-64） |
| `OccupationDef.bonus?`、類別的 `bonus?` | 加成的代號 | 職業的優先。收入再乘 `1 + skills.bonus(代號)`，`why` 寫「技能」。查不到、不是 0–1 的數字就當 0。**主播不寫這個欄位**（技能已經在流水裡） |
| `shop.haggle` | 成功率加 `skills.bonus('haggle')` | 夾在 0–1 |
| `organization` 的職場事件 | 壓力乘 `1 − skills.bonus('poise')`，四捨五入 | 查緝在 `M9-heat` |

## 要測的

- 沒有任何一個新欄位時：同一個種子，收入、擲骰、事件、提示詞、面板和現在一字不差（INV-102、INV-103）。
- `verb`：紀錄的寫法；同一個地點一份有動詞、一份沒有時，「上班」挑沒有的那份；只有有動詞的時按鈕不出現。
- `minutes`：30、90、360；45、0、負數、文字拒絕；介面與意圖解析送 `minutes` 時忽略；`steps` 的收入加總等於 `pay`（最多差 1）；第二步中斷時只算一小時；同樣六小時，兩種寫法的平均收入與中斷率相近（各跑 2,000 次，差 5% 以內）。
- `revenue`：蓋過職業的範圍；0、負數、`NaN`、字串；和分成、冷處理的倍率一起算。
- 加成：0.3 時收入是 1.3 倍；沒載入 `skills`；代號不認得。
- 議價：同一個種子，加成讓原本失敗的變成功；機率不超過 1。
