# M7-core

> 草稿（2026-12-22）。`dev/work/M7-overview.md` §8 決定之後才開工；D8 選「不做手動修正」時，§1 整段拿掉，只剩 §2。

- 交給：lic-architect（核心框架）
- 目標：面板的按鈕可以立刻生效、不花一輪（只給改文字紀錄的指令用）；萃取的通則「有指令可以記的事只用指令記」；architecture 與不變式。
- 設計書出處：01 章 §3.3、§4.4、§5；02 章 §2.2.1；`dev/adr/0046-M7新掛點（立刻生效的面板按鈕、一件事只記一處）.md`；`dev/work/M7-overview.md` §2
- 層：核心框架（kernel、pipeline）
- 前置：M6 全部提交。
- 可以改的路徑：
  - `engine/src/kernel/types.ts`、`engine/src/kernel/kernel.ts`
  - `engine/src/pipeline/changes.ts`、`engine/src/pipeline/extract.ts`、`engine/src/index.ts`（匯出）
  - `engine/src/testing/fixtures.ts`（測試模組加一個 `instant` 指令）
  - `engine/tests/`（`M7-core.test.ts` 從 pending 移過來；因為提示詞改字而變的期望）
  - `dev/architecture.md`、`dev/invariants.md`、`dev/adr/0046-…md`（狀態改成採用、補「實作」）
- 不可以做的事：
  - 不寫題材模組與世界包資料；不改 `ui/src/`（新欄位是可選的）。
  - 不讓玩家修正已知事實、人物筆記（同一個掛點之後可以用，M7 不做）。
  - 不改預設提示詞組（`prompts/defaults.ts`），舊玩家的提示詞組不必升級。
- 驗收測試：`engine/tests/pending/M7-core.test.ts`（決定之後再寫，內容見下）；`npm test`、`npm run typecheck` 不變紅；`cd ui && npm run build` 通過。
- 完成時回報：改了哪些檔、測試結果、和這張單不一樣的地方（寫進 ADR 0046 的「實作」）。

## 要做的事

### 1. 立刻生效的按鈕

```typescript
// kernel/types.ts
export interface CommandHandler {
  // …既有欄位
  /**
   * 改紀錄的指令（ADR 0046）：介面的按鈕按下去立刻執行（pipeline 的 runInstant），不排進下一輪、不花一輪、不進判定摘要。
   * resolve 只發自己的事件：不推進時間、不擲骰、不寫事實與鉤子、不送後續指令、不進出場景。
   * 來源要含 ui；不能同時有 judged、confirm、input、scenes（建立 kernel 時檢查）。
   */
  instant?: boolean
}
export interface PanelButtonView {
  // …既有欄位
  /** 按下去立刻生效（指令標了 instant）；沒有時照舊排進下一輪 */
  instant?: true
}
export interface PanelButtonDef {
  // …既有欄位；ask 多一個 value
  /** value：輸入框先填好的字（例：改寫一句話時的原文） */
  ask?: { param: string; label: string; kind?: 'text' | 'number'; placeholder?: string; value?: string }
}

// pipeline/changes.ts
export interface InstantResult {
  ok: boolean
  /** 沒有執行的理由（給人看的一句話，和按鈕灰掉的理由相同） */
  reason?: string
}
/** 執行一個立刻生效的指令（來源 ui）。不是 instant 的指令丟 Error（寫錯程式） */
export function runInstant(s: Session, command: { type: string; params?: Record<string, unknown> }): InstantResult
```

- `Kernel` 建構時檢查上面的限制，違反丟 `KernelError`（和 `input` 的檢查寫在一起）。
- `panelRow`：指令是 `instant` 時按鈕帶 `instant: true`。
- `sceneBlock`：`instant` 的指令、來源是 `ui` 時不受場景模式的指令清單限制。
- `runInstant`：
  - `checkpoint` → `kernel.resolve(ctx, [cmd])`（來源 `ui`，指令 id `i<nextSeq>`）；
  - 有被拒絕 → `rollback`，回傳 `{ ok: false, reason }`（日誌不留 `command_rejected`）；
  - 執行後時間、地點、場景改變了，或 `facts`、`hooks`、`pending` 不是空的 → `rollback`，丟 `Error`（模組寫錯）。
  - 事件的 `turn` 是目前的輪次（和 `undoChange` 相同）；還沒玩任何一輪時（第 0 輪）也可以用。
- 萃取送同一個指令時照舊（`instant` 不影響）。

### 2. 萃取的通則（`pipeline/extract.ts`）

- `eventsSegment.spec` 的 `facts` 說明：「約定、承諾、秘密、人物的處境與打算……」拿掉「秘密、」。
- 指令清單（`cmds`）之後加一行：「上面有指令可以記的事，只用指令記，不再寫進 facts。」沒有任何指令時不寫。
- `NPC_NOTES_SPEC` 不改（「約定、欠債、秘密、衝突」指的是那個人自己的秘密）。
- `maintain.ts` 不改。

### 3. 文件

- `dev/architecture.md`：「面板與排進下一輪」補 `instant` 與 `runInstant`；`PanelButtonView` 一列補欄位；知情過濾那一句（§16 結尾）改成 ADR 0047 的做法。
- `kernel/types.ts` 裡「M2 只留掛點，知情過濾等 M7」改成「知情過濾不用它，見 ADR 0047 §2」。
- `dev/invariants.md`：INV-79、INV-80 移到正式的表。

## 驗收測試要驗的（決定之後寫）

- `instant` 指令配上 `judged`／`confirm`／`input`／`scenes`、或來源沒有 `ui` → 建立 kernel 丟 `KernelError`。
- 面板的按鈕帶 `instant: true`；其他按鈕沒有這個欄位；`ask.value` 照原樣給介面。
- `runInstant`：狀態改了；輪次、時間、地點、正文、紀要、場景都不變；日誌多那個事件、來源 `ui`；存檔讀檔與每個分支重播一致。
- 被拒絕：回傳的理由和按鈕灰掉的理由相同；狀態與日誌和之前完全一樣。
- 測試模組故意在 `resolve` 推進時間 → 丟錯，狀態不變。
- 場景模式限制指令清單時，`instant` 照樣能用；同一個指令從意圖解析來照舊受限制。
- 重生成／重新判定／倒回第 N 輪：第 N 輪之後的手動修改回去，第 N 輪之前的保留。
- 萃取的提示詞：有指令時出現「只用指令記」；`facts` 的說明沒有「秘密」。
