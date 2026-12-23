# M10-choice

> 已決定（使用者 2026-12-23）。**已完成**：做出來的以 `dev/architecture.md` §38 為準。
>
> 和下面不同的：
> - `turn_started` 多 `sent?`（玩家當初送的，問過才有），重新判定從它重來，先前挑的不會留在參數裡。
> - 多改 `kernel/kernel.ts`：`Kernel.choice`；沒有挑過的在執行時再擋一次（問的時候不用問、執行時變成要問）。
> - 同一輪第二個要問的：同一種指令只有警告；別種的另外告訴正文這一輪還沒有輪到。
> - `npm run play` 在 `engine/scripts/play.ts`。

- 交給：lic-architect
- 目標：一個指令可以在執行前請玩家挑「怎麼做」：畫面停在正文之前，挑完同一輪接著寫。另外加一個很小的東西：萃取送的指令可以標「先執行」。
- 設計書出處：17 章 §2.2；01 章 §3.6、§4；ADR 0056 §2；`M10-overview.md` §4.2
- 層：核心（kernel 的型別、pipeline）
- 前置：無。和 `M9-core` 都改 `kernel/types.ts` 與 `pipeline/turn.ts`，不能同時做
- 可以改的路徑：`engine/src/core/types.ts`、`engine/src/kernel/types.ts`、`engine/src/pipeline/{choice.ts（新）,turn.ts,bookkeep.ts}`、`engine/src/index.ts`、`engine/src/cli/`（`npm run play`）、`engine/tests/M10-choice.test.ts`、`dev/architecture.md`、`dev/invariants.md`
- 不可以做的事：核心不出現「親密」「價錢」；沒有指令用到 `choose` 時，三種提示詞、事件與存檔和現在一字不差；不改確認卡（`confirm`）的行為；不 commit。
- 驗收測試：自己寫 `M10-choice.test.ts`；另外寫 `M10-intimacy` 的 pending 測試

## 介面

```typescript
// CommandHandler 多一個
/** 執行前請玩家挑一種做法。null＝不用問。唯讀。只問 ui 與 intent 送的 */
choose?(ctx: ModuleContext, cmd: Command): ChoiceDraft | null

interface ChoiceDraft {
  title: string
  text?: string
  options: { id: string; label: string; hint?: string; params: Record<string, unknown> }[]   // 挑了就併進指令的參數
  preset?: string                                                                            // 先標好哪一個
  field?: { param: string; label: string; hint?: string; value?: number }                    // 一格可以改的數字，可以沒有；空白＝拿掉這個參數
  none: { label: string; note: string }                                                      // 「先不要」與寫給正文的一句
}
/**
 * 萃取送的一批指令裡，標了的先執行（其餘順序不變）：這個指令說「這件事成了，由引擎記」，同一批裡別的模組的指令才知道不要再記一次。
 * 只影響萃取；extraction_parsed 存的順序照原本的
 */
early?: true
// Command 多一個（和 ask 一樣由管線寫，AI 送的不算）
chosen?: true
// TurnCallbacks 多一個
onChoice?: (draft: ChoiceDraft) => Promise<{ option: string; field?: number } | null>        // null＝先不要
// TurnStage 多一個 'choice'
```

## 規則

1. 時間點：意圖解析之後、寫 `intent_parsed` 之前；介面送的在寫 `turn_started` 之前。挑完把參數併進指令、標 `chosen`，才寫進事件。所以重播、重生成正文、切換版本都不再問；重新判定重新解析玩家的話，會再問一次。
2. 挑了「先不要」：拿掉那個指令，`none.note` 放進判定摘要的「沒有發生的行動」。這一輪的其他指令照做，正文照一般寫。
3. 沒有給 `onChoice`（測試、腳本）：當成「先不要」，另外記一條警告。
4. 等玩家挑的時候按停止：和別的階段一樣，整輪還原。
5. 一輪最多問一次；同一輪第二個要問的指令直接拿掉，記一條警告。
6. `choose` 丟錯：當成「先不要」，記進除錯紀錄。
7. `npm run play`：印出選項，打數字。
8. `early`：`pipeline/bookkeep.ts` 組那一批指令時，地點之後、其餘之前。只排萃取寫的，不排引擎自己加的（地點、時間）。

## 要測的

- 挑了選項：同一輪就執行，參數有併進去；AI 自己在參數裡寫 `chosen` 沒有用。
- 先不要：指令沒有執行，判定摘要有那一句，正文照寫，其他指令照做。
- `preset` 不在選項裡：當作沒有。數字格改過、清空、不是數字。
- 重生成、切換版本、存讀檔、從根重播不再問；重新判定會問。
- 停止：狀態逐位元還原。沒有 `onChoice`：不執行。
- `early`：排在前面執行、其餘順序不變、兩個都標時照原本的先後；重播一致。
- 沒有模組用到：和現在一字不差。
