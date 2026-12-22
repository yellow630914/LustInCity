# M7-support

> 草稿（2026-12-22）。使用者已決定照做（`dev/work/M7-overview.md` §8 的 D9 選 A）。

- 交給：lic-feature
- 目標：籌碼（`leverage`）的數字拿掉，只留理由的文字：「你欠周以寧 ¥500」。
- 設計書出處：12 章 §1；06 章 §5.5（私人借款）；`dev/adr/0047-M7社會網絡的模組設計取捨.md` §5
- 層：題材模組（改既有的 `relations`、`economy`）與世界包的一個欄位
- 前置：M6 全部提交。可以和 `M7-core`、`M7-social` 同時做（檔案不重疊）。
- 可以改的路徑：
  - `engine/src/modules/common/relations/index.ts`、`engine/src/modules/common/relations/data.ts`
  - `engine/src/modules/common/economy/index.ts`、`data.ts`、`types.ts`（只動 `leverage`）
  - `engine/src/worlds/lustincity/data/base.json`（**只刪** `modules.economy.leverage`；其他由 `M7-stage-data` 改，兩張不要同時開著這個檔案）
  - `engine/tests/M3-relations.test.ts`、`M3-economy.test.ts`、`M3-life.test.ts`、`M3-wait-until.test.ts`、`M4-rewind.test.ts`（期望與測試資料）
- 不可以做的事：
  - 不改好感、信任、態度；不改借錢與還錢的判定。
  - 不讓 `social` 貢獻這個點（誰知道什麼由 `social` 自己顯示）。
  - 不改 `ui/`（`ui/tests/e2e/life.spec.ts` 等 `籌碼` 的期望在 `M7-ui` 改；這張單做完到 `M7-ui` 之間那一條會紅，回報就好）。
- 驗收測試：`engine/tests/pending/M7-support.test.ts`（決定之後再寫）；`npm test`、`npm run typecheck` 不變紅。
- 完成時回報：改了哪些檔、哪些既有的期望改了、為什麼。

## 要做的事

1. 貢獻點 `leverage` 的值從 `{ value, why }` 改成一句話的字串（空字串、不是字串的略過）。`relations` 檔頭與 `dev/architecture.md` 的貢獻點表寫明（architecture 由總指揮轉給 lic-architect 改，或在回報裡列出來）。
2. `economy` 貢獻：這個人是債主、還有欠款時，「你欠周以寧 ¥500」（名字用 `personName`，不寫代名詞）；多筆加總；沒有欠款時 null。
3. `economy` 的資料拿掉 `leverage: { per, points, max }`（型別、預設值、解析、`checkData`）。世界包還寫著這個欄位時略過，不算資料問題。
4. `relations`：
   - 人物檔案的一行：「關係：好感 20、信任 15；你欠周以寧 ¥500；對方怎麼看你：……」。
   - 人物框的面板：「籌碼」的數值條拿掉，改成一節「把柄與人情」，一句一列；沒有時整節不列。
   - 查詢 `relations.leverage` 回傳 `string[]`；`relations.get`、`relations.all` 不再有 `leverage`。
5. INV-47 的籌碼那一半作廢（`dev/invariants.md` 由 lic-architect 改）。

舊存檔：籌碼是衍生值，從來沒有存進狀態，不用處理。

## 驗收測試要驗的（決定之後寫）

- 借 ¥500 → 人物檔案有「你欠周以寧 ¥500」，沒有「籌碼」；還清 → 那一句不見。
- 兩個模組都貢獻時照載入順序各一句；不是字串的略過、不丟錯。
- 人物框的關係面板沒有數值條「籌碼」；有欠款時有「把柄與人情」一節。
- 世界包留著舊的 `leverage` 欄位時 `dataProblems` 是空的。
