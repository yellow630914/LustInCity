# M6-wiring

- 交給：lic-feature
- 目標：把 `phone`、`shop` 登錄進題材模組表與魔都迷途的模組清單；跑通附錄 C 階段 7 的整合測試（假 AI、魔都迷途的資料）。
- 設計書出處：附錄 C 階段 7；`dev/architecture.md` §4 第 9 點（登錄）；`dev/work/M6-overview.md` §7、§11
- 層：登錄（`modules/common/index.ts`、`worlds/lustincity/modules/index.ts`）與測試
- 前置：`M6-core`、`M6-support`、`M6-phone`、`M6-shop`、`M6-stage-data` 都已提交。
- 可以改的路徑：
  - `engine/src/modules/common/index.ts`
  - `engine/src/worlds/lustincity/modules/index.ts`（檔頭的說明補 M6 的兩個模組）
  - `engine/tests/`（把 `engine/tests/pending/M6-stage.test.ts` 移到 `engine/tests/M6-stage.test.ts`，import 路徑改成 `../src/…`、`./helpers`；修正因為載入了真模組而改變的既有測試期望）
  - `dev/invariants.md`（INV-73～78 有整合測試時，「測試」欄補 `tests/M6-stage.test.ts`）
- 不可以做的事：
  - 不改模組的程式與世界資料；整合時發現模組或資料的問題，寫成 bug 報告（`dev/project.md` 的格式，放 `dev/bugs/`），附會失敗的測試。
  - 不改 ui（介面在 `M6-ui`）。
  - 改既有測試的期望時，只改「多了模組造成的正當差異」（例：prompt 多了手機與商店的片段、狀態區多了聯絡人、B1 多了「在這裡購物」、地圖多了 B1 的下層、狀態欄多了手機與購物的分頁）；行為的回歸要回報，不要改期望掩蓋。
- 驗收測試：`engine/tests/pending/M6-stage.test.ts` 全部通過；`npm test`、`npm run typecheck` 全綠；`cd ui && npm run build` 通過。
- 完成時回報：改了哪些檔、改了哪些既有測試的期望（逐條寫原因）、`cd ui && npm run e2e:ui` 的結果（失敗的清單給 `M6-ui`；跑不了就寫原因）。

## 要做的事

1. `COMMON_MODULES` 加 `phone: phoneModule`、`shop: shopModule`。
2. `LUSTINCITY_MODULES`：既有的十二個之後依序加 `phone`、`shop`（貢獻點 `placeFeatures` 的順序：住處 → 商店；`placeNote` 不變）。
3. 跑全部測試；`tests/layers.test.ts` 檢查兩個模組的 import 與字串（題材模組不能出現世界觀名詞：四季國際、周以寧、滬海……）。
4. 開局多了手機的聯絡人（周以寧）與主動傳訊息：
   - 既有的整合測試（M3–M5 的 stage）若因為一小時以上的等待多了 `message_queued`、狀態區多了「手機：周以寧傳來 1 則訊息」而失敗，屬於正當差異；改期望前先確認是主動傳訊息造成的（可以在那個測試的世界補丁把 `phone.proactive.perDay` 改成 0，比改期望好）。
   - 隨機結果改變（多了 `phone` 的 tick 擲骰，`ctx.rng` 的序列往後移）造成的差異也是正當的；照上一點處理，不要改種子。
5. 整合測試 `engine/tests/M6-stage.test.ts`（從 pending 移過來）全部通過。
6. `ui`：`npm run build` 要過（新的面板與分頁由既有的元件畫；手機分頁的 App 格、角標在 `M6-ui`）。

## 驗收測試

`engine/tests/pending/M6-stage.test.ts`（魔都迷途的世界與 `lustincity.modules`）：

- 載入十四個模組；`kernel.dataProblems(world)` 是空的；開局聯絡人是周以寧；手機分頁是 App 格，訊息與網購都在手機分頁。
- 附錄 C 驗證一：在 1F 用手機傳「週六晚上一起吃火鍋？」→ 意圖解析的行事曆項目記下（週六）；手機訊息是遠端場景；紀要的人物標籤有周以寧（`remote`）。
- 附錄 C 驗證二：隔天早上回老小區，周以寧在場；正文的 prompt 有昨天訊息的內容（玩家的話與她的回覆）。
- 主動傳訊息（一定會傳）：等一小時 → 周以寧的未讀、角標 → 讀 → 正文的 prompt 有她的理由。
- 實體店：B1 便利店買飯糰（立即、扣 ¥8、目錄物品隨身）。
- 網購：下單 → 24 小時後老小區的「待收包裹」有那樣東西。
- 正文議價：精品店（機率 1）→ 85 折 → 大額的確認 → 照折扣扣錢。
- 「在這裡購物」：商圈的按鈕 → 那一輪的萃取記下商品 → 按鈕消失 → 可以買。
- 存讀檔、每個分支都能重播。

## 總指揮補記（2026-12-21，M6-stage-data 交回時）

- `base.json` 最外層（`modules` 之後）要補 `"tabs": { "assign": { "shop.online": "phone" } }`；stage-data 先沒放，因為 phone 分頁與 `shop.online` 面板還不存在會讓既有測試的 `dataProblems` 變紅。
- `engine/tests/pending/M6-stage-data.test.ts` 還在 pending（import phone、shop），補完 tabs 後一起搬到 `engine/tests/` 並通過。
