# M2-entity-ui

- 交給：lic-ui
- 目標：人物對話框改顯示「人物事實」（取代原本的筆記）：依重要度排，標出第幾天；被取代或合併掉的收起來；形象圖的性格描述改用最重要的事實。
- 設計書出處：02 章 §2.4；12 章（人物檔案的呈現）；`dev/adr/0010-記憶的儲存與向量檢索.md`
- 層：介面
- 前置：`dev/work/M2-entity.md`（**那張單拿掉了 `NpcState.notes`，ui 的 build 會失敗**，這張修好，兩張一起提交）
- 引擎做完時 ui 的型別錯誤（`vue-tsc`，2026-12-16 M2-entity 完成時實測，只有這兩個）：
  - `src/components/dialogs/CharacterDialog.vue(41,15)`：`Property 'notes' does not exist on type 'NpcState'.`
  - `src/stores/game.ts(279,24)`：`Property 'notes' does not exist on type 'NpcState'.`
- 修訂（2026-12-16，M2-entity 實作後，ADR 0024）：事實的文字長度與整理後的條數是寫在提示詞的要求，程式不截（只有 200 字的安全網），所以介面要能顯示 40 字以上的事實、也可能有超過 6 條整理過的事實；萃取劇本的人物加 `"role":"present"`（在場才記「最後出現的時間」，第二輪的萃取 prompt 也才看得到事實 id），`replaces` 填實測的 `f8`。
- 可以改的路徑：
  - `ui/src/components/dialogs/CharacterDialog.vue`、`ui/src/stores/game.ts`（只改 `npcSubject`）
  - `ui/tests/e2e/people.spec.ts`（新檔，寫下面的 UI 驗收步驟）
- 可以用的介面（engine，以 `@engine/*` 引用）：
  - `engine/src/core/state.ts`：

    ```typescript
    interface NpcFact {
      id: string            // f + 事件序號；整理產生的是 f + 序號 + _n；舊存檔轉過來的是 fo1、fo2…（只在同一個人之內唯一）
      text: string          // 提示詞要求 40 字內，但程式不截（安全網 200 字）：介面要能換行
      turn: number
      time?: GameTime       // 舊存檔轉過來的沒有
      importance: number    // 1–5
      supersededBy?: string // 被哪一條取代或整理掉；有值就是「已失效」
      mergedFrom?: string[] // 整理產生的（AI 整理的條數不限，通常 6 條以內）
    }
    // NpcState：facts: NpcFact[]（取代 notes）、lastSeenTurn?: number、lastSeenTime?: GameTime（最後一次在場；只被提到的人沒有）
    ```

  - `@engine/modules/core/people` 的 `activeFacts(npc)`：有效的事實（沒有 `supersededBy` 的，依產生的順序）。介面要「有效」時用它，不自己寫條件（排序照下面寫的自己排）。
  - 本輪變化的一行（引擎寫好的句子）：`周以寧：已經和房東談好月底退租（取代：下個月要搬去濱江金融區附近）`；整理（`npc_facts_merged`）不進本輪變化。

  - `@engine/world/calendar` 的 `formatDay(calendar, time)`：「第 N 天」或曆法的日期；`formatWorldTime` 同檔（RecordsDialog 就是這樣引用，`calendar` 用 `game.view?.world.calendar`）。
  - 舊存檔讀進來時引擎已經把 `notes` 轉成 `facts`，介面不用處理。
- 不可以做的事：
  - 不在介面改事實、不自己算「有效」以外的規則（排序照下面寫的）；不改 `engine/`、不 commit。
  - 不顯示事實的 id（給 AI 用的）。

## 要做的事

1. **`CharacterDialog.vue`**
   - `info` 的 `notes` 換成 `facts`：
     - `active` = `n.facts.filter(f => !f.supersededBy)`，依重要度高到低、輪次新到舊。
     - `past` = 有 `supersededBy` 的，依輪次新到舊。
   - 主角那一筆：`facts: []`。
   - 呈現（取代原本的「記下的事」清單）：標題改成「記得的事」，清單 `data-testid="npc-facts"`；每條一行（`data-testid="npc-fact"`）：
     - 左邊重要度：4、5 用強調色的小圓點（4 一個、5 兩個），其他不畫。
     - 文字；後面淡色小字 `formatDay(calendar, time)`（沒有 `time` 就不寫）；`mergedFrom` 有值時加淡色「（整理過）」。
   - `past.length` 時加 `<details data-testid="npc-facts-past">`，`<summary>` 是「已經不成立的（n）」，裡面每條刪除線、淡色。
   - 「最後出現」：有 `lastSeenTime` 時顯示 `formatWorldTime`，否則照舊用輪次。
2. **`game.ts` 的 `npcSubject`**：`personality` 改成有效事實依重要度高到低取前 3 條的文字，用「；」連起來。
3. `npm run build` 通過；原有的 e2e 全部通過。

## 驗收測試

- `cd ui && npm run build` 通過。
- 下面的 UI 驗收步驟寫成 `ui/tests/e2e/people.spec.ts`，`npm run e2e:ui` 全部通過（截圖附在回報）。

## UI 驗收步驟（Playwright，e2e 測試模式）

開局用 `startGame(page)`（開局在老小區合租房，室友周以寧在場）、送出用 `sendTurn(page, 文字)`、劇本用 `useScript(page, 劇本)`、存讀檔用 `saveAndReload(page)`（都在 `ui/tests/e2e/fixtures.ts`）。人物對話框從回合紀要的「#周以寧」chip 打開（或狀態欄的人物名稱，照現在的入口）。

萃取劇本（`npcNotes` 的寫法以 M1-entities、M2-entity 之後的萃取格式為準；下面用 id）：

```typescript
const script = {
  intent: ['{"commands":[]}'],
  narration: ['（正文）'],
  extraction: [
    '{"narrativeLine":"周以寧說她下個月要搬走","characters":[{"id":"roommate_zhou","name":"周以寧","role":"present"}],"npcNotes":[{"id":"roommate_zhou","name":"周以寧","note":"下個月要搬去濱江金融區附近","importance":4},{"id":"roommate_zhou","name":"周以寧","note":"喜歡半夜敷面膜追劇","importance":1}],"facts":[]}',
    '{"narrativeLine":"周以寧說房東同意她提早退租","characters":[{"id":"roommate_zhou","name":"周以寧","role":"present"}],"npcNotes":[{"id":"roommate_zhou","name":"周以寧","note":"已經和房東談好月底退租","importance":4,"replaces":"f8"}],"facts":[]}',
  ],
}
```

（`f8` 是引擎用同樣的劇本、`WORLD_DEF.modules` + `FIXTURE_MODULES`、開局在老小區合租房實測的第一條事實的 id（第二條是 `f9`，第二輪的新事實是 `f18`）。id 是 `'f' + 事件序號`，開局流程不同時可能不一樣：步驟 2 之後先確認 `state.npcs.roommate_zhou.facts[0].id`，不是 `f8` 就把實際的 id 寫進劇本；或第二輪改成不帶 `replaces` 的版本，步驟 4 改驗「兩條都在、依重要度排」。）

1. `useScript(page, script)` → `startGame(page)` → `sendTurn(page, '和周以寧聊天')`。
2. 打開周以寧的人物對話框：「記得的事」有兩條，第一條是「下個月要搬去濱江金融區附近」（重要度 4，有一個強調色圓點），第二條是「喜歡半夜敷面膜追劇」；兩條後面都有「第 1 天」（或曆法的日期）。截圖。
3. 關掉對話框，`sendTurn(page, '問她退租的事')`。
4. 再打開周以寧的人物對話框：「記得的事」第一條是「已經和房東談好月底退租」；「已經不成立的（1）」展開後是「下個月要搬去濱江金融區附近」（刪除線）。
5. `saveAndReload(page)` → 人物對話框的內容和步驟 4 一樣。
6. 手機寬度：事實清單換行、不溢出。截圖。

## 完成時回報

改了哪些檔、build 與 e2e 結果、步驟 2、6 的截圖、引擎介面和工單不一致的地方。
