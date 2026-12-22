# M8-support

> 草稿，等 `M8-prompt` 的 T1 後補細節。

- 交給：lic-feature
- 目標：三個既有模組的小擴充：經濟（萃取記欠款）、合約（在櫃台要一份、簽約時發卡）、身體（狀態標籤的說明）。
- 設計書出處：06 章 §5.5、§6；04 章 §4、§12；07 章 §2.4；`dev/work/M8-overview.md` §3.6、§4.5、§5、§6；ADR 0042 §2、§4；ADR 0048 §4、§6
- 層：題材模組
- 前置：`M8-prompt` 的 T1（欠款記得對不對）
- 可以改的路徑：`engine/src/modules/common/economy/`、`contract/`、`body/index.ts`（只動說明文字）、`engine/tests/`
- 可以用的介面：後續指令 `grant_item { def, ref, from }`、`revoke_item { ref }`；查詢 `core.space.within`、`core.space.find`；`ActionDef.when`
- 不可以做的事：不改 `spend` 的門檻與規則；不改 `borrow`；不改 `housing`（它自己發住戶卡的做法照舊）；不改世界資料；`desks` 不讀地點標籤（INV-56）；不 import 其他模組；不 commit。
- 驗收測試：`engine/tests/pending/M8-support.test.ts`（`M8-core` 寫）

## 1. 經濟：`owe`

`owe { to, amount, what, due? }`，來源只有 `extraction`，沒有 `confirm`。

- 只多一筆欠款，**不給錢、不扣錢**。事件 `debt_noted { debt }`，可撤銷。
- `to` 找得到人物就存 id，找不到就存名稱（店家、機構）。`Debt.creditor` 的註解與說明跟著改；顯示用既有的 `personName`，找不到人物時就是原來的字。
- 同一個對方、同一個 `what` 已經有一筆：當成更正金額，不多一筆。
- 之後還錢用既有的 `repay`（介面、玩家的話）。到期提醒照既有的。
- 查 `relations` 收集的 `leverage`：對方是名稱時不能出錯。
- 萃取說明：把「錢不夠付的事不要記。」換成 `M8-prompt` P3 最後一段的意思。「借入是重大決定、不要記」那一句保留，補半句：借到現金才算借入。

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

`add_status_tag` 的萃取說明加一句：過一陣子會自己消失的打理（妝、美甲、一次性的髮色）也用它，`look` 寫看起來的樣子，`hours` 寫多久退掉（妝當天、美甲約兩週），`visible` 寫 true。剪短、染髮、疤、刺青這種會一直留著的不用它。沒有新欄位。
