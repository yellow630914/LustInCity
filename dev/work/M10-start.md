# M10-start

> 已決定（使用者 2026-12-23：D7、D8 照建議）。

- 交給：lic-architect
- 目標：開局的勾選項目多三個欄位（劇本、連帶勾選、開場）與一種數字欄；第一段正文看得到開場。
- 設計書出處：15 章 §1–§3、§4.8（以 ADR 0057 為準）；`M10-overview.md` §6
- 層：核心
- 前置：無（和 M10a 可並行；`M10-start-data` 要等 `M10-director` 的 `seeds`）
- 可以改的路徑：`engine/src/world/{types,start,pack}.ts`、`engine/src/core/{types,state}.ts`、`engine/src/pipeline/{session,narrate}.ts`、`engine/tests/`、`dev/architecture.md` §32、`dev/invariants.md`
- 不可以做的事：不動 kernel；核心不出現「學生」「劇本名」「銀行卡」；不做難度、點數、鎖定欄位；不 commit。
- 驗收測試：`engine/tests/M10-start.test.ts`（自己寫）；另外寫 `M10-start-data`、`M10-director`、`M10-intimacy` 的 pending 測試

## 介面

```typescript
interface StartOption {              // 既有欄位之外
  scenario?: { pitch: string }       // 是劇本；介面畫成卡片
  includes?: string[]                // 選了它就等於也勾了這些（要排在它前面）
  opening?: string                   // 給第一段正文的一兩句
}
interface StartDef {                 // 既有欄位之外
  opening?: string
  /** 開局可以改的數字；寫到 start.modules[module][list] 裡 id 那一筆的 key */
  numbers?: { id: string; label: string; module: string; list: string; item: string; key: string; min: number; max: number }[]
}

applyStart(world, chosen, extra?: { opening?: string; numbers?: Record<string, number> }): StartDef
interface GameState { opening?: string }
```

- `chosen` 裡有兩個以上的劇本時只套用排在前面的那個，其餘略過（INV-111）。`includes` 先展開，再照 `options` 的順序疊；`needs` 的規則照舊。
- 玩家自己的 `opening` 取代劇本的。空白視為沒寫。
- `numbers` 不是有限數字、超出範圍、對不到那一筆：略過，不丟錯。
- `newGameFromWorld` 把 `start.opening` 存進狀態；`narrationPrompt` 在還沒有任何紀要時多一段「開場」（放在「玩家這一輪的行動」前面），文字：`故事從這裡開始：{opening}`。意圖解析、萃取不送。
- 世界包檢查：`includes` 對不到、排在後面、`scenario` 沒有 `pitch` → 回報並略過那個欄位。

## 要測的

- 什麼都沒選：`applyStart` 回傳原本的 `start`，第一輪的提示詞一字不差（INV-110）。
- 窮學生的樣子：`includes` 兩個、自己的資料疊在最後、選修照挑。
- 兩個劇本只套一個；`includes` 指到不存在的不丟錯。
- 開場：第一輪有、第二輪沒有、第一輪重生成還在、存讀檔後還在。
- 數字：正常、超界、對不到。
