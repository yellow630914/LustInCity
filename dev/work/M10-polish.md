# M10-polish

> 草稿。不需要使用者決定；可以在 M9 期間穿插做。

- 交給：lic-feature（1–8、10）、lic-architect（9 只改清單旗標時也可以一起交給 lic-feature）、lic-ui（11，併進 `M10-ui` C）
- 目標：修掉十件確認過還在的小事，每件附一個會重現的測試。
- 設計書出處：`M10-overview.md` §9.2；各報告（來源欄）
- 層：題材模組
- 前置：M9 沒有正在改同一個模組
- 可以改的路徑：`engine/src/modules/common/{body,economy,treatment,courses,inventory,phone,contract}/`、`engine/tests/M10-polish.test.ts`
- 不可以做的事：不改指令名稱與事件格式（只能加欄位）；舊存檔重播結果不變；不順手重構；不 commit。
- 驗收測試：每件一個 `it`，改之前失敗、改之後通過；全套測試與 typecheck 過。

| # | 位置 | 怎麼改 |
|---|---|---|
| 1 | `body/index.ts` 的四處、`courses/present.ts` 兩處、`treatment/present.ts` 兩處 | 給 AI 的字把「她」改成「主角」。試寫定稿的句子只換這個字。核心的三處（`maintain.ts`、`time.ts`、`defaults.ts`）是例句，由架構師決定改不改 |
| 2 | `treatment/commands.ts` 的 `record_treatment` | 帳戶不夠付時不加 `paid`，也不送 `charge`。先用 `economy.canPay` 問 |
| 3 | `economy` 的 `bill_overdue` | 加 `undo`：那張帳單拿掉（ADR 0050 後果） |
| 4 | `economy/index.ts` 的逾期鉤子 | 改成「催款的人可能會找上門」；`housing` 的租約逾期自己補「房東」 |
| 5 | `body` 的 `record_sleep` 撤銷、`add_status_tag` | 撤銷時一起還原「精疲力盡」；精力被上限削到 0 時照常觸發 |
| 6 | `inventory/commands.ts` 的 `give_item` | 同名兩個以上時拒絕，請 AI 寫 id（比照 `relations`） |
| 7 | `economy` 的 `spentText`、`earnedText` | 從一個帳戶付時帶帳戶名稱；拆好幾個帳戶付時寫「分三個帳戶付」。先看有沒有測試比對這一句 |
| 8 | `phone/present.ts` 的 `phone.contact` | 補一句「店家為了開票、送貨、會員問號碼不算」 |
| 9 | `contract/commands.ts` 的 `ask_contract` | `unlisted: ['intent']`，用法跟著 `deskLine` 一起出現 |
| 10 | `economy` 的 `alreadyCharged` | 拒絕的事件放代號（例：`code: 'already_charged'`、金額），不再比對中文；沒有代號的舊事件照舊比對 |

第 8 件是提示詞，改完在 `M10-longrun` 順便看，不另外跑真 AI。
