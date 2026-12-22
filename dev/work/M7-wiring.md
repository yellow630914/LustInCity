# M7-wiring

> 草稿（2026-12-22）。

- 交給：lic-feature
- 目標：把 `social` 登錄進題材模組表與魔都迷途的模組清單；跑通附錄 C 階段 8 的整合測試（假 AI、魔都迷途的資料）。
- 設計書出處：附錄 C 階段 8（驗證方式已照決定改寫，見 `dev/work/M7-overview.md` §11）；`dev/architecture.md` §4 第 9 點
- 層：登錄與測試
- 前置：`M7-core`、`M7-support`、`M7-social`、`M7-stage-data` 都已提交。
- 可以改的路徑：
  - `engine/src/modules/common/index.ts`
  - `engine/src/worlds/lustincity/modules/index.ts`
  - `engine/tests/`（`M7-stage.test.ts` 從 pending 移過來；因為多了模組而變的既有期望）
  - `dev/invariants.md`（INV-81～84 的「測試」欄補整合測試）
- 不可以做的事：
  - 不改模組的程式與世界資料；整合時發現的問題寫成 bug 報告，附會失敗的測試。
  - 不改 `ui/`。
  - 改既有期望時只改「多了模組造成的正當差異」（正文的提示詞多了「誰知道什麼」、人際分頁多了一個面板、傳聞鉤子的 tick 改變了擲骰的順序）；行為的回歸要回報。
- 驗收測試：`engine/tests/pending/M7-stage.test.ts`（決定之後再寫）；`npm test`、`npm run typecheck` 全綠；`cd ui && npm run build` 通過。
- 完成時回報：改了哪些檔、改了哪些既有期望（逐條寫原因）、`npm run e2e:ui` 的結果。

## 要做的事

1. `COMMON_MODULES` 加 `social: socialModule`；`LUSTINCITY_MODULES` 接在 `relations` 之後（人際分頁的面板順序：關係 → 秘密與風評）。
2. 既有的整合測試若因為傳聞鉤子而失敗：開局沒有秘密也沒有風評，鉤子不會觸發，也不擲骰，理論上不受影響；真的變了要查原因，不要改種子。
3. 整合測試通過。

## 整合測試要驗的（決定之後寫；魔都迷途的世界與 `lustincity.modules`）

- 走查（`dev/work/M7-overview.md` §1.3）：談妥工作 → 萃取記一條秘密、方若瑜知道 → 回家對周以寧說謊 → 記「不知道」＋說法 → 下一輪正文的提示詞寫著兩個人各自知道什麼。
- 手機訊息中（遠端場景）：正文的提示詞也有那一段。
- 機率改成 1 → 隔天的判定摘要有傳聞鉤子；安靜的一輪改寫正文。
- 沒有任何秘密的存檔：提示詞只多了固定的通則。
- 不含 `social` 狀態的舊存檔讀得進來，秘密是空的。
- 每個分支重播一致。
