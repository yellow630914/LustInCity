# M8-support

> 草稿，等決定後補細節。

- 交給：lic-feature
- 目標：三個既有模組的小擴充：合約（在櫃台要一份、簽約時發卡）、手機（沒有訊號的地點）、身體（打理過的樣子）。
- 設計書出處：06 章 §6；04 章 §4、§12；11 章 §7；07 章 §2.4、§3；`dev/work/M8-overview.md` §4；ADR 0042 §2、§4；ADR 0048 §4
- 層：題材模組
- 前置：D6、D7、D8
- 可以改的路徑：`engine/src/modules/common/contract/`、`phone/`、`body/index.ts`（只動指令說明與萃取說明）、`engine/tests/`
- 可以用的介面：後續指令 `grant_item { def, ref, from }`、`revoke_item { ref }`；查詢 `core.space.within`、`core.space.find`；`ActionDef.when`
- 不可以做的事：不改 `housing`（它自己發住戶卡的做法照舊）；不改世界資料；`desks` 不讀地點標籤（INV-56）；不 import 其他模組；不 commit。
- 驗收測試：`engine/tests/pending/M8-support.test.ts`（`M8-core` 寫）

## 1. 合約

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

## 2. 手機

- `world.modules.phone.noSignal?: string[]`。主角在裡面（含底下的地點）時，`send_message`、`read_messages` 拒絕：「這裡沒有訊號」。
- 主動訊息照常累積（`message_queued`）。未讀的上限照舊。
- 聊天場景進行中走進去：結束聊天。
- 正文與意圖解析多一行「這裡沒有訊號，手機收發不了訊息」，只在那裡才有。

## 3. 身體

`add_status_tag` 的說明與萃取說明加一句：打理過的樣子（新剪的頭髮、染髮、美甲、妝）也用它記，`look` 寫看起來的樣子，`hours` 寫多久後退掉（妝當天、美甲約兩週、髮型約兩個月），`visible` 寫 true。同一種打理再做一次，用同一個名稱取代舊的。沒有新欄位。
