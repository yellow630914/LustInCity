# M7-ui

- 交給：lic-ui
- 目標：遊戲畫面裡的「編輯」：已知事實、人物（名字、年齡、描述、稱呼、筆記、關係、移除與恢復）。平常畫面和現在一樣，只多一個不顯眼的入口。
- 設計書出處：`dev/adr/0046-玩家直接改資料（立刻生效、不退回、移除人物）.md`；指令、理由與介面函式在 `dev/work/M7-core.md` §2；`dev/work/M7-overview.md` §2–§4；`ui/README.md`
- 層：介面
- 前置：`M7-core`（已完成）。可以和 `M7-relations`、`M7-phone`、`M7-world-ui` 同時做。關係面板按鈕的 e2e 要等 `M7-relations` 提交；其他先做。
- 可以改的路徑：
  - `ui/src/stores/game.ts`
  - `ui/src/components/game/{StatusPanel,PanelSections,ChangesPanel,StoryEntry}.vue`、`ui/src/components/dialogs/CharacterDialog.vue`；共用的小元件可以新增在 `ui/src/components/ui/`
  - `ui/tests/e2e/edit.spec.ts`（新）、`life.spec.ts`、`life-ai.spec.ts`（只改「籌碼」那幾條）
  - `ui/README.md`
- 可以用的介面：`runInstant`、`factsStateOf`、`activeFactRecords`、`personActive`、`PanelButtonView.instant`、`ask.value`、`ChangeLine.manual`
- 不可以做的事：
  - 不改 `engine/`；`ui/src/views/WorldView.vue` 與 `ui/src/stores/world.ts` 是 `M7-world-ui` 的。
  - 規則不寫在元件：能不能改、為什麼不能，一律用引擎回傳的理由。輸入框的 `min`、`maxlength` 只是方便。
  - 文字不得出現反面的年齡字眼。
  - 編輯不另開畫面、不進輸入框上方的小標籤、不影響正文的輸入。
  - 不 commit。
- 驗收：`npm run build` 通過；`npm run e2e:ui` 全綠（含新的 `edit.spec.ts`，桌機與手機）；手機版截圖。和 `M7-world-ui` 同時跑時用不同的 `LIC_E2E_PORT`。
- 完成時回報：改了哪些檔、e2e 結果、截圖路徑、需要引擎改的事。

## 1. store（`stores/game.ts`）

```typescript
/** 立刻改資料（不花一輪）。成功回 null，不能改時回理由 */
function instant(command: { type: string; params: Record<string, unknown> }): string | null
```

照 `undo` 的寫法：沒有進行中的遊戲 →「沒有進行中的遊戲」；生成中 →「生成中不能改，等這一輪結束」；呼叫 `runInstant`；失敗回理由；成功 `touch()`＋`autoSave()`。

## 2. 已知事實（`StatusPanel.vue`）

- 清單改從 `activeFactRecords(factsStateOf(state))` 取，照舊新的在上（需要 id；「整理過」用 `mergedFrom` 判斷）。
- 清單裡面的最上方多一個不顯眼的「編輯」（圖示 `edit`、小字、`ghost`），按了變「完成」。打開時：
  - 每一條右邊有「改」「刪」。「改」把那一行換成輸入框（先填原文、最多 200 字、確定／取消，Enter 確定、Esc 取消）→ `edit_fact { factId, text }`。「刪」直接 `delete_fact { factId }`，不用再確認（補回來只要打一行字）。
  - 最後一列「補一條」→ 空的輸入框 → `edit_fact { text }`。
  - 不能改的理由寫在那一列下面。
- 「已經不成立的」照舊只能看。
- 一條事實都沒有時，這張卡照樣要顯示（不然補不了第一條）：標題「已知事實（0）」，打開看得到「編輯」。
- 「認識的人」清單不列移除過的人（`personActive`）。

## 3. 人物框（`CharacterDialog.vue`）

- 左邊的清單不列移除過的人。清單底下多一個收起來的「已移除（n）」，一人一列、按「恢復」→ `restore_person`；沒有人時不顯示。
- 右邊標題旁多一個不顯眼的「編輯」，按了變「完成」。**主角沒有這個按鈕。** 換一個人看時自動回到檢視。打開時：
  - 一組欄位：名字、年齡（`type="number"`、`min="18"`）、描述（多行）、其他稱呼（頓號或逗號分開，送出時拆成陣列）與一個「儲存」→ 一個 `edit_person`，只帶真的改過的欄位。理由寫在按鈕旁邊。改名而沒有動稱呼時不要帶 `aliases`（引擎會把舊名字留在稱呼裡）。
  - 「記得的事」每一條有「改」「刪」、最後一列「補一條」，和事實同一個小元件 → `edit_note { npcId, factId?, text }`、`delete_note { npcId, factId }`。一條筆記都沒有時，編輯中也要看得到「補一條」。
  - 下面的面板（關係……）傳 `editing` 給 `PanelSections`，改資料的按鈕這時才出現。
  - 最底下「移除這個人」（圖示 `userX`、`danger`），按了展開一行說明再確認：「之後的故事不再有他。合約、欠款、紀要都留著，隨時可以恢復。」→ `remove_person`；成功後選到主角。
- 編輯區最上方一行小字：「改了立刻生效，不花一輪；重生成、回到這一輪之前都還在。之後的正文寫到新的發展時，AI 會接著更新。」
- 生成中「儲存」「改」「刪」「移除」都不能按。

## 4. 通用面板（`PanelSections.vue`）

- 新的 prop `editing?: boolean`。`b.instant` 的按鈕只在 `editing` 時顯示；其他按鈕照舊。
- 按下 `b.instant` 的按鈕：有 `ask` 時輸入框先填 `ask.value`；確定後 `game.instant({ type, params: { ...b.command.params, [ask.param]: 值 } })`。`kind: 'number'` 轉數字；文字允許空白（清空態度）。失敗時理由寫在那一列（既有的 `refused`），成功收起輸入框。
- 一般按鈕的 `ask` 有 `value` 時也先填好。
- 態度比數字長：手機版輸入框佔整列。

## 5. 其他

- `ChangesPanel.vue`：`l.manual` 的那一行標「你改的」（用既有的 `tagline` 樣式），沒有撤銷按鈕（引擎本來就回 `undoable: false`）。
- `StoryEntry.vue`「回到這一輪之前」的 `title` 後面加一句：「你手動改過的資料會留著。」
- `life.spec.ts`、`life-ai.spec.ts`：人物框的「籌碼」改成「你欠周以寧 ¥1,500」（標題「把柄與人情」）。等 `M7-relations` 提交再改。

## 6. e2e（新的 `ui/tests/e2e/edit.spec.ts`，假 AI）

1. **事實**：玩一輪、萃取記兩條 → 「編輯」→ 改一條、刪一條、補一條 → 立刻變；輪次沒有增加；輸入框上方沒有小標籤 → 存讀檔後還在。平常（沒按編輯）看不到改與刪的按鈕。
2. **不退回**：改完按重生成 → 還是改過的樣子；「本輪變化」有「你改的」 → 切回上一版 → 也是 → 回到這一輪之前 → 也還在。
3. **提示詞**：改完送出下一輪 → 正文與萃取那兩次呼叫的內容有「玩家更正過的資料」與新的句子（`window.__LIC_E2E__.calls`）。
4. **人物**：改名字、描述 → 標題與左邊清單跟著變、「又叫」有舊名字；年齡填 17 → 存不進去，看得到理由，畫面上的年齡沒變。
5. **移除**：移除周以寧 → 清單、「認識的人」沒有她 → 「已移除（1）」→ 恢復 → 回來，筆記還在。
6. **關係**（`M7-relations` 之後）：好感改成 50 → 數值條立刻變；態度清空 → 「還不清楚」。平常看不到這三個按鈕。
7. **主角**沒有「編輯」；生成中不能改。
8. 手機版：事實清單與人物框的編輯狀態不橫向捲動，各一張截圖。
