# M6-support

- 交給：lic-feature（題材模組，改既有）
- 目標：`economy` 加兩個查詢給商店用：付不付得起（和 `spend` 的判斷、理由相同）、大額門檻。
- 設計書出處：06 章 §2；01 章 §3.6（大額交易）；`dev/adr/0045-M6手機與商店的模組設計取捨.md` §6；`dev/work/M6-overview.md` §3.3、I5
- 層：題材（`engine/src/modules/common/economy/`）
- 前置：M5 全部提交（可以和 M6-core 並行：不碰同一個檔案）。
- 可以改的路徑：
  - `engine/src/modules/common/economy/**`
  - `engine/tests/`（把 `engine/tests/pending/M6-support.test.ts` 移到 `engine/tests/M6-support.test.ts`）
- 可以用的介面：`kernel/index.ts`；economy 自己的 `payCheck`、`parseAmount`、`dataOf`。
- 不可以做的事：
  - 不改 `spend`、`charge` 的行為與理由的文字；不加指令、事件。
  - 不 import 其他模組；不改 `modules/common/index.ts`。
- 驗收測試：`engine/tests/pending/M6-support.test.ts` 全部通過；`npm test`、`npm run typecheck` 不變紅。
- 完成時回報：改了哪些檔、測試結果、和這張單不一樣的地方。

## 要做的事

在 `economyModule.queries` 加兩個（註解照既有的寫法）：

| 查詢 | 參數 | 回傳 |
|---|---|---|
| `economy.canPay(amount, account?)` | 金額（元）、帳戶 id（省略：照 `spend` 的付款順序） | `null`：付得起；否則給人看的理由（字串）。理由和 `spend` 送同樣的參數時被拒絕的理由**完全相同**：金額不是正整數 →「金額要是正整數（元）」；帳戶不認得 → `accountArg` 的理由；錢不夠 → `payCheck` 的理由 |
| `economy.majorAmount()` | — | 世界包的 `majorAmount`（數字）；沒有設定時 `null`（`dataOf(world).majorAmount`） |

- 實作：`canPay` 用 `parseAmount` ＋ `payCheck(ctx, amount, account)`，不要另寫一套（避免和 `spend` 的判斷分岔）。唯讀，不發事件。
- 這兩個查詢寫進 `dev/architecture.md` 的查詢表？**不用**：查詢的文件在模組的註解；總指揮整理 architecture 時一起寫。

## 驗收（`engine/tests/pending/M6-support.test.ts`）

- 魔都迷途的開局（現金 300、錢包 150、銀行卡 2650）：`canPay(100)` 是 `null`；`canPay(5000)` 的理由和 `spend { amount: 5000 }` 被拒絕的那一行（「花錢：」之後）相同；指定帳戶（`cash` 付 500）不夠時同理；金額不是正整數、帳戶不認得時同理。
- `majorAmount()` 是 3000；世界包沒有設定時 `null`。
- 查詢不改狀態（呼叫前後事件數相同）。
