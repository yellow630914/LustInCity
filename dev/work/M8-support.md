# M8-support

> 試寫與小重送的結論已寫進來，提示詞是定稿。

- 交給：lic-feature
- 目標：三個既有模組的小擴充：經濟（萃取記欠款、同一筆錢不重複記）、合約（在櫃台要一份、簽約時發卡）、身體（狀態標籤的說明）。
- 設計書出處：06 章 §5.5、§6；04 章 §4、§12；07 章 §2.4；`dev/work/M8-overview.md` §3.6、§4.5、§5、§6；ADR 0042 §2、§4；ADR 0048 §5、§6；`dev/reviews/whitebox-2026-12-22-M8-prompt.md`（結論 4、5；「小重送」）
- 層：題材模組
- 前置：驗收測試（`M8-core` 先寫這一份）
- 可以改的路徑：`engine/src/modules/common/economy/`、`contract/`、`body/index.ts`（只動說明文字）、`engine/tests/`
- 可以用的介面：後續指令 `grant_item { def, ref, from }`、`revoke_item { ref }`；查詢 `core.space.within`、`core.space.find`；`ActionDef.when`；事件的 `source`、`turn`
- 不可以做的事：不改 `spend` 的門檻；不改 `borrow`；不改 `housing`（它自己發住戶卡的做法照舊）；不改世界資料；`desks` 不讀地點標籤（INV-56）；不出現「療程」；不 import 其他模組；不 commit。
- 驗收測試：`engine/tests/pending/M8-support.test.ts`（`M8-core` 寫）

## 1. 經濟

**`owe { to, amount, what, due? }`**，來源 `extraction`、`system`，沒有 `confirm`。

- 只多一筆欠款，**不給錢、不扣錢**。事件 `debt_noted { debt, before? }`，可撤銷。
- `what` 存進既有的 `Debt.note`。`to` 找得到人物就存 id，找不到就存名稱（店家、機構）。`Debt.creditor` 的註解跟著改；顯示用既有的 `personName`，找不到人物時就是原來的字。`relations` 收集的 `leverage` 遇到名稱不能出錯。
- 同一個對方、同一個 `what` 已經有一筆：更正金額，不多一筆。後續指令可以寫 `{ debt: 欠款 id, amount }` 直接更正。
- **`due` 看不懂時不拒絕**：試寫裡 5 次都是「每月 6 號」這種寫法。看得懂的存成日期，看不懂的接在 `what` 後面。
- 還錢用既有的 `repay`，到期提醒照既有的。

**`charge` 多兩個可省略的參數**

- `debt`：這筆錢是還哪一筆欠款。扣款照舊，事件用既有的 `debt_repaid`，欠款一起減少，還完就清掉。錢不夠時不另外產生逾期帳單，欠款照舊（不然同一筆欠兩次），給正文一句「這筆還沒付出來」。
- `once`（**必做**，小重送 10 次有 3 次同一筆送兩次）：同一輪裡**同金額**的只記一次，不管誰先。這一輪已經有同金額的 `spend` 或 `repay`，`charge` 就略過；`charge` 先到，萃取的 `spend` 就拒絕「這一筆已經記過了」。只比對帶 `once` 的那一筆；兩筆同金額的 `spend` 照記，每天的生活費不受影響。`spend` 先到而且滿 ¥3,000 時，會多一行「未記錄」，錢不會錯，可以接受。

**萃取的說明**（定稿；整段都給，不只在有療程時）

- 「錢不夠付的事不要記。」換成下面這段。「借入……萃取不要記」那一句保留，後面補一句「借到現金才算借入。」
- 最前面加一句：「只記主角自己付的錢。同行的人自己掃碼、刷卡付的不記。」

```
已經買了、做了、成立的事，正文寫明還沒付、分期、先欠著或別人先墊的，用 owe 記：to 欠誰（人物 id，或店家、機構的名稱）、amount 還欠多少（總價減掉已經付的，一個數字；分期的手續費與每期多少寫在 what，不加進 amount）、what 為了什麼、due 說好什麼時候還（沒說就省略）。已經在「欠款」裡的同一筆不要再記。用 owe 記了的分期，不要再用 add_expense 記每期的扣款。
```

- 金額的換算例句放進 `AMOUNT_HINT`（`spend`、`earn`、`owe` 共用）：「金額照正文換成數字：『兩千九百八』是 2980、『一萬二』是 12000」。
- **`add_expense` 的說明拿掉「分期」**，改成「主角有了新的固定支出（月費、訂閱、房租）」。小重送有一次欠款照記、每月又扣一次，等於付兩次。

## 2. 合約：`grants`、`desks`

```typescript
interface ContractTemplate { /* 既有 */ grants?: string[] }   // 物品目錄的 id

interface ContractData {
  templates: ContractTemplate[]
  /** 在哪個地點可以要哪一份合約 */
  desks?: { place: string; template: string; label: string; party: string; partyName?: string; subject?: string }[]
}
```

- 簽約：`grants` 每一項送 `grant_item`，`ref` 是合約 id。合約結束：送 `revoke_item`。換約時舊的先收回、新的再發。
- `housing` 的租約不寫 `grants`；兩邊都寫會發兩張卡，`checkData` 對 `kind: 'lease'` 寫了 `grants` 給警告。
- 指令 `ask_contract { template }`：`ui`、`intent`。主角在 `place` 或它底下才可以。只送 `offer_contract`，不簽字。已經有邀約或已經簽了時按鈕不出現。
- 地點動作的按鈕字用 `label`。同一個地點有兩張以上時，每張一個按鈕。

## 3. 身體：說明文字

接在「好了用 remove_status_tag。」後面，沒有新欄位：

```
過一陣子會自己消失的打理（妝、美甲、一次性的髮色）也用 add_status_tag：look 寫看起來的樣子，hours 寫多久退掉（妝當天、美甲約兩週），visible 寫 true。剪短、染髮、疤、刺青這種會一直留著的不用它。
```

## 驗收條件（每一條一個測試）

| # | 做什麼 | 要看到 |
|---|---|---|
| 1 | `owe` 給機構名稱、給人物各一次 | 各一筆欠款，餘額沒變；顯示、還錢、撤銷都正常；籌碼的收集不出錯 |
| 2 | 同一筆再記一次、金額不同 | 還是一筆，金額是新的 |
| 3 | `due: "每月 6 號"` | 照記，沒有日期，說明裡看得到那句 |
| 4 | `charge` 帶 `once` 與萃取 `spend` 同金額，兩種順序；先 `repay` 再 `charge` 同金額 | 都只扣一次。兩筆同金額的 `spend` 都扣；下一輪同金額的照扣 |
| 5 | `charge` 帶 `debt`，付一部分、付完、錢不夠 | 欠款減少、清掉；錢各扣一次；錢不夠時欠款不變、沒有帳單 |
| 6 | 萃取的說明 | 有「只記主角自己付的錢」與 P4；沒有「錢不夠付的事不要記」；`add_expense` 的說明沒有「分期」 |
| 7 | 萃取送 ¥3,000 以上的 `spend`（沒有 `once` 的扣款） | 照舊「未記錄」 |
| 8 | 櫃台要合約 → 簽 → 換約 → 解約 | 只拿到邀約；簽了才有卡；換約只有新的一張；解約收回 |
