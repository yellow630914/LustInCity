# M7-phone

- 交給：lic-feature
- 目標：玩家移除過的人不出現在手機裡：聯絡人、訊息面板、未讀、給 AI 的通訊錄、主動傳訊息。資料都留著，恢復之後照樣在。
- 設計書出處：11 章 §1、§3（訊息）；`dev/adr/0046-玩家直接改資料（立刻生效、不退回、移除人物）.md` §4；介面說明 `dev/work/M7-core.md` §1
- 層：題材模組（改既有的 `phone`）
- 前置：`M7-core`（已完成）。可以和 `M7-relations`、`M7-ui`、`M7-world-ui` 同時做。
- 可以改的路徑：`engine/src/modules/common/phone/**`；`engine/tests/M6-phone*.test.ts`（預期不用改；變紅先看是不是改錯了）
- 可以用的介面：查詢 `core.people.active (id) → boolean`、`core.people.label (id) → string | undefined`
- 不可以做的事：
  - 不刪資料：聯絡人、往來（`log`）、未讀（`inbox`）的狀態不因移除而改，也不訂閱 `npc_dismissed`。
  - 不改 reducer 與事件。既有的「撤銷新人物時清掉」（`npc_removed`）照舊。
  - 不改別的模組。不 commit。
- 驗收測試：`engine/tests/pending/M7-phone.test.ts` 全部通過；`npx vitest run tests/M6-phone.test.ts tests/layers.test.ts` 與 `npm run typecheck` 通過。
- 完成時回報：改了哪些檔、測試結果。

## 要做的事

1. `logic.ts` 加兩個讀取的入口，其他檔改用它們：

   ```typescript
   /** 還在故事裡的聯絡人（玩家移除過的不列；資料留著，恢復後照樣在） */
   export const contactsOf = (ctx: ModuleContext): string[]
   /** 還在故事裡的人傳來的未讀 */
   export const inboxAll = (ctx: ModuleContext): PhoneInboxEntry[]
   ```

   `unreadOf`、`inboxOf` 從 `inboxAll` 算。查 `core.people.active` 沒有值時（測試裡沒有那個查詢）當成還在。
2. 改用它們的地方：`logic.ts` 的 `findContact`；`present.ts` 的 `unreadFrom`、通訊錄片段、未讀片段、訊息面板（清單、排序、角標、`when`）、人物框的面板；`ticks.ts` 的主動傳訊息；`commands.ts` 沒給對象時的「看訊息」（取第一則未讀）；`index.ts` 的查詢 `phone.contacts`、`phone.isContact`、`phone.unread`。
   - `commands.ts` 的「已經在聯絡人裡」照舊看狀態，不用改。
   - 人物框的面板：移除過的人介面不會打開，照新的入口寫就好。
3. `findContact` 找不到人時會把參數原文放進理由。參數是移除過的人的 id 時，原文就是 id，會被玩家看到。先用 `core.people.label` 查名字，查不到才用原文。
4. 正在聊天時不能移除對方（核心擋），不用處理「聊到一半不見」。已經排進下一輪的「傳訊息」，按下之後才移除對方：那個指令照平常的方式被拒絕，那一輪照常跑。
