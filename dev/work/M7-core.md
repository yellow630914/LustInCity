# M7-core

> 草稿（2026-12-22 依使用者的決定改寫：手動修改不退回）。開工時機看 `dev/work/M7-overview.md` §7。

- 交給：lic-architect（核心框架）
- 目標：面板的按鈕可以立刻生效、不花一輪；玩家手動改過的資料在重生成、重新判定、切換版本、倒回之後都還在；萃取的通則「有指令可以記的事只用指令記」；引用不存在的人物時不露出 id；architecture 與不變式。
- 設計書出處：01 章 §3.3、§4.4、§5.2、§5.3；02 章 §2.2.1；`dev/adr/0046-M7新掛點（立刻生效的面板按鈕、一件事只記一處）.md`；`dev/work/M7-overview.md` §2
- 層：核心框架（core、kernel、pipeline、modules/core），加上 `housing` 一行
- 前置：M6 全部提交。
- 可以改的路徑：
  - `engine/src/core/types.ts`（`GameEvent.manual`）、`engine/src/kernel/types.ts`、`engine/src/kernel/kernel.ts`
  - `engine/src/pipeline/timeline.ts`、`engine/src/pipeline/turn.ts`（只動 `marksOf`）
  - `engine/src/pipeline/changes.ts`、`engine/src/pipeline/extract.ts`、`engine/src/index.ts`（匯出）
  - `engine/src/modules/core/people.ts`（只動查詢 `label`）、`engine/src/modules/common/housing/index.ts`（只動房東的名字那一行）
  - `engine/src/testing/fixtures.ts`（測試模組加 `instant` 指令：新增／改寫、刪除）
  - `engine/tests/`（`M7-core.test.ts` 從 pending 移過來；因為提示詞改字而變的期望）
  - `dev/architecture.md`、`dev/invariants.md`、`dev/adr/0046-…md`（狀態改成採用、補「實作」）
- 不可以做的事：
  - 不寫題材模組與世界包資料；不改 `ui/src/`（新欄位是可選的）。
  - 不加已知事實、人物筆記、關係數值、人物資料的手動修改（選項在 `dev/work/M7-overview.md` §8.2，使用者還沒決定）。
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
   * 玩家直接改資料的指令（ADR 0046）：介面的按鈕按下去立刻執行（pipeline 的 runInstant），不排進下一輪、不花一輪、不進判定摘要。
   * resolve 只發自己的事件：不推進時間、不擲骰、不寫事實與鉤子、不送後續指令、不進出場景。
   * 來源要含 ui；不能同時有 judged、confirm、input、scenes（建立 kernel 時檢查）。
   * runInstant 執行時的事件標 manual，會套到每個分支（重生成、切換版本都不退回），所以事件與 reducer 要做到：
   * 寫改完的值，不寫增量；新增與修改的 payload 帶改完的整條，對象不在時用它補上；刪除時對象不在就什麼都不做；
   * 對象的 id 用事件序號產生；要記輪次或時間時，取事件的與狀態現在的較早那個。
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

// core/types.ts
export interface GameEvent {
  // …既有欄位
  /** 玩家手動改資料的事件（runInstant）：不屬於某一個分支，每個分支的歷史都包含它（ADR 0046 §2）。舊存檔沒有這個欄位 */
  manual?: true
}

// kernel/types.ts
export interface ChangeLine {
  // …既有欄位
  /** 玩家手動改的（介面標「你改的」） */
  manual?: true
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
- 萃取送同一個指令時照舊（`instant` 不影響，事件不標 `manual`）。

### 2. 手動修改不退回（ADR 0046 §2）

改的地方都很小；在暫存目錄的複本試做過，既有測試不受影響（一檔要讀 `ui/` 的沒跑到）。

- `Cause` 多 `manual?: true`；`emit` 時寫進事件。`runInstant` 執行的指令（指令是 `instant` 而且來源是 `ui`）帶它；訂閱 `manual` 事件產生的事件也帶。
- `lineageOf`：`manual` 的事件只看 `e.seq <= upto`，不看分支。
- `forkAt`：`moveTo` 到新分支的**最後一個事件**（`lineageOf(…).at(-1)`），不是分出點，這樣分出點之後的手動修改才會套上。
- `rememberSnapshot`：最後一個事件是 `manual` 時不存快照（那個序號每個分支都有，存了會拿錯狀態）。
- `marksOf`：`beforeSeq` 跳過 `manual` 的事件，取前一個不是 `manual` 的；沒有就是根。
- `changeLines`：`manual` 的事件那一行帶 `manual: true`，不能撤銷。它們的 `turn` 是改的時候的輪次，所以重生成那一輪之後，「本輪狀態變化」仍然列著玩家改過的。
- `Timeline.version` 不變；`undoChange` 不變。

### 3. 引用不存在的人物

世界包刪掉一個人物之後，偶遇的文字會寫出「是 23F 的resident_xu」、租約的對方會是「manager_gu」，而且會送進正文的提示詞（2026-12-22 用現在的程式試出來的）。

- 查詢 `core.people.label`：存檔與世界包都沒有這個人時回傳 `undefined`（現在回傳 id 本身）。偶遇本來就寫了「沒有這個人就不抽這一條」，只是因為這裡永遠有值而沒生效。
- `housing`：找不到房東的名字時用「房東」（既有的 `DEFAULT_LANDLORD`），不用 id。
- 其他模組讀 `label` 時本來就有退路，不用改；逐一看過再確認。

### 4. 萃取的通則（`pipeline/extract.ts`）

- `eventsSegment.spec` 的 `facts` 說明：「約定、承諾、秘密、人物的處境與打算……」拿掉「秘密、」。
- 指令清單（`cmds`）之後加一行：「上面有指令可以記的事，只用指令記，不再寫進 facts。」沒有任何指令時不寫。
- `NPC_NOTES_SPEC` 不改（「約定、欠債、秘密、衝突」指的是那個人自己的秘密）。
- `maintain.ts` 不改。

### 5. 文件

- `dev/architecture.md`：時間線一節補「手動修改的事件屬於每個分支」；「面板與排進下一輪」補 `instant` 與 `runInstant`；`PanelButtonView` 一列補欄位；知情過濾那一句（§16 結尾）改成 ADR 0047 的做法。
- `kernel/types.ts` 裡「M2 只留掛點，知情過濾等 M7」改成「知情過濾不用它，見 ADR 0047 §2」。
- `dev/invariants.md`：INV-79、INV-80、INV-85 移到正式的表；INV-60（倒回）補「加上玩家手動改過的」。

## 驗收測試要驗的（決定之後寫）

- `instant` 指令配上 `judged`／`confirm`／`input`／`scenes`、或來源沒有 `ui` → 建立 kernel 丟 `KernelError`。
- 面板的按鈕帶 `instant: true`；其他按鈕沒有這個欄位；`ask.value` 照原樣給介面。
- `runInstant`：狀態改了；輪次、時間、地點、正文、紀要、場景都不變；日誌多那個事件、來源 `ui`；存檔讀檔與每個分支重播一致。
- 被拒絕：回傳的理由和按鈕灰掉的理由相同；狀態與日誌和之前完全一樣。
- 測試模組故意在 `resolve` 推進時間 → 丟錯，狀態不變。
- 場景模式限制指令清單時，`instant` 照樣能用；同一個指令從意圖解析來照舊受限制。
- 手動修改不退回（測試模組：一輪記一條、玩家改寫、玩家新增、玩家刪除）：
  - 重生成：改過的、新增的都在；正文的提示詞看得到改過的內容；這一輪才記下的那一條，照玩家改完的樣子留著。
  - 重新判定、切回舊的版本、回到這一輪之前：同樣都在。倒回之後再玩一輪也在。
  - 改過之後 AI 又更新同一條：以 AI 的為準；切回 AI 還沒更新的版本時，是玩家改的那個值。
  - 刪掉的：切到別的版本也不在；對象本來就不在時不丟錯。
  - 版本清單在每一步都和沒有手動修改時一樣（重新判定之後仍列得出舊版本）。
  - 每一步之後，每個分支從根重播、用快照重播、目前的狀態三者相同，包括「手動修改剛好在一輪開始之前」「第 0 輪就改」「在兩個分支之間來回切換之後再玩」。
  - 存檔讀檔之後以上照樣成立；沒有 `manual` 事件的舊存檔行為不變。
- 重生成不重擲：手動修改之後重生成，判定摘要和原本相同。
- 人物不存在：偶遇不抽那一條；租約的對方是「房東」；逐一拿掉內建的每一個人物，玩兩輪，提示詞裡沒有那個人的 id（測試自己從世界包讀人物清單，不寫死 id）。
- 萃取的提示詞：有指令時出現「只用指令記」；`facts` 的說明沒有「秘密」。
