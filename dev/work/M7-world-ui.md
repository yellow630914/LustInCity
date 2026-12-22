# M7-world-ui

- 交給：lic-ui
- 目標：世界書畫面可以停用、恢復單一內建人物；列出世界資料的問題（例：引用了不存在的人物）。
- 設計書出處：`dev/adr/0046-玩家直接改資料（立刻生效、不退回、移除人物）.md` §6；`dev/work/M7-core.md` §2；`ui/README.md`
- 層：介面
- 前置：`M7-core`（已完成）。可以和其他工單同時做。
- 可以改的路徑：`ui/src/views/WorldView.vue`、`ui/src/stores/world.ts`、`ui/tests/e2e/world-people.spec.ts`（新）、`ui/README.md`（只加世界書畫面那一段；`M7-ui` 也會改這個檔，後做完的人重讀一次再改）
- 可以用的介面：`WorldPack.removeCharacters`、`mergePacks`（`@engine/world/pack`）、`worldProblems`（`@engine/pipeline/session`）、`WORLD_DEF.modules`
- 不可以做的事：
  - 不改 `engine/`；不改 `ui/src/stores/game.ts` 與遊戲畫面的元件（`M7-ui` 的）。
  - 警告只提醒，不擋開新遊戲、不擋匯入。
  - 不 commit。
- 驗收：`npm run build` 通過；`npm run e2e:ui` 全綠（含新的 `world-people.spec.ts`）；手機版截圖。和 `M7-ui` 同時跑時用不同的 `LIC_E2E_PORT`。
- 完成時回報：改了哪些檔、e2e 結果、截圖路徑、需要引擎改的事。

## 1. store（`stores/world.ts`）

- `disableCharacter(id)`、`enableCharacter(id)`：增減 `overrides.removeCharacters`；清空時整個欄位拿掉。讀檔、匯出、「清除」不用另外處理：`load` 走 `sanitizeWorldPack`，`resetOverrides` 換成空的包。
- `disabledCharacters`（computed，`CharacterDef[]`）：被「玩家修改」停用的人物，按清單的順序。名字從「不套用 `overrides.removeCharacters` 的合併結果」取；那個人所屬的世界包也關掉時不列。
- `isOwnCharacter(id)`：這個角色只存在「玩家修改」裡，沒有別的世界包有他。
- `problems`（computed）：`worldProblems(merged, WORLD_DEF.modules)`。只在世界書畫面用到時才算。

## 2. 角色頁（`WorldView.vue`）

- 編輯區的按鈕列：
  - 內建或匯入的角色 → 多一個「停用」（圖示 `eyeOff`、`ghost`，說明「新的遊戲不會有這個人；資料留著，隨時可以恢復」）。
  - 自己新增的角色 → 原本的「還原」改寫成「刪除」（圖示 `trash`、`danger`），行為照舊（`resetCharacter`）。
- 清單最底下：停用的人排在最後，灰色、寫「已停用」，按了編輯區只顯示名字、描述與「恢復」。
- 停用時玩家改過的內容留著，恢復之後還是改過的樣子。
- 頁面說明那一行改成：「停用與修改只影響還沒登場的角色。已經在遊戲裡登場的，在遊戲的人物框裡改或移除。」儲存的提示「已儲存角色（新開局時生效）」改成「已儲存角色（新遊戲、還沒登場時都用新的）」。
- 改完照既有的 `dirty` 流程，離開畫面時更新進行中的遊戲。

## 3. 世界包頁

- 「玩家修改」那一列的計數加上停用的人數（0 時不寫）：「3 條條目 · 1 個角色 · 停用 1 人」。
- 世界包清單下面，有問題時多一段收起來的「資料有 N 個地方要看一下」（圖示 `warning`），一列一條：「〈module〉：〈problem〉」。句子裡會有資料的 id（例：「開局名單的 roommate_zhou 不是世界包的人物」）：是被停用的人時換成他的名字，其他照原樣（那是玩家自己改資料時要找的東西）。上面一句「遊戲會略過這些地方，不會壞。」沒有問題時整段不顯示。

## 4. e2e（新的 `ui/tests/e2e/world-people.spec.ts`）

1. 角色頁停用蔣知予 → 移到最下面、寫「已停用」→ 世界包頁計數有「停用 1 人」、問題清單提到偶遇引用的人不存在 → 重新整理後還在 → 恢復 → 計數與問題都不見。
2. 停用周以寧（開局名單的人）再開新遊戲 → 進得去、人物框沒有她、玩一輪沒有錯誤。
3. 改過描述的內建角色停用再恢復 → 描述還是改過的。
4. 新增一個角色 → 按鈕是「刪除」→ 刪掉後清單沒有他，也不在停用名單。
5. 匯出「玩家修改」→ 內容有 `removeCharacters`。
6. 手機版截圖：角色頁、世界包頁。
