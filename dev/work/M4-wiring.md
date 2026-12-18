# M4-wiring

- 交給：lic-feature
- 目標：把 M4 的三個題材模組登錄進題材模組表與魔都迷途的模組清單；跑通附錄 C 階段 4 的整合測試（假 AI、魔都迷途的資料）。
- 設計書出處：附錄 C 階段 4；`dev/architecture.md` §4 第 9 點（登錄）；`dev/work/M4-overview.md` §7、§11
- 層：登錄（`modules/common/index.ts`、`worlds/lustincity/modules/index.ts`）與測試
- 前置：`M4-access`、`M4-hours`、`M4-encounters`、`M4-stage-data` 都已提交。
- 可以改的路徑：
  - `engine/src/modules/common/index.ts`
  - `engine/src/worlds/lustincity/modules/index.ts`（檔頭的說明：`lustincity.building` 在 M4 沒有建，改寫成「之後的世界觀模組」）
  - `engine/tests/`（把 `engine/tests/pending/M4-stage.test.ts` 移到 `engine/tests/M4-stage.test.ts`；修正因為載入了真模組而改變的既有測試期望）
- 不可以做的事：
  - 不改模組的程式與世界資料；整合時發現模組或資料的問題，寫成 bug 報告（`dev/project.md` 的格式，放 `dev/bugs/`），附會失敗的測試。
  - 不改 ui（介面的調整在 `M4-stage-ui`）。
  - 改既有測試的期望時，只改「多了模組造成的正當差異」（例：prompt 多了門禁與氛圍的片段、某個既有測試的移動現在被門禁或時段擋）；行為的回歸要回報，不要改期望掩蓋。
- 驗收測試：`engine/tests/pending/M4-stage.test.ts` 全部通過；`npm test`、`npm run typecheck` 全綠；`cd ui && npm run build` 通過。
- 完成時回報：改了哪些檔、改了哪些既有測試的期望（逐條寫原因）、`cd ui && npm run e2e:ui` 的結果（失敗的清單給 `M4-stage-ui`；跑不了就寫原因）。

## 要做的事

1. `COMMON_MODULES` 加 `access: accessModule`、`hours: hoursModule`、`encounters: encountersModule`（名稱照各工單的「入口」）。
2. `LUSTINCITY_MODULES` 在既有的五個之後加 `COMMON_MODULES.access, COMMON_MODULES.hours, COMMON_MODULES.encounters`（貢獻點 `placeNote` 的順序：門禁在前、營業在後）。
3. 跑全部測試；`tests/layers.test.ts` 檢查三個模組的 import 與字串（題材模組不能出現世界觀名詞）。
4. 既有測試裡移動到大樓的居住層、高區、酒店的（例：`fsic_res`），現在會被門禁擋：先看那個測試要驗的是什麼——驗的是移動本身就改用公開的地點或給卡（世界覆寫），驗的是別的就照「正當差異」改並回報。
5. 整合測試 `engine/tests/M4-stage.test.ts`（從 pending 移過來）全部通過。

## 驗收測試

`engine/tests/pending/M4-stage.test.ts`（魔都迷途的世界與 `lustincity.modules`）：

- 魔都迷途載入八個模組；`kernel.dataProblems(world)` 是空的。
- 附錄 C（一）：開局改在 23F（世界覆寫），從地圖點 1F 大堂：沒有正文與萃取的請求、主角在大堂、時間過了電梯的分鐘、有 `encounter_happened`、系統紀錄有偶遇的那一句（電梯表機率改成 1、只留小插曲）；只留短場景時改寫正文、正文的 prompt 有 100–300 字的篇幅。
- 附錄 C（二）：10:00 的 15F 開著新創公司與貿易公司、關著 KTV、會所、直播工作室；21:00 反過來；地圖的註記；白天從地圖去 KTV 灰掉，理由和送出時被拒絕的一樣。
- 附錄 C（三）：沒有卡時地圖上 41F 灰掉（理由是高區的 `denied`）、`runTravel` 丟出同一句、打字去 41F 也被拒絕；正文寫她被帶上 41F（萃取的到達）照記；開局給高區住戶卡（世界覆寫）就能上去。
- 護送：和持住戶卡的人一起去 23F → 通過、事實「…刷卡帶主角進了居住層」。
- 通勤：老小區 → 23F（有人帶）經地鐵、電梯，時間是各段相加。
- 存讀檔、每個分支都能重播。
