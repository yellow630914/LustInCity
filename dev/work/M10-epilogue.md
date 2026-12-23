# M10-epilogue

> 草稿，等使用者決定（D9）與 `M10-prompt` T5。

- 交給：lic-architect
- 目標：「寫尾聲」：照這一局的現況與經過寫一篇文章，不改遊戲的任何東西。
- 設計書出處：14 章 §6（以 ADR 0058 §2 為準）；`M10-overview.md` §7
- 層：核心（`modules/core/epilogue.ts`、`pipeline/epilogue.ts`）
- 前置：無
- 可以改的路徑：上面兩個檔、`engine/src/modules/core/index.ts`、`engine/src/index.ts`、`engine/tests/M10-epilogue.test.ts`、`dev/architecture.md`、`dev/invariants.md`
- 不可以做的事：不做成一輪；不跑萃取、tick、整理記憶；不把尾聲放進正文、記憶或任何提示詞；不打分、不列軸線；不 commit。

## 介面

```typescript
interface Epilogue { id: string; turn: number; time: GameTime; note: string; text: string }

/** 提示詞（給檢視與測試）：任務 narration；狀態區、全部章節摘要、有效的事實、有筆記的人（最多 20）、經歷、最近正文 3 輪、E1 */
epiloguePrompt(s: Session, note?: string): ComposedPrompt
/** 寫一篇並存起來；失敗、空白、按停止時丟出原因，狀態不變 */
writeEpilogue(s: Session, opts?: { note?: string; signal?: AbortSignal; onText?: (t: string) => void }): Promise<Epilogue>
```

- 核心模組 `core.epilogue`：狀態 `{ items: Epilogue[] }`；指令 `delete_epilogue { id }`（`ui`、`instant`）。寫入用自己的事件，標 `manual`，倒回與切換版本不影響（和玩家直接改資料同一套，ADR 0046）。
- 別的模組的資料透過狀態區片段（任務 `narration`）與 `ctx.query` 拿；沒有載入的略過。經歷用既有查詢，沒有就加一個。
- 進行中的一輪（`playTurn` 的鎖）時拒絕。

## 要測的

- 寫完：時間、紀要、事實、記憶、其他模組的狀態逐位元相同；下一輪的提示詞一字不差（INV-113）。
- 失敗、按停止、空白回應：沒有存任何東西。
- 倒回、切換版本、存讀檔之後文章還在；刪得掉。
